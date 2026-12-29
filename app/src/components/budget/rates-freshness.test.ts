/**
 * Q.20: Budget warns that exchange rates are old only when the newest rates the source could have published are missing. The source is
 * the ECB's reference rates (through Frankfurter): around 16:00 CET (Frankfurt time) on working days, none at weekends or on TARGET
 * closing days. On Sunday 29 November 2026 the budget said the rates "from 27 Nov 2026" were old; 27 November was the Friday.
 */
import { describe, expect, it } from "vitest";
import { planningRates, ratesFreshness } from "./model";

/** Rates the ECB published on `day`, as the Worker stores them. */
const ecb = (day: string) => planningRates({ date: day, rate_date: day, rates: { XAB: 1.5 }, source: "ecb" });
const at = (iso: string) => Date.parse(iso);

describe("whether the newest rates the source could have published are present (Q.20)", () => {
  const friday = ecb("2026-11-27");
  it("Saturday: Friday's rates are the newest there are", () => {
    expect(ratesFreshness(friday, at("2026-11-28T11:00:00Z"))).toBe("current");
  });
  it("Sunday (the day it warned): Friday's rates are the newest there are", () => {
    expect(ratesFreshness(friday, at("2026-11-29T09:00:00Z"))).toBe("current");
    expect(ratesFreshness(friday, at("2026-11-29T22:59:00Z"))).toBe("current");
  });
  it("Monday before the day's rates arrive (16:00 in Frankfurt, plus time for the source and the hourly refresh)", () => {
    expect(ratesFreshness(friday, at("2026-11-30T09:00:00Z"))).toBe("current");
    expect(ratesFreshness(friday, at("2026-11-30T16:59:00Z"))).toBe("current");
  });
  it("a missing working day is tolerated for two working days (a TARGET holiday: at most two in a row, Good Friday and Easter Monday, 25 and 19 December)", () => {
    // Monday evening and Tuesday evening with Friday's rates: one, then two working days missing.
    expect(ratesFreshness(friday, at("2026-11-30T19:00:00Z"))).toBe("current");
    expect(ratesFreshness(friday, at("2026-12-01T19:00:00Z"))).toBe("current");
    // Easter 2027: Thursday 25 March's rates, then nothing until Tuesday 30 March's.
    expect(ratesFreshness(ecb("2027-03-25"), at("2027-03-29T20:00:00Z"))).toBe("current");
  });
  it("a truly stale day: three working days whose rates were due are missing", () => {
    // Wednesday before 18:00 in Frankfurt: Monday and Tuesday missing, still tolerated; after: Wednesday's too.
    expect(ratesFreshness(friday, at("2026-12-02T16:30:00Z"))).toBe("current");
    expect(ratesFreshness(friday, at("2026-12-02T17:30:00Z"))).toBe("old");
    expect(ratesFreshness(friday, at("2026-12-07T12:00:00Z"))).toBe("old");
  });
  it("the time of day is Frankfurt's, summer time included, not the trip's or UTC's", () => {
    // Summer (CEST, UTC+2): Friday 26 June 2026's rates on Wednesday 1 July. Due at 18:00 in Frankfurt = 16:00 UTC.
    const june = ecb("2026-06-26");
    expect(ratesFreshness(june, at("2026-07-01T15:30:00Z"))).toBe("current"); // 17:30 in Frankfurt
    expect(ratesFreshness(june, at("2026-07-01T16:30:00Z"))).toBe("old"); // 18:30 in Frankfurt (a fixed UTC+1 would say 17:30)
    // A trip far east (UTC+13) is already on Monday while Frankfurt is on Sunday evening: Friday's rates are still the newest.
    expect(ratesFreshness(friday, at("2026-11-29T19:30:00Z"))).toBe("current"); // already Monday 08:30 at UTC+13
  });
  it("older rates the Worker fell back on, and no rates at all, are still said", () => {
    expect(ratesFreshness(planningRates({ date: "2026-11-27", rate_date: "2026-11-27", rates: { XAB: 1.5 }, source: "fallback" }), at("2026-11-28T11:00:00Z"))).toBe("fallback");
    expect(ratesFreshness(planningRates(null), at("2026-11-28T11:00:00Z"))).toBe("none");
  });
});
