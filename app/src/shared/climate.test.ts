import { describe, expect, it } from "vitest";
import { climateFor, monthDays, typicalDays } from "./climate";

import { tripSettings } from "./trip-settings";

const days = (a: string, b: string) => {
  const out: string[] = [];
  for (let t = Date.parse(`${a}T00:00:00Z`); t <= Date.parse(`${b}T00:00:00Z`); t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
};

describe("climate", () => {
  it("covers every trip city for every day of the trip window", () => {
    expect(days(tripSettings().dates.windowStart, tripSettings().dates.windowEnd)).toEqual(expect.arrayContaining(days(tripSettings().dates.start, tripSettings().dates.end)));
    expect(tripSettings().weatherCities).not.toHaveLength(0);
    for (const { city } of tripSettings().weatherCities) for (const d of days(tripSettings().dates.windowStart, tripSettings().dates.windowEnd)) expect(climateFor(city, d), `${city} ${d}`).toBeDefined();
  });
  it("keeps each day's numbers in order", () => {
    expect(tripSettings().weatherCities).not.toHaveLength(0);
    expect(days(tripSettings().dates.windowStart, tripSettings().dates.windowEnd)).not.toHaveLength(0);
    for (const { city } of tripSettings().weatherCities)
      for (const d of days(tripSettings().dates.windowStart, tripSettings().dates.windowEnd)) {
        const c = climateFor(city, d)!;
        expect(c.cold).toBeLessThanOrEqual(c.lo);
        expect(c.lo).toBeLessThan(c.hi);
        expect(c.hi).toBeLessThanOrEqual(c.warm);
        expect(c.rain).toBeGreaterThanOrEqual(0);
        expect(c.rain).toBeLessThanOrEqual(100);
      }
  });
  it("has nothing for a city or date outside the trip", () => {
    expect(climateFor("nowhere", "2027-02-18")).toBeUndefined();
    expect(climateFor(tripSettings().weatherCities[0].city, "2027-06-18")).toBeUndefined();
  });
});

describe("typical days worked out from history (a trip whose settings carry none)", () => {
  /** `years` years of one fortnight around 25 December: every day the same high, low and rain, but for what `f` changes. */
  const history = (years: number, f: (iso: string) => Partial<{ hi: number | null; lo: number | null; rain: number | null }> = () => ({})) => {
    const out = { time: [] as string[], hi: [] as (number | null)[], lo: [] as (number | null)[], rain: [] as (number | null)[] };
    for (let y = 2016; y < 2016 + years; y++)
      for (const iso of days(`${y}-12-18`, `${y + 1}-01-03`)) {
        const d = { hi: 24, lo: 14, rain: 0, ...f(iso) };
        out.time.push(iso);
        out.hi.push(d.hi);
        out.lo.push(d.lo);
        out.rain.push(d.rain);
      }
    return out;
  };

  it("monthDays: every date of a window once, across New Year", () => {
    expect(monthDays("2026-12-30", "2027-01-02")).toEqual(["12-30", "12-31", "01-01", "01-02"]);
    expect(monthDays("2027-02-05", "2027-02-05")).toEqual(["02-05"]);
    expect(monthDays("2027-02-06", "2027-02-05")).toEqual([]);
  });

  it("a date's typical day is the seven days around it in every year: averages, the one-in-ten extremes and the share of wet days", () => {
    // 25 December: one hot afternoon and one cold night in each year's week, and rain on two of its seven days.
    const t = typicalDays(
      history(10, (iso) => ({ ...(iso.endsWith("12-24") ? { hi: 38 } : {}), ...(iso.endsWith("12-26") ? { lo: 7 } : {}), rain: iso.endsWith("12-22") || iso.endsWith("12-28") ? 5 : 0.4 })),
      ["12-25", "01-01", "06-01"],
    );
    // (6 x 24 + 38) / 7 = 26; (6 x 14 + 7) / 7 = 13; a tenth of the nights are under 7, a tenth of the afternoons over 38; 2 wet days in 7.
    expect(t["12-25"]).toEqual([26, 13, 7, 38, 29]);
    // New Year's Day reaches back into December and on into January of the next year; nothing hot, cold or wet is in its week.
    expect(t["01-01"]).toEqual([24, 14, 14, 24, 0]);
    // No history for a date: no typical day.
    expect(t["06-01"]).toBeUndefined();
  });

  it("a missing reading is left out of that reading only, too little history gives no day, and a rounded zero is never -0", () => {
    const gaps = typicalDays(history(10, (iso) => (iso.startsWith("2016") ? { hi: null } : { lo: -0.4 })), ["12-25"]);
    // 2016 has no highs (the other nine years' 24 stand) and keeps its lows of 14: (63 x -0.4 + 7 x 14) / 70 = 1. The cold night, -0.4, is 0.
    expect(gaps["12-25"]).toEqual([24, 1, 0, 24, 0]);
    expect(Object.is(gaps["12-25"][2], -0)).toBe(false);
    expect(typicalDays(history(1), ["12-25"])).toEqual({});
    expect(typicalDays({}, ["12-25"])).toEqual({});
    expect(typicalDays({ time: ["nonsense", 4], hi: ["x"], lo: [], rain: [] }, ["12-25"])).toEqual({});
  });

  it("climateFor reads the fetched numbers for a town the settings have none for, and the settings' own first", () => {
    const fetched = { somewhere: { "02-18": [25, 14, 9, 36, 23] as [number, number, number, number, number] } };
    expect(climateFor("somewhere", "2027-02-18", fetched)).toEqual({ hi: 25, lo: 14, cold: 9, warm: 36, rain: 23 });
    expect(climateFor("somewhere", "2027-02-19", fetched)).toBeUndefined();
    const own = tripSettings().weatherCities[0].city;
    expect(climateFor(own, "2027-02-18", { [own]: { "02-18": [99, 98, 97, 100, 50] } })).toEqual(climateFor(own, "2027-02-18"));
  });
});
