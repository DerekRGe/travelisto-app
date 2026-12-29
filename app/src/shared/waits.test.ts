import { describe, expect, it } from "vitest";
import { inFarEastZone, inWestZone } from "../test/trip-settings";
import { afterTripDays, ROUTINE_TIMEOUT_DAYS, WAIT_DAYS, waitedOver } from "./waits";

inFarEastZone();

const ms = (iso: string) => Date.parse(iso);

describe("waitedOver: ages on the trip's own clock", () => {
  const since = "2026-11-07T10:00:00.000Z"; // 18:00 on the 14th in the trip's zone

  it("is not over a day until the same time of day on the next trip day", () => {
    expect(waitedOver(since, WAIT_DAYS.idea, ms("2026-11-08T09:59:00Z"))).toBe(false);
    expect(waitedOver(since, WAIT_DAYS.idea, ms("2026-11-08T10:01:00Z"))).toBe(true);
  });

  it("moves on by whole trip days at the same time of day", () => {
    expect(afterTripDays(since, 3)).toBe(ms("2026-11-10T10:00:00Z"));
  });

  it("says nothing for a missing or unreadable time", () => {
    expect(waitedOver(undefined, 1, ms("2026-12-25T00:00:00Z"))).toBe(false);
    expect(waitedOver(null, 1, ms("2026-12-25T00:00:00Z"))).toBe(false);
    expect(waitedOver("not a time", 1, ms("2026-12-25T00:00:00Z"))).toBe(false);
  });

  it("holds the thresholds the architecture table names", () => {
    expect(WAIT_DAYS).toEqual({ idea: 1, passed: 3, booking: 3, cancelled: 3, email: 3 });
    expect(ROUTINE_TIMEOUT_DAYS).toBe(7);
    expect(waitedOver(since, WAIT_DAYS.passed, ms("2026-11-10T09:00:00Z"))).toBe(false);
    expect(waitedOver(since, WAIT_DAYS.passed, ms("2026-11-10T11:00:00Z"))).toBe(true);
  });
});

describe("afterTripDays across a clock change west of UTC", () => {
  inWestZone();

  it("keeps the same time of day when the clocks go back, so the three days are 73 hours", () => {
    const since = "2027-11-06T01:00:00.000Z"; // 18:00 on 5 Nov (PDT)
    expect(afterTripDays(since, 3)).toBe(ms("2027-11-09T02:00:00Z")); // 18:00 on 8 Nov (PST)
    expect(waitedOver(since, 3, ms("2027-11-09T01:59:00Z"))).toBe(false);
    expect(waitedOver(since, 3, ms("2027-11-09T02:01:00Z"))).toBe(true);
  });
});
