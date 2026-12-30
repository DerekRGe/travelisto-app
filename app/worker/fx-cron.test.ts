/**
 * The timer keeps every day's exchange rates (issue #75, roadmap O.7): a missing past day is fetched, a failed fetch is tried again on
 * a later tick, a currency added later is filled into the days already stored, and the shared database's per-tick budget is untouched.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tripToday } from "../src/shared/deadline";
import { tripSettings } from "../src/shared/trip-settings";
import { d1Usage, metered } from "./d1-budget";
import { fxBackfill, fxFor, FX_BACKFILL_DAYS } from "./fx";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
/** Per 1 unit of the trip's own currency (EUR). A code not here is one the source does not publish. */
let source: Record<string, number>;
let down = false;
let calls: string[] = [];

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const weekday = (d: string) => ![0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay());

beforeEach(async () => {
  await h.reset();
  await h.tripDb.prepare("DELETE FROM fx_days").run();
  source = { AUD: 1.6, USD: 1.08, CAD: 1.5 };
  down = false;
  calls = [];
  vi.restoreAllMocks();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    calls.push(url.pathname);
    if (down) throw new TypeError("offline");
    const symbols = (url.searchParams.get("symbols") ?? "").split(",").filter((c) => c in source);
    const per = Object.fromEntries(symbols.map((c) => [c, source[c]]));
    const range = url.pathname.match(/(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})/);
    if (range) {
      const rates: Record<string, Record<string, number>> = {};
      for (let d = range[1]; d <= range[2]; d = addDays(d, 1)) if (weekday(d)) rates[d] = per;
      return Response.json({ amount: 1, base: "EUR", start_date: range[1], end_date: range[2], rates });
    }
    const date = url.pathname.match(/(\d{4}-\d{2}-\d{2})/)?.[1] ?? tripToday();
    return Response.json({ amount: 1, base: "EUR", date, rates: per });
  });
});

const seed = (date: string, rates: Record<string, number>, asked?: string[]) =>
  h.tripDb
    .prepare("INSERT INTO fx_days (date,rate_date,rates,source,fetched_at) VALUES (?,?,?,?,?)")
    .bind(date, date, JSON.stringify({ ...rates, _base: "EUR", ...(asked ? { _asked: asked } : {}) }), "ecb", new Date().toISOString())
    .run();
const days = async () => (await h.tripDb.prepare("SELECT date, rate_date, rates FROM fx_days ORDER BY date").all<{ date: string; rate_date: string; rates: string }>()).results;
const tick = () => h.scheduled();

describe("the timer fills the days it missed", () => {
  it("fetches every missing day since the oldest stored one, with one request", async () => {
    const today = tripToday();
    // Eight days back: the filled window always holds a whole weekend, whatever day the test runs.
    const seeded = addDays(today, -8);
    await seed(seeded, { AUD: 0.5, USD: 0.5, CAD: 0.5 });
    await tick();
    const got = await days();
    for (const n of [7, 6, 5, 4, 3, 2, 1]) expect(got.map((r) => r.date)).toContain(addDays(today, -n));
    expect(got.map((r) => r.date)).toContain(today);
    const filled = got.filter((r) => r.date > seeded && r.date < today);
    // A weekend day carries the nearest earlier published day (the Friday before it), as fxFor does.
    const weekend = filled.filter((r) => !weekday(r.date));
    expect(weekend.length).toBeGreaterThanOrEqual(2);
    for (const r of weekend) {
      expect(weekday(r.rate_date)).toBe(true);
      expect(r.rate_date < r.date && r.rate_date >= addDays(r.date, -2)).toBe(true);
    }
    const weekdays = filled.filter((r) => weekday(r.date));
    expect(weekdays).not.toHaveLength(0);
    for (const r of weekdays) expect(JSON.parse(r.rates)).toMatchObject({ AUD: 0.625, _asked: ["AUD", "CAD", "USD"] });
    expect(calls.filter((c) => c.includes(".."))).toHaveLength(1);
  });

  it("tries a failed fetch again on the next tick", async () => {
    const today = tripToday();
    await seed(addDays(today, -3), { AUD: 0.5, USD: 0.5, CAD: 0.5 });
    down = true;
    await tick();
    expect((await days()).map((r) => r.date)).toEqual([addDays(today, -3)]);
    down = false;
    await tick();
    const got = (await days()).map((r) => r.date);
    expect(got).toEqual(expect.arrayContaining([addDays(today, -3), addDays(today, -2), addDays(today, -1), today]));
  });

  it("fills a currency added after the days were stored, and asks once for one the source does not publish", async () => {
    const today = tripToday();
    for (const n of [3, 2, 1]) await seed(addDays(today, -n), { AUD: 0.625, USD: 0.9259 });
    source = { AUD: 1.6, USD: 1.08, CAD: 1.5 };
    await tick();
    const past = (await days()).filter((r) => r.date < today);
    expect(past).not.toHaveLength(0);
    for (const r of past) expect(JSON.parse(r.rates)).toMatchObject({ AUD: 0.625, CAD: 0.6667 });
    // The source drops CAD: it is asked for once more per day, never on every tick.
    await h.tripDb.prepare("UPDATE fx_days SET rates=json_remove(rates,'$.CAD','$._asked')").run();
    source = { AUD: 1.6, USD: 1.08 };
    await tick();
    calls = [];
    await tick();
    expect(calls.filter((c) => c.includes(".."))).toHaveLength(0);
  });

  it("writes one chunk a tick, oldest first, and none of it to the shared database's budget", async () => {
    const today = tripToday();
    await seed(addDays(today, -200), { AUD: 0.5, USD: 0.5, CAD: 0.5 });
    const m = metered(h.env);
    const written = await h.inTrip(() => fxBackfill(m));
    expect(written).toBeLessThanOrEqual(FX_BACKFILL_DAYS);
    expect(written).toBeGreaterThan(20);
    expect(d1Usage(m)!.used).toBe(0);
    const got = await days();
    expect(got[1].date).toBe(addDays(today, -199));
    expect(got.at(-1)!.date).toBe(addDays(today, -200 + written));
    // The next tick carries on where this one stopped.
    await h.inTrip(() => fxBackfill(m));
    expect((await days()).length).toBeGreaterThan(written + 1);
  });

  it("keeps a rate another request stored while it was fetching, and the codes that request asked for", async () => {
    const today = tripToday();
    const day = addDays(today, -1);
    await seed(addDays(today, -2), { AUD: 0.5, USD: 0.5, CAD: 0.5 }, ["AUD", "CAD", "USD"]);
    await seed(day, { AUD: 0.5 }, ["AUD"]);
    // Between the backfill's read and its write, a currency being added stores its rate for that day (ecbHasRate, fxFor).
    vi.mocked(globalThis.fetch).mockImplementationOnce(async (input) => {
      await h.tripDb.prepare("UPDATE fx_days SET rates=? WHERE date=?").bind(JSON.stringify({ AUD: 0.5, JPY: 160, _base: "EUR", _asked: ["AUD", "JPY"] }), day).run();
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      const range = url.pathname.match(/(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})/)!;
      const rates: Record<string, Record<string, number>> = {};
      for (let d = range[1]; d <= range[2]; d = addDays(d, 1)) rates[d] = { AUD: 1.6, USD: 1.08, CAD: 1.5 };
      return Response.json({ amount: 1, base: "EUR", start_date: range[1], end_date: range[2], rates });
    });
    expect(await h.inTrip(() => fxBackfill(h.env))).toBe(1);
    const stored = JSON.parse((await days()).find((r) => r.date === day)!.rates);
    expect(stored).toMatchObject({ JPY: 160, USD: 0.9259, CAD: 0.6667, _base: "EUR", _asked: ["AUD", "CAD", "JPY", "USD"] });
  });

  it("leaves a day it already holds in full alone, and does nothing with no fetch for a failed answer", async () => {
    const today = tripToday();
    await seed(addDays(today, -2), { AUD: 9, USD: 9, CAD: 9 }, ["AUD", "CAD", "USD"]);
    await seed(addDays(today, -1), { AUD: 9, USD: 9, CAD: 9 }, ["AUD", "CAD", "USD"]);
    expect(await h.inTrip(() => fxBackfill(h.env))).toBe(0);
    expect(calls).toEqual([]);
    expect(JSON.parse((await days())[0].rates).AUD).toBe(9);
  });
});

/**
 * A day stored before the source published it holds the day before's rates, and is asked for again until it can be counted on
 * (roadmap R.9). The clock is fixed (January 2027, before the fixture trip's window), and this source publishes a weekday's own
 * rates at 15:00 UTC, different every day; a closing day has none.
 */
describe("a day stored before its publication", () => {
  // Wednesday 13 January 2027. In Sydney it ends at 13:00 UTC, two hours before the source publishes.
  const DAY = "2027-01-13";
  const BEFORE = "2027-01-12";
  const SYDNEY = "sydney.trip.test";
  let closed: Set<string>;
  /** The newest day the source has taken in, when it lags behind the clock. */
  let newest: string;
  let ranges: string[];

  const perLocal = (day: string, base: string, code: string) => (source[code] + Number(day.slice(8)) / 100) * (base === "EUR" ? 1 : 0.9);
  /** What a stored row holds for `code` when its rates are `day`'s. */
  const rate = (day: string, code = "AUD", base = "EUR") => Math.round(10_000 / perLocal(day, base, code)) / 10_000;
  const published = (day: string) => weekday(day) && !closed.has(day) && day <= newest && Date.now() >= Date.parse(`${day}T15:00:00Z`);

  const at = (iso: string) => vi.setSystemTime(new Date(iso));
  const addSydney = async (id = "sydney-trip", hostname = SYDNEY, localCurrency = "EUR") => {
    const s = await h.inTrip(() => tripSettings());
    await h.addTrip(id, hostname, { ...s, timeZone: "Australia/Sydney", money: { ...s.money, localCurrency } });
    await h.tripDbFor(id).prepare("DELETE FROM fx_days").run();
    return h.tripDbFor(id);
  };
  type Db = Awaited<ReturnType<typeof addSydney>>;
  const rowOf = async (db: Db, date = DAY) => {
    const r = await db.prepare("SELECT rate_date, rates FROM fx_days WHERE date=?").bind(date).first<{ rate_date: string; rates: string }>();
    return { rate_date: r!.rate_date, rates: JSON.parse(r!.rates) as Record<string, number> };
  };
  const put = (db: Db, date: string, rateDate: string, fetchedAt: string, extra: Record<string, number> = {}) =>
    db
      .prepare("INSERT INTO fx_days (date,rate_date,rates,source,fetched_at) VALUES (?,?,?,?,?)")
      .bind(date, rateDate, JSON.stringify({ AUD: rate(rateDate), USD: rate(rateDate, "USD"), CAD: rate(rateDate, "CAD"), ...extra, _base: "EUR", _asked: ["AUD", "CAD", "USD"] }), "ecb", fetchedAt)
      .run();
  const backfill = (host = SYDNEY) => h.inTrip(() => fxBackfill(h.env), host);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    closed = new Set();
    newest = "2099-12-31";
    ranges = [];
    vi.mocked(globalThis.fetch).mockImplementation(async (input) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      calls.push(url.pathname);
      if (down) throw new TypeError("offline");
      const base = url.searchParams.get("base")!;
      const symbols = (url.searchParams.get("symbols") ?? "").split(",").filter((c) => c in source && c !== base);
      const per = (day: string) => Object.fromEntries(symbols.map((c) => [c, perLocal(day, base, c)]));
      const range = url.pathname.match(/(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})/);
      if (range) {
        ranges.push(`${range[1]}..${range[2]}`);
        const rates: Record<string, unknown> = {};
        for (let d = range[1]; d <= range[2]; d = addDays(d, 1)) if (published(d)) rates[d] = per(d);
        return Response.json({ base, rates });
      }
      let date = url.pathname.match(/(\d{4}-\d{2}-\d{2})/)![1];
      while (!published(date)) date = addDays(date, -1);
      return Response.json({ base, date, rates: per(date) });
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is corrected on a later tick, once published", async () => {
    at(`${DAY}T10:00:00Z`);
    const db = await addSydney();
    await h.scheduled();
    expect(await rowOf(db)).toMatchObject({ rate_date: BEFORE, rates: { AUD: rate(BEFORE) } });
    // Past in Sydney, not yet published: asked, and left as it is.
    at(`${DAY}T13:30:00Z`);
    await h.scheduled();
    expect((await rowOf(db)).rate_date).toBe(BEFORE);
    at(`${DAY}T16:00:00Z`);
    await h.scheduled();
    expect(await rowOf(db)).toMatchObject({ rate_date: DAY, rates: { AUD: rate(DAY) } });
  });

  it("is asked for at most hourly while it may still be published", async () => {
    const db = await addSydney();
    await put(db, DAY, BEFORE, `${DAY}T13:10:00Z`);
    at(`${DAY}T14:00:00Z`);
    expect(await backfill()).toBe(0);
    expect(ranges).toEqual([]);
    at(`${DAY}T14:15:00Z`);
    await backfill();
    expect(ranges).toHaveLength(1);
  });

  it("is corrected when it was stored wrong long ago, without the range growing to reach it", async () => {
    const db = await addSydney();
    const old = "2026-10-07";
    await put(db, old, "2026-10-06", `${old}T10:00:00Z`);
    for (let d = addDays(old, 1); d < DAY; d = addDays(d, 1)) await put(db, d, d, `${DAY}T09:00:00Z`);
    await put(db, DAY, BEFORE, `${DAY}T10:00:00Z`);
    at("2027-01-20T12:00:00Z");
    await backfill();
    expect((await rowOf(db, old)).rate_date).toBe(old);
    expect(ranges).toEqual([`${addDays(old, -7)}..${old}`]);
    await backfill();
    expect(await rowOf(db)).toMatchObject({ rate_date: DAY, rates: { AUD: rate(DAY) } });
  });

  it("leaves a weekend and a closing day their earlier rates, and asks once after they are settled", async () => {
    const db = await addSydney();
    closed.add("2027-01-15");
    await put(db, "2027-01-15", "2027-01-14", "2027-01-15T10:00:00Z");
    await put(db, "2027-01-16", "2027-01-14", "2027-01-16T10:00:00Z");
    await put(db, "2027-01-17", "2027-01-14", "2027-01-17T10:00:00Z");
    at("2027-01-19T12:00:00Z");
    await backfill();
    for (const d of ["2027-01-15", "2027-01-16", "2027-01-17"]) expect((await rowOf(db, d)).rate_date).toBe("2027-01-14");
    expect(ranges).toEqual(["2027-01-08..2027-01-18"]);
    ranges = [];
    calls = [];
    at("2027-01-19T23:00:00Z");
    // Later days are still to be filled; the settled three are not among the days asked for.
    await backfill();
    expect(ranges).toEqual(["2027-01-12..2027-01-19"]);
    for (const d of ["2027-01-15", "2027-01-16", "2027-01-17"]) await h.inTrip(() => fxFor(h.env, d), SYDNEY);
    expect(calls.filter((c) => !c.includes(".."))).toEqual([]);
  });

  it("is tried again after a failed request", async () => {
    const db = await addSydney();
    await put(db, DAY, BEFORE, `${DAY}T10:00:00Z`);
    at("2027-01-14T12:00:00Z");
    down = true;
    expect(await backfill()).toBe(0);
    down = false;
    await backfill();
    expect((await rowOf(db)).rate_date).toBe(DAY);
  });

  it("is corrected for each trip in its own base currency", async () => {
    const eur = await addSydney();
    const usd = await addSydney("usd-trip", "usd.trip.test", "USD");
    at(`${DAY}T10:00:00Z`);
    await h.scheduled();
    at(`${DAY}T16:00:00Z`);
    await h.scheduled();
    expect(await rowOf(eur)).toMatchObject({ rate_date: DAY, rates: { _base: "EUR", AUD: rate(DAY) } });
    expect(await rowOf(usd)).toMatchObject({ rate_date: DAY, rates: { _base: "USD", AUD: rate(DAY, "AUD", "USD") } });
  });

  it("keeps a currency added later, and never takes older rates than it holds", async () => {
    const db = await addSydney();
    await put(db, DAY, BEFORE, `${DAY}T10:00:00Z`, { JPY: 0.006 });
    at("2027-01-14T12:00:00Z");
    await backfill();
    expect(await rowOf(db)).toMatchObject({ rate_date: DAY, rates: { JPY: 0.006, AUD: rate(DAY) } });
    // A source that has fallen behind answers with an older day: the newer rates stay, and the day is not asked for again.
    await db.prepare("DELETE FROM fx_days").run();
    await put(db, DAY, BEFORE, `${DAY}T10:00:00Z`);
    newest = "2027-01-11";
    await backfill();
    expect(await rowOf(db)).toMatchObject({ rate_date: BEFORE, rates: { AUD: rate(BEFORE) } });
    ranges = [];
    at("2027-01-14T20:00:00Z");
    await backfill();
    // It is the 15th in Sydney: only the 14th, which has no row, is asked for.
    expect(ranges).toEqual(["2027-01-07..2027-01-14"]);
  });

  it("leaves a locked record its rate, and gives a new lock the corrected one", async () => {
    const db = await addSydney();
    await put(db, DAY, BEFORE, `${DAY}T10:00:00Z`);
    const locked = JSON.stringify({ date: DAY, rate_date: BEFORE, rates: { AUD: rate(BEFORE) }, source: "ecb", card: null });
    const spend = (id: string, fx: string | null) =>
      db
        .prepare("INSERT INTO expenses (id,paid_by_id,amount,currency,description,category,date,split_ids,created_by_id,created_at,fx,amount_local) VALUES (?,'seed-alex',100,'AUD','x','food',?,'[]','seed-alex','t',?,?)")
        .bind(id, DAY, fx, fx ? 100 * rate(BEFORE) : null)
        .run();
    await spend("ex-old", locked);
    await spend("ex-new", null);
    at("2027-01-14T12:00:00Z");
    await h.scheduled();
    const got = (await db.prepare("SELECT id, fx, amount_local FROM expenses ORDER BY id").all<{ id: string; fx: string; amount_local: number }>()).results;
    expect(rate(DAY)).not.toBe(rate(BEFORE));
    expect(JSON.parse(got[0].fx)).toMatchObject({ rate_date: DAY, rates: { AUD: rate(DAY) } });
    expect(got[0].amount_local).toBeCloseTo(100 * rate(DAY), 2);
    expect(got[1]).toEqual({ id: "ex-old", fx: locked, amount_local: 100 * rate(BEFORE) });
  });

  it("is corrected as soon as it is read, except on an archived trip", async () => {
    const db = await addSydney();
    await put(db, DAY, BEFORE, `${DAY}T10:00:00Z`);
    at("2027-01-14T12:00:00Z");
    await h.db.prepare("UPDATE trips SET life='archived' WHERE id='sydney-trip'").run();
    expect((await h.inTrip(() => fxFor(h.env, DAY), SYDNEY)).rate_date).toBe(BEFORE);
    expect(calls).toEqual([]);
    await h.db.prepare("UPDATE trips SET life='active' WHERE id='sydney-trip'").run();
    at("2027-01-14T13:00:00Z"); // past the trips list's short cache
    expect((await h.inTrip(() => fxFor(h.env, DAY), SYDNEY)).rate_date).toBe(DAY);
    expect((await rowOf(db)).rate_date).toBe(DAY);
  });
});
