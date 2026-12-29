/**
 * The timer keeps every day's exchange rates (issue #75, roadmap O.7): a missing past day is fetched, a failed fetch is tried again on
 * a later tick, a currency added later is filled into the days already stored, and the shared database's per-tick budget is untouched.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tripToday } from "../src/shared/deadline";
import { d1Usage, metered } from "./d1-budget";
import { fxBackfill, FX_BACKFILL_DAYS } from "./fx";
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
