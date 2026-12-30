/**
 * Changing a trip's settings and look: ONE write path (roadmap U.5a). The owner's routes on the trip's own address
 * (worker/trip-routes.ts: PATCH /trip/settings, PUT /trip/languages, PUT /trip/theme) and the platform admin's routes in the
 * portal (worker/admin-trips.ts) both call these functions, so a change is checked by the same schemas whoever makes it:
 * the trip settings schema (src/shared/trip-settings.ts) for the whole record after the change, the language list check, and
 * the theme schema (src/shared/theme.ts, contrast included). Nothing invalid is ever written.
 *
 * What may be changed here: the name and short name, the first and last day, the time zone, the local currency and its symbol,
 * and the languages. The rest of the record (map, weather towns, group rules...) is the plan's and the owner's in the app.
 * A rename touches only `trips.settings`: the booking address (`trips.booking_token`) and the hostname are other columns,
 * so an address already given out keeps working (roadmap U.8).
 *
 * The trip's own currency (its base: every `*_local` amount, every lock's rates and every cached rate day are in it) is fixed once
 * the trip holds money (roadmap Q.3, N5): changing it would make every stored amount mean another currency, and nothing rebases
 * them. A change of base on a trip with money is refused (409 `currency_locked`), with nothing written; the admin page says so
 * before anyone tries (`moneyHeld`). A trip with none may still change it; the rates cached for the old base are then cleared.
 * Changing only the symbol, or adding a currency to show prices in, is always allowed.
 */
import { z } from "zod";
import { parseTripLanguages } from "../src/shared/languages";
import { isContrastIssue, themeFieldErrors, ThemeSchema } from "../src/shared/theme";
import { isKnownCurrency } from "../src/shared/currencies";
import { currencyCode, MAX_TRIP_CURRENCIES, tripCurrencies, TripSettingsSchema, type TripSettings } from "../src/shared/trip-settings";
import type { Env } from "./env";
import { setTripTheme } from "./themes";
import { filesOfTrip } from "./files";
import { planHoldsMoney } from "./plan/plan-money";
import { versionFileKey, PLAN_SOURCE } from "./plan/published";
import { tripDb } from "./trip-db/remote-d1";
import { clearTripCache } from "./trips";

/**
 * What counts as money a trip holds (Q.3, N5), each a kind the refusal names. One statement, so it reads one moment of the trip's
 * database. Every amount below is in the trip's own currency, or carries rates against it:
 * - `spends`: any spend or settle-up payment (`expenses`: amount_local and its lock);
 * - `bookings`: a booking with a cost, a deposit's full price, a local cost or a lock (`booking_reports`);
 * - `refunds`: any refund (`booking_refunds.amount_local`);
 * - `prices`: any price someone found (`price_quotes`, each locked to its day's rates);
 * - `budget`: a budget line in the draft (`plan_budget_rows`);
 * - `plan_prices`: a place's price in the trip's currency in the draft (`plan_items`: `est_local_night`, `price_local_pp`);
 * - `published`: such a line or price in the plan's history (`plan_changes`), which is how a published version that no longer has it
 *   in the draft is found: every published version was built from the draft, and every draft change is logged there;
 * - `proposals`: such a price in a proposal waiting to be decided (`plan_changesets`).
 * Cached rate days (`fx_days`, `fx_rates`) are not money: they are a cache of the rate source for the trip's base. They do not lock
 * the currency (a trip has them within minutes of being made); a change of base clears them, and each row records the base it is
 * for (worker/fx.ts), so one written for the old base is never read for the new one.
 */
const MONEY_HELD_SQL = `SELECT
  EXISTS(SELECT 1 FROM expenses) AS spends,
  EXISTS(SELECT 1 FROM booking_reports WHERE cost IS NOT NULL OR total_cost IS NOT NULL OR cost_local IS NOT NULL OR fx IS NOT NULL) AS bookings,
  EXISTS(SELECT 1 FROM booking_refunds) AS refunds,
  EXISTS(SELECT 1 FROM price_quotes) AS prices,
  EXISTS(SELECT 1 FROM plan_budget_rows) AS budget,
  EXISTS(SELECT 1 FROM plan_items WHERE COALESCE(json_extract(data,'$.est_local_night'),'') <> '' OR COALESCE(json_extract(data,'$.price_local_pp'),'') <> '') AS plan_prices,
  EXISTS(SELECT 1 FROM plan_changes WHERE tbl = 'plan_budget_rows' OR COALESCE(before,'') || COALESCE(after,'') GLOB '*"est_local_night":"[^"]*' OR COALESCE(before,'') || COALESCE(after,'') GLOB '*"price_local_pp":"[^"]*' OR COALESCE(before,'') || COALESCE(after,'') GLOB '*"est_local":[0-9-]*' OR COALESCE(before,'') || COALESCE(after,'') GLOB '*"actual_local":[0-9-]*' OR (tbl = 'plan' AND (COALESCE(before,'') || COALESCE(after,'')) GLOB '*"budget":[1-9]*')) AS published,
  EXISTS(SELECT 1 FROM plan_changesets WHERE data || body GLOB '*"est_local_night":"[^"]*' OR data || body GLOB '*"price_local_pp":"[^"]*' OR data || body GLOB '*"est_local":[0-9-]*') AS proposals`;
export const MONEY_KINDS = ["spends", "bookings", "refunds", "prices", "budget", "plan_prices", "published", "proposals"] as const;
export type MoneyKind = (typeof MONEY_KINDS)[number];

// The bucket is reached only through filesOfTrip (worker/files.ts), which confines it to the trip's own folder; its env type is taken from there.
type MoneyEnv = Pick<Env, "DB" | "TRIP_DB"> & Parameters<typeof filesOfTrip>[0];

/**
 * Whether any published version of the plan has carried a local-currency amount (Q.17 review of Q.3). A whole-plan replace or a restore
 * logs only counts, so the change log cannot show a budget that was published and later left the draft; each version's own content can.
 * A version recorded by a publish since then says so in its `counts.money`. An older one is judged from the `source.json` stored beside
 * its files; one whose source cannot be read cannot be proved empty and counts as holding money.
 */
async function publishedHoldsMoney(env: MoneyEnv, tripId: string): Promise<boolean> {
  const rows = (await tripDb(env, tripId).prepare("SELECT version, counts, files FROM plan_versions").all<{ version: number; counts: string | null; files: string | null }>()).results;
  for (const r of rows) {
    let money: unknown;
    try {
      money = (JSON.parse(r.counts ?? "{}") as { money?: unknown }).money;
    } catch {
      money = undefined;
    }
    if (money === 1) return true;
    if (money === 0) continue;
    try {
      const body = await filesOfTrip(env, tripId).get(versionFileKey(Number(r.version), r.files, PLAN_SOURCE));
      if (!body || planHoldsMoney(JSON.parse(await body.text()))) return true;
    } catch {
      return true;
    }
  }
  return false;
}

/** The kinds of money the trip holds, read from its own database in one statement: empty when its base currency may still change. */
export async function moneyHeld(env: MoneyEnv, tripId: string): Promise<MoneyKind[]> {
  const row = await tripDb(env, tripId).prepare(MONEY_HELD_SQL).first<Record<MoneyKind, number>>();
  const kinds = MONEY_KINDS.filter((k) => Number(row?.[k] ?? 0) !== 0);
  if (!kinds.includes("published") && (await publishedHoldsMoney(env, tripId))) kinds.push("published");
  return kinds;
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date");

/** What a settings change may hold. Every key is optional; at least one is needed. */
export const SettingsChangeSchema = z
  .object({
    name: z.string().optional(),
    shortName: z.string().optional(),
    dates: z.object({ start: isoDate, end: isoDate }).strict().optional(),
    timeZone: z.string().optional(),
    currency: z.object({ code: currencyCode, symbol: z.string().trim().min(1).max(6) }).strict().optional(),
    languages: z.unknown().optional(),
    /** Unavailable hours on or off (issue 73). Turning them off keeps every stored block. */
    unavailableHours: z.boolean().optional(),
    /** The assistant turned off, or back on, for this trip (roadmap G.11). Only the owner's route lets it through. */
    assistantOff: z.boolean().optional(),
  })
  .strict()
  .refine((b) => Object.values(b).some((v) => v !== undefined), "nothing to change");
export type SettingsChange = z.infer<typeof SettingsChangeSchema>;

/** The names of the settings a change may name: what the admin log records (never a value). */
export const SETTINGS_FIELDS = ["name", "shortName", "dates", "timeZone", "currency", "languages", "unavailableHours", "assistantOff"] as const;
export type SettingsField = (typeof SETTINGS_FIELDS)[number];

export type SettingsChangeResult =
  | { ok: true; settings: TripSettings; changed: SettingsField[] }
  | { ok: false; status: 400 | 404; code: "invalid" | "languages" | "not_found"; fields?: Record<string, string> }
  /** `currency_locked`: the base currency cannot change, the trip holds money (`held`). `conflict`: the settings changed meanwhile; try again. */
  | { ok: false; status: 409; code: "currency_locked" | "conflict"; held?: MoneyKind[]; fields?: Record<string, string> };

/** The body of a 409 from either settings route (owner or admin): the same words and code from both. */
export function settingsConflict(r: Extract<SettingsChangeResult, { status: 409 }>) {
  return r.code === "currency_locked"
    ? { error: "The trip's own currency cannot change: the trip already holds money in it", code: r.code, held: r.held ?? [], fields: r.fields }
    : { error: "The settings changed meanwhile; load them again and retry", code: r.code };
}

/** The record after the change, not yet checked: dates widen the planning window when they fall outside it. */
function merged(old: TripSettings, c: SettingsChange): Record<string, unknown> {
  const next: Record<string, unknown> = { ...old };
  if (c.name !== undefined) next.name = c.name.trim();
  if (c.shortName !== undefined) next.shortName = c.shortName.trim();
  if (c.timeZone !== undefined) next.timeZone = c.timeZone.trim();
  if (c.dates) {
    const { start, end } = c.dates;
    next.dates = { start, end, windowStart: start < old.dates.windowStart ? start : old.dates.windowStart, windowEnd: end > old.dates.windowEnd ? end : old.dates.windowEnd };
  }
  if (c.currency) {
    const m = old.money;
    // Prices showed in the local currency by default: they still do in the new one. The new currency joins the trip's list
    // (roadmap D.3); the old one stays on it, since amounts were entered in it.
    next.money = {
      ...m,
      localCurrency: c.currency.code,
      localSymbol: c.currency.symbol,
      defaultDisplayCurrency: m.defaultDisplayCurrency === m.localCurrency ? c.currency.code : m.defaultDisplayCurrency,
      currencies: [...new Set([...tripCurrencies(old), c.currency.code])].slice(0, MAX_TRIP_CURRENCIES),
    };
  }
  if (c.languages !== undefined) next.languages = c.languages;
  // Off is the field left out, so a trip that never had it and one turned off read the same.
  if (c.unavailableHours === true) next.unavailableHours = true;
  else if (c.unavailableHours === false) delete next.unavailableHours;
  if (c.assistantOff === true) next.assistantOff = true;
  else if (c.assistantOff === false) delete next.assistantOff;
  return next;
}

/** A schema path ("dates", "money.localSymbol") as the field the change named. */
const fieldOf = (path: PropertyKey[]): string => {
  const head = String(path[0] ?? "");
  return head === "money" ? "currency" : head || "settings";
};

/**
 * Check `input` against the change schema and the whole settings schema, then write it. False-y results name the bad fields.
 *
 * A change of the base currency (Q.3, N5) is written only while the trip holds no money (`moneyHeld`); otherwise the whole request
 * is refused and nothing is written. The settings are in the shared database and the money in the trip's own, so the two cannot be
 * read and written in one transaction. The order closes what it can:
 *  1. the money is read (one statement, one moment of the trip's database): any, and the request is refused;
 *  2. the settings are written only over the record that was read (compare and swap): a change made meanwhile is a 409 `conflict`;
 *  3. the money is read again, and the old base's cached rates are cleared in the same batch: money that arrived between 1 and 3
 *     puts the old record back (again compare and swap) and the request is refused.
 * What stays open: a request served by a Worker isolate that still holds the old settings (they are cached for up to
 * `TRIP_TTL_MS`, 30 s, in each isolate: worker/trips.ts) can save money at the old base after step 3. Only a trip with no money at
 * all can reach this, which in practice is a trip being set up; cached rates are safe in that window, since each rate day records
 * the base it was fetched for.
 *
 * Any other change is also written only over the record it read. When another change was saved meanwhile, it is made again on that
 * newer record (three tries, then `conflict`), so turning the assistant off and adding a currency at once both stay.
 */
export async function changeTripSettings(env: MoneyEnv, tripId: string, input: unknown, now = new Date().toISOString(), tries = 3): Promise<SettingsChangeResult> {
  const parsed = SettingsChangeSchema.safeParse(input);
  if (!parsed.success) return { ok: false, status: 400, code: "invalid", fields: Object.fromEntries(parsed.error.issues.map((i) => [fieldOf(i.path), i.message])) };
  const change = parsed.data;
  if (change.languages !== undefined && !parseTripLanguages(change.languages).ok) return { ok: false, status: 400, code: "languages", fields: { languages: "languages" } };
  const row = await env.DB.prepare("SELECT settings FROM trips WHERE id=?").bind(tripId).first<{ settings: string }>();
  if (!row) return { ok: false, status: 404, code: "not_found" };
  const old = TripSettingsSchema.safeParse(JSON.parse(row.settings));
  if (!old.success) return { ok: false, status: 400, code: "invalid", fields: { settings: "stored settings do not pass the schema" } };
  const next = TripSettingsSchema.safeParse(merged(old.data, change));
  if (!next.success) return { ok: false, status: 400, code: "invalid", fields: Object.fromEntries(next.error.issues.map((i) => [fieldOf(i.path), i.message])) };
  const changed = SETTINGS_FIELDS.filter((k) => change[k] !== undefined);
  const rebase = next.data.money.localCurrency !== old.data.money.localCurrency;
  if (!rebase) {
    const r = await env.DB.prepare("UPDATE trips SET settings=?1, updated_at=?2 WHERE id=?3 AND settings=?4").bind(JSON.stringify(next.data), now, tripId, row.settings).run();
    if (!r.meta.changes) return tries > 1 ? changeTripSettings(env, tripId, input, now, tries - 1) : { ok: false, status: 409, code: "conflict" };
    clearTripCache();
    return { ok: true, settings: next.data, changed };
  }
  const locked = (held: MoneyKind[]): SettingsChangeResult => ({ ok: false, status: 409, code: "currency_locked", held, fields: { currency: "locked" } });
  // 1. Money already there: refused, nothing written.
  const before = await moneyHeld(env, tripId);
  if (before.length) return locked(before);
  // 2. Only over the record read above.
  const text = JSON.stringify(next.data);
  const swapped = await env.DB.prepare("UPDATE trips SET settings=?1, updated_at=?2 WHERE id=?3 AND settings=?4").bind(text, now, tripId, row.settings).run();
  if (!swapped.meta.changes) return { ok: false, status: 409, code: "conflict" };
  clearTripCache();
  // 3. Read again, and clear the old base's cached rates, in one batch of the trip's database.
  const db = tripDb(env, tripId);
  const [again] = await db.batch([db.prepare(MONEY_HELD_SQL), db.prepare("DELETE FROM fx_days"), db.prepare("DELETE FROM fx_rates")]);
  const raced = MONEY_KINDS.filter((k) => Number((again.results?.[0] as Record<string, number> | undefined)?.[k] ?? 0) !== 0);
  if (!raced.length && (await publishedHoldsMoney(env, tripId))) raced.push("published");
  if (raced.length) {
    await env.DB.prepare("UPDATE trips SET settings=?1, updated_at=?2 WHERE id=?3 AND settings=?4").bind(row.settings, now, tripId, text).run();
    clearTripCache();
    return locked(raced);
  }
  return { ok: true, settings: next.data, changed };
}

export type CurrencyAddResult =
  | { ok: true; settings: TripSettings; added: boolean }
  | { ok: false; status: 400 | 404 | 409; code: "invalid" | "unknown_currency" | "too_many" | "not_found" };

/**
 * Add a currency to the trip's list (roadmap D.3): any traveler may, and it is then offered to everyone on the trip. The same
 * checked write as every other settings change: the whole record passes the settings schema before it is written. Already on the
 * list: nothing is written, and the answer says so (`added: false`). Whether the rate source publishes it is the caller's to ask
 * first (worker/fx.ts ecbHasRate), since a currency with no rate cannot be shown.
 */
export async function addTripCurrency(env: Pick<Env, "DB">, tripId: string, input: unknown, now = new Date().toISOString()): Promise<CurrencyAddResult> {
  const parsed = currencyCode.safeParse(input);
  if (!parsed.success) return { ok: false, status: 400, code: "invalid" };
  const code = parsed.data;
  if (!isKnownCurrency(code)) return { ok: false, status: 400, code: "unknown_currency" };
  // Two travelers adding at once: the write applies only to the record it read, and the loser reads again and adds to that.
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await env.DB.prepare("SELECT settings FROM trips WHERE id=?").bind(tripId).first<{ settings: string }>();
    if (!row) return { ok: false, status: 404, code: "not_found" };
    const old = TripSettingsSchema.safeParse(JSON.parse(row.settings));
    if (!old.success) return { ok: false, status: 400, code: "invalid" };
    const list = tripCurrencies(old.data);
    if (list.includes(code)) return { ok: true, settings: old.data, added: false };
    if (list.length >= MAX_TRIP_CURRENCIES) return { ok: false, status: 409, code: "too_many" };
    const next = TripSettingsSchema.safeParse({ ...old.data, money: { ...old.data.money, currencies: [...list, code] } });
    if (!next.success) return { ok: false, status: 400, code: "invalid" };
    const r = await env.DB.prepare("UPDATE trips SET settings=?1, updated_at=?2 WHERE id=?3 AND settings=?4").bind(JSON.stringify(next.data), now, tripId, row.settings).run();
    if (!r.meta.changes) continue;
    clearTripCache();
    return { ok: true, settings: next.data, added: true };
  }
  return { ok: false, status: 409, code: "invalid" };
}

export type ThemeChangeResult = { ok: true } | { ok: false; status: 400 | 404; code: "invalid" | "contrast" | "not_found"; fields?: Record<string, string> };

/**
 * Give a trip a new look: a whole theme (the owner's picker), checked by the theme schema, or a look of the gallery by its id
 * (the admin's choice), which the gallery checked when it was saved and `setTripTheme` reads through the same schema.
 */
export async function changeTripTheme(env: Pick<Env, "DB">, tripId: string, choice: { theme: unknown } | { themeId: string }): Promise<ThemeChangeResult> {
  if ("themeId" in choice) return (await setTripTheme(env, tripId, { themeId: choice.themeId })) ? { ok: true } : { ok: false, status: 404, code: "not_found" };
  const checked = ThemeSchema.safeParse(choice.theme);
  if (!checked.success) {
    const contrast = checked.error.issues.some(isContrastIssue);
    return { ok: false, status: 400, code: contrast ? "contrast" : "invalid", fields: themeFieldErrors(checked.error.issues) };
  }
  return (await setTripTheme(env, tripId, { theme: checked.data })) ? { ok: true } : { ok: false, status: 404, code: "not_found" };
}
