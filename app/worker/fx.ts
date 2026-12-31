/** Exchange rates (migrations 0006 and 0085) and GET /api/fx. */
import { type Read } from "./reads";
import type { FxRates } from "../src/shared/api";
import { fromEcb, lockFx } from "../src/shared/fx";
import { all, type Row } from "./db";
import type { App, Env } from "./env";
import { err, isoDate } from "./http";
import { isPreview } from "./preview";
import { tripToday } from "../src/shared/deadline";
import { tripCurrencies, tripSettings } from "../src/shared/trip-settings";
import { log } from "./log";
import { currentTrip, tripData } from "./trip-context";
import { isReadOnlyTrip } from "./trip-life-guard";

// ---------- exchange rates (migration 0085: fx_days) ----------
// One row per calendar day from the ECB reference rates (via Frankfurter: free, no key), for the trip's own currencies
// (`money.currencies`, roadmap D.3). Every money record locks the rates of the day it was paid; planning estimates use the
// newest row. A currency the ECB does not publish is absent from the answer, so it has no rate: the app says so and does not
// offer it (src/lib/currency.tsx), and a traveler cannot add one (worker/trip-currencies.ts).
const FX_HOST = "api.frankfurter.dev";
const FX_URL = `https://${FX_HOST}/v1`;
const FX_REFRESH_MS = 60 * 60 * 1000;
/** Today's date in the trip's time zone, which is the trip's calendar. */
export { tripToday };

const parseRates = (raw: unknown): Record<string, number> => {
  try {
    const o = JSON.parse(String(raw ?? "{}")) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(o).filter(([k, v]) => /^[A-Z]{3}$/.test(k) && typeof v === "number" && v > 0)) as Record<string, number>;
  } catch {
    return {};
  }
};
const fxOut = (r: Row): FxRates => ({ date: String(r.date), rate_date: String(r.rate_date), rates: parseRates(r.rates), source: r.source === "ecb" ? "ecb" : "fallback" });

/**
 * Each stored day records the base currency its rates are against (Q.3, N5): `_base` inside its `rates` JSON (not a currency code, so
 * `parseRates`, and a Worker from before this, leave it out). A row for another base is never read: a trip whose own currency changed
 * (allowed only while it holds no money, worker/trip-settings-change.ts) never reuses the old base's rates, even one a Worker isolate
 * still holding the old settings wrote after the change. A row from before this has no `_base`; a change of base deletes those.
 */
const BASE_KEY = "_base";
const baseOf = (raw: unknown): string | null => {
  try {
    const b = (JSON.parse(String(raw ?? "{}")) as Record<string, unknown>)[BASE_KEY];
    return typeof b === "string" ? b : null;
  } catch {
    return null;
  }
};
/**
 * The codes a stored day was already asked for (`_asked` in its `rates` JSON, like `_base`): a code the source does not publish is
 * absent from the day, and without this the backfill would ask for it again on every tick. A day missing a wanted code that was
 * never asked for is a gap the timer fills (`fxBackfill`).
 */
const ASKED_KEY = "_asked";
const askedOf = (raw: unknown): string[] => {
  try {
    const a = (JSON.parse(String(raw ?? "{}")) as Record<string, unknown>)[ASKED_KEY];
    return Array.isArray(a) ? a.filter((c): c is string => typeof c === "string" && /^[A-Z]{3}$/.test(c)) : [];
  } catch {
    return [];
  }
};
const forThisBase = (r: Row | null): r is Row => !!r && (baseOf(r.rates) ?? tripSettings().money.localCurrency) === tripSettings().money.localCurrency;
/** SQL for "this row's rates are against the trip's own currency" (one bind: the code). */
const THIS_BASE = `(json_extract(rates,'$.${BASE_KEY}') IS NULL OR json_extract(rates,'$.${BASE_KEY}') = ?)`;

/** By this many hours after a day began (UTC), the ECB has published it (about 16:00 CET) and the source has had time to take it in. */
const FX_PUBLISHED_AFTER_MS = 30 * 60 * 60 * 1000;
/**
 * A stored day with an earlier day's rates (`rate_date`), fetched before its own could be counted on: a trip ahead of Europe ends
 * its day before the ECB publishes. It is asked again until one answer comes from after that moment; a weekend or closing day then
 * keeps its earlier rates for good.
 */
const provisional = (r: Row) => String(r.rate_date) < String(r.date) && !(Date.parse(String(r.fetched_at)) >= Date.parse(`${String(r.date)}T00:00:00Z`) + FX_PUBLISHED_AFTER_MS);

/** The trip's currencies other than its own: what a day's rates must hold. */
const wanted = (extra: readonly string[] = []) => {
  const local = tripSettings().money.localCurrency;
  return [...new Set([...tripCurrencies(), ...extra])].filter((c) => c !== local);
};

/**
 * The ECB's rates for one day, for `codes` against the trip's own currency. null when the source cannot be reached or does not
 * publish the trip's own currency (it answers 404 for that base); a code it does not publish is left out of the answer.
 */
export async function fetchEcb(date: string, codes: readonly string[]): Promise<FxRates | null> {
  if (!codes.length) return { date, rate_date: date, rates: {}, source: "ecb" };
  try {
    const url = `${FX_URL}/${date}?base=${encodeURIComponent(tripSettings().money.localCurrency)}&symbols=${codes.map(encodeURIComponent).join(",")}`;
    const res = await log.outbound(FX_HOST, () => fetch(url, { signal: AbortSignal.timeout(5000) }), { target: "ecb_fx" });
    if (!res.ok) return null;
    const j = (await res.json()) as { date?: string; rates?: Record<string, number> };
    return j.date && j.rates ? fromEcb(date, j.date, j.rates) : null;
  } catch (e) {
    log.warn("fx.rates_unavailable", undefined, { err: e });
    return null;
  }
}

/**
 * Store a day's rates, merged over what the day already holds (a currency added later joins the earlier ones), and the codes asked for
 * added to the ones it was asked for before. The merge is the database's, in the one statement that writes, from the row as it is stored
 * then: a rate another request stored after `before` was read is kept, never written over from an older copy while its code stays marked
 * as asked (which would leave it missing for good). Rates from an earlier ECB day than the stored ones never replace them: they only
 * add the codes the day lacks. A stored day for another base currency is replaced whole, as `forThisBase` reads it.
 * `before`: the day as the caller read it, which only a preview (that writes nothing) answers from.
 */
async function storeDay(env: Env, day: string, fresh: FxRates, before: FxRates | null, t: number, asked: readonly string[] = []): Promise<FxRates> {
  const merged: FxRates =
    before && before.rate_date > fresh.rate_date
      ? { ...fresh, rate_date: before.rate_date, rates: { ...fresh.rates, ...before.rates } }
      : { ...fresh, rates: { ...(before?.rates ?? {}), ...fresh.rates } };
  // A preview shares the live database and must not write to it, not even this cache.
  if (isPreview(env)) return merged;
  const base = tripSettings().money.localCurrency;
  const askedNow = [...new Set(asked)].sort();
  // The stored row counts only when it is for this base currency (two binds: the code, twice).
  const sameBase = `json_valid(fx_days.rates) AND COALESCE(json_extract(fx_days.rates, '$.${BASE_KEY}'), ?) = ?`;
  try {
    const row = await tripData()
      .prepare(
        `INSERT INTO fx_days (date,rate_date,rates,source,fetched_at) VALUES (?,?,?,?,?)
         ON CONFLICT(date) DO UPDATE SET source=excluded.source, fetched_at=excluded.fetched_at,
           rate_date=CASE WHEN ${sameBase} THEN MAX(fx_days.rate_date, excluded.rate_date) ELSE excluded.rate_date END,
           rates=CASE WHEN ${sameBase}
             THEN json_set(CASE WHEN fx_days.rate_date > excluded.rate_date THEN json_patch(excluded.rates, fx_days.rates) ELSE json_patch(fx_days.rates, excluded.rates) END,
               '$.${ASKED_KEY}', json((SELECT json_group_array(value) FROM (
               SELECT value FROM json_each(fx_days.rates, '$.${ASKED_KEY}') WHERE type = 'text' UNION SELECT value FROM json_each(?) ORDER BY value))))
             ELSE excluded.rates END
         RETURNING rate_date, rates, source`,
      )
      .bind(day, fresh.rate_date, JSON.stringify({ ...fresh.rates, [BASE_KEY]: base, [ASKED_KEY]: askedNow }), fresh.source, new Date(t).toISOString(), base, base, base, base, JSON.stringify(askedNow))
      .first<Row>();
    if (row) return { date: day, rate_date: String(row.rate_date), rates: parseRates(row.rates), source: row.source === "ecb" ? "ecb" : "fallback" };
  } catch (e) {
    log.error("db.write_failed", e, { part: "fx_rates" });
  }
  return merged;
}

/**
 * The rates for one calendar day. A future date uses today's. A weekend, holiday or today before the ECB
 * publishes gets the nearest earlier ECB day (the ECB answers with it; `rate_date` says which). Stored
 * rows are reused while they hold every one of the trip's currencies; a `provisional` row (today's before the ECB publishes, or a
 * past day fetched too early) is refreshed hourly, except a past day of an archived trip, and a row missing a currency the trip added is asked again (at most hourly: a currency the ECB does not
 * publish stays missing). Never throws: if the ECB is unreachable it falls back to the nearest earlier stored day, else the
 * newest stored day, marked source "fallback"; with nothing stored, no rates at all (the app then shows the trip's own currency).
 */
export async function fxFor(env: Env, date: string, t = Date.now()): Promise<FxRates> {
  const today = tripToday(t);
  const day = date > today ? today : date;
  const codes = wanted();
  let stored: FxRates | null = null;
  let fetchedAt = 0;
  let early = false;
  try {
    const row = await tripData().prepare("SELECT * FROM fx_days WHERE date=?").bind(day).first<Row>();
    if (forThisBase(row)) {
      stored = fxOut(row);
      fetchedAt = Date.parse(String(row.fetched_at));
      early = provisional(row) && !(day < today && isReadOnlyTrip(currentTrip()));
    }
  } catch (e) {
    log.warn("db.read_degraded", { part: "fx_rates" }, { err: e });
  }
  const recent = t - fetchedAt < FX_REFRESH_MS;
  const complete = stored !== null && codes.every((c) => c in stored.rates);
  const settled = stored && (recent || (complete && !early));
  if (stored && settled) return { ...stored, date };
  const fresh = await fetchEcb(day, codes);
  if (fresh) return { ...(await storeDay(env, day, fresh, stored, t, codes)), date };
  if (stored) return { ...stored, date };
  try {
    // The nearest earlier stored day (a rate that existed on that date), else the newest one.
    const base = tripSettings().money.localCurrency;
    const near =
      (await tripData().prepare(`SELECT * FROM fx_days WHERE date<=? AND ${THIS_BASE} ORDER BY date DESC LIMIT 1`).bind(day, base).first<Row>()) ??
      (await tripData().prepare(`SELECT * FROM fx_days WHERE ${THIS_BASE} ORDER BY date DESC LIMIT 1`).bind(base).first<Row>());
    if (near) return { ...fxOut(near), date, source: "fallback" };
  } catch {
    // table missing: no rates
  }
  return { date, rate_date: day, rates: {}, source: "fallback" };
}

/**
 * Whether the rate source publishes `code` against the trip's own currency today (adding a currency, roadmap D.3). "yes" also
 * stores today's rates with it, so it can be shown at once; "unavailable" when the source cannot be reached.
 */
export async function ecbHasRate(env: Env, code: string, t = Date.now()): Promise<"yes" | "no" | "unavailable"> {
  const day = tripToday(t);
  const fresh = await fetchEcb(day, wanted([code]));
  if (!fresh) return "unavailable";
  if (!(code in fresh.rates)) return "no";
  let before: FxRates | null = null;
  try {
    const row = await tripData().prepare("SELECT * FROM fx_days WHERE date=?").bind(day).first<Row>();
    before = forThisBase(row) ? fxOut(row) : null;
  } catch {
    before = null;
  }
  await storeDay(env, day, fresh, before, t, wanted([code]));
  return "yes";
}

let rateCodes: { at: number; codes: string[] } | null = null;
const RATE_CODES_MS = 12 * 60 * 60 * 1000;

/**
 * Every currency the rate source publishes a daily rate for (roadmap D.3: the new-trip form marks the others), remembered for
 * twelve hours by this isolate. null when the source cannot be reached: the form then marks nothing.
 */
export async function ecbCurrencies(t = Date.now()): Promise<string[] | null> {
  if (rateCodes && t - rateCodes.at < RATE_CODES_MS) return rateCodes.codes;
  try {
    const res = await log.outbound(FX_HOST, () => fetch(`${FX_URL}/currencies`, { signal: AbortSignal.timeout(3000) }), { target: "ecb_fx" });
    if (!res.ok) return null;
    const codes = Object.keys((await res.json()) as Record<string, string>).filter((c) => /^[A-Z]{3}$/.test(c));
    if (!codes.length) return null;
    rateCodes = { at: t, codes };
    return codes;
  } catch (e) {
    log.warn("fx.rates_unavailable", undefined, { err: e });
    return null;
  }
}

/** The newest stored day's rates for the trip's own currency, or null when none is stored yet. A database failure throws. */
export const latestFxRead = (db: D1Database): Read<FxRates | null> => ({
  stmts: [db.prepare(`SELECT * FROM fx_days WHERE ${THIS_BASE} ORDER BY date DESC LIMIT 1`).bind(tripSettings().money.localCurrency)],
  out: ([rows]) => (rows[0] ? fxOut(rows[0]) : null),
});

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** The earliest day the rate source has (the ECB's first reference rates, 1999). */
const FX_FIRST_DAY = "1999-01-04";
/** Calendar days one tick backfills per trip: one request, a few dozen writes to the trip's own database (never the metered shared D1). */
export const FX_BACKFILL_DAYS = 31;

/**
 * The ECB's rates for each published day from `from` to `to` (one request), as the source answers them: by day, per 1 unit of the
 * trip's own currency. null when it cannot be reached or answers in an unexpected shape (the tick then tries again).
 */
async function fetchEcbRange(from: string, to: string, codes: readonly string[]): Promise<Record<string, Record<string, number>> | null> {
  try {
    const url = `${FX_URL}/${from}..${to}?base=${encodeURIComponent(tripSettings().money.localCurrency)}&symbols=${codes.map(encodeURIComponent).join(",")}`;
    const res = await log.outbound(FX_HOST, () => fetch(url, { signal: AbortSignal.timeout(8000) }), { target: "ecb_fx" });
    if (!res.ok) return null;
    const j = (await res.json()) as { rates?: Record<string, unknown> };
    if (!j.rates || typeof j.rates !== "object") return null;
    const out: Record<string, Record<string, number>> = {};
    for (const [d, r] of Object.entries(j.rates)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !r || typeof r !== "object") return null;
      out[d] = r as Record<string, number>;
    }
    return out;
  } catch (e) {
    log.warn("fx.rates_unavailable", undefined, { err: e });
    return null;
  }
}

/**
 * Fill the days before today that have no rates, or none for a currency the trip has since added, and ask again for a `provisional`
 * one, at most hourly (one chunk of at most FX_BACKFILL_DAYS calendar days per tick, oldest first: the source thins out long ranges).
 * It starts at the earliest of the oldest stored day, the oldest money record and the trip's window, never before the source's first
 * day. A day that is a weekend or holiday gets the nearest earlier ECB day, as `fxFor` does. Nothing is stored for a day the request
 * did not answer, so a failed request leaves the gap for the next tick. Returns the days written.
 */
export async function fxBackfill(env: Env, t = Date.now()): Promise<number> {
  const today = tripToday(t);
  const codes = wanted();
  if (!codes.length) return 0;
  const base = tripSettings().money.localCurrency;
  // One read for both (a tick's reads are counted, worker/d1-load.test.ts): this base's stored days, then one row "money" whose
  // `rates` is the oldest money record's day (or null).
  const read = await all<Row>(
    tripData(),
    `SELECT date,rates,rate_date,fetched_at FROM fx_days WHERE ${THIS_BASE}
     UNION ALL SELECT 'money', MIN(d), NULL, NULL FROM (SELECT MIN(date) AS d FROM expenses UNION ALL SELECT MIN(substr(COALESCE(paid_on, created_at),1,10)) FROM booking_reports)
     ORDER BY 1`,
    base,
  );
  const rows = read.filter((r) => r.date !== "money");
  const oldestMoney = read.find((r) => r.date === "money")?.rates;
  const starts = [rows[0] ? String(rows[0].date) : null, oldestMoney ? String(oldestMoney) : null, tripSettings().dates.windowStart].filter((d): d is string => !!d && d < today).sort();
  if (!starts.length) return 0;
  const start = starts[0] < FX_FIRST_DAY ? FX_FIRST_DAY : starts[0];
  const have = new Map(rows.map((r) => [String(r.date), r]));
  const gaps: string[] = [];
  for (let d = start; d < today && (!gaps.length || d < addDays(gaps[0], FX_BACKFILL_DAYS)); d = addDays(d, 1)) {
    const row = have.get(d);
    const asked = row ? askedOf(row.rates) : [];
    const stored = row ? parseRates(row.rates) : {};
    const again = !!row && provisional(row) && !(t - Date.parse(String(row.fetched_at)) < FX_REFRESH_MS);
    if (!row || again || codes.some((c) => !(c in stored) && !asked.includes(c))) gaps.push(d);
  }
  if (!gaps.length) return 0;
  // A week of earlier days comes along so a gap on a weekend or holiday has a published day to take its rates from.
  const series = await fetchEcbRange(addDays(gaps[0], -7), gaps[gaps.length - 1], codes);
  if (!series) return 0;
  const published = Object.keys(series).sort();
  let n = 0;
  for (const day of gaps) {
    const rateDate = published.filter((p) => p <= day).pop();
    if (!rateDate) continue;
    const prior = have.get(day);
    await storeDay(env, day, fromEcb(day, rateDate, series[rateDate]), prior ? fxOut(prior) : null, t, codes);
    n++;
  }
  return n;
}

/** Cron: keep today's rates current, fill the days it missed (`fxBackfill`), and lock any record saved before rates existed (a few per tick). */
export async function fxCron(env: Env): Promise<number> {
  await fxFor(env, tripToday());
  let n = 0;
  try {
    n += await fxBackfill(env);
  } catch (e) {
    log.error("db.write_failed", e, { part: "fx_backfill", count: n });
  }
  try {
    const exps = await all<Row>(tripData(), "SELECT id,amount,currency,date,charged_amount,charged_currency FROM expenses WHERE fx IS NULL LIMIT 20");
    for (const e of exps) {
      const { fx, local } = lockFx(await fxFor(env, String(e.date)), Number(e.amount), String(e.currency), e as never);
      if (!fx) continue;
      await tripData().prepare("UPDATE expenses SET fx=?, amount_local=? WHERE id=?").bind(JSON.stringify(fx), local, e.id).run();
      n++;
    }
    const bks = await all<Row>(tripData(), "SELECT id,cost,currency,paid_on,created_at,charged_amount,charged_currency FROM booking_reports WHERE fx IS NULL AND cost IS NOT NULL AND currency IS NOT NULL LIMIT 20");
    for (const b of bks) {
      const { fx, local } = lockFx(await fxFor(env, String(b.paid_on ?? b.created_at).slice(0, 10)), Number(b.cost), String(b.currency), b as never);
      if (!fx) continue;
      await tripData().prepare("UPDATE booking_reports SET fx=?, cost_local=? WHERE id=?").bind(JSON.stringify(fx), local, b.id).run();
      n++;
    }
    const qs = await all<Row>(tripData(), "SELECT id,created_at FROM price_quotes WHERE fx IS NULL LIMIT 20");
    for (const q of qs) {
      const fx = { ...(await fxFor(env, String(q.created_at).slice(0, 10))), card: null };
      await tripData().prepare("UPDATE price_quotes SET fx=? WHERE id=?").bind(JSON.stringify(fx), q.id).run();
      n++;
    }
  } catch (e) {
    log.error("db.write_failed", e, { part: "fx_backfill", count: n });
  }
  return n;
}

export function registerFxRoutes(app: App) {
  app.get("/fx", async (c) => {
    const date = isoDate.safeParse(c.req.query("date") ?? tripToday());
    if (!date.success) return err(c, 400, "date must be YYYY-MM-DD");
    return c.json(await fxFor(c.env, date.data));
  });
}
