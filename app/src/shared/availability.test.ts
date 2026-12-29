import { describe, expect, it } from "vitest";
import { fixtureSettings } from "../test/trip-settings";
import { type Availability, byDay, canManageBlock, cleanReason, hoursOn, inTripWindow, inZone, intervalProblem, onDay, sameClock } from "./availability";
import { settingsFromSetup, TripSetupSchema } from "./trip-setup";

const b = (over: Partial<Availability>): Availability => ({ id: "av-1", user_id: "u1", user: "Blair", date: "2027-02-11", start: "09:00", end: "10:00", reason: "", created_at: "", updated_at: "", ...over });

describe("unavailable hours", () => {
  it("a block is a 24-hour start before its end, on one day", () => {
    expect(intervalProblem("09:00", "17:30")).toBeNull();
    expect(intervalProblem("00:00", "23:59")).toBeNull();
    expect(intervalProblem("17:00", "09:00")).toBe("order");
    expect(intervalProblem("09:00", "09:00")).toBe("order");
    expect(intervalProblem("", "09:00")).toBe("start");
    expect(intervalProblem("9:00", "10:00")).toBe("start");
    expect(intervalProblem("09:00", "24:00")).toBe("end");
    expect(intervalProblem("09:00", "10:61")).toBe("end");
  });
  it("a reason loses control characters and edge spaces", () => {
    expect(cleanReason("  Work\n\tshift \u0007 ")).toBe("Work shift");
  });
  it("a day's blocks come earliest first, and only that day's", () => {
    const list = [b({ id: "c", start: "13:00", end: "14:00" }), b({ id: "a", start: "08:00", end: "09:00" }), b({ id: "x", date: "2027-02-12" }), b({ id: "b", start: "08:00", end: "12:00", user_id: "u2" })];
    expect(onDay(list, "2027-02-11").map((x) => x.id)).toEqual(["a", "b", "c"]);
  });
  it("the hours page groups every block by day in date order", () => {
    const list = [b({ id: "late", date: "2027-02-13" }), b({ id: "x2", start: "12:00", end: "13:00" }), b({ id: "x1" })];
    expect(byDay(list).map((d) => [d.date, d.blocks.map((x) => x.id)])).toEqual([
      ["2027-02-11", ["x1", "x2"]],
      ["2027-02-13", ["late"]],
    ]);
    expect(byDay([])).toEqual([]);
  });
  it("a traveler manages their own blocks, an owner anyone's", () => {
    expect(canManageBlock(b({}), { id: "u1", owner: false })).toBe(true);
    expect(canManageBlock(b({}), { id: "u2", owner: false })).toBe(false);
    expect(canManageBlock(b({}), { id: "u2", owner: true })).toBe(true);
    expect(canManageBlock(b({}), { id: null, owner: false })).toBe(false);
  });
  it("is a setting of the trip, off unless turned on, and a block sits in the trip's window", () => {
    const s = fixtureSettings();
    expect(hoursOn({ ...s, unavailableHours: true })).toBe(true);
    expect(hoursOn({ ...s, unavailableHours: undefined })).toBe(false);
    expect(hoursOn({ ...s, unavailableHours: false })).toBe(false);
    expect(inTripWindow(s.dates.windowStart, s)).toBe(true);
    expect(inTripWindow("2001-01-01", s)).toBe(false);
  });
  it("a trip-zone time reads on another zone's clock, with the day when it moves", () => {
    expect(inZone("2027-02-11", "09:00", "Europe/Lisbon", "America/Toronto")).toEqual({ time: "04:00", dayShift: 0 });
    expect(inZone("2027-02-11", "02:00", "Europe/Lisbon", "America/Toronto")).toEqual({ time: "21:00", dayShift: -1 });
    expect(inZone("2027-02-11", "17:00", "Europe/Lisbon", "Pacific/Apia")).toEqual({ time: "06:00", dayShift: 1 });
    expect(inZone("2027-02-11", "nope", "Europe/Lisbon", "Pacific/Apia")).toBeNull();
    expect(sameClock("2027-02-11", "Europe/Lisbon", "Europe/London")).toBe(true);
    expect(sameClock("2027-02-11", "Europe/Lisbon", "Europe/Madrid")).toBe(false);
  });
  it("the trip creation question turns them on, and left out they are off", () => {
    const base = { name: "A trip", address: "a-trip", where: { country: "Portugal" }, when: { kind: "dates", start: "2027-02-09", end: "2027-02-14" }, timeZone: "Europe/Lisbon", currency: "EUR", languages: ["en"], pace: "balanced", budget: "moderate", ownerNationalities: [] };
    expect(settingsFromSetup(TripSetupSchema.parse(base)).unavailableHours).toBeUndefined();
    expect(settingsFromSetup(TripSetupSchema.parse({ ...base, unavailableHours: true })).unavailableHours).toBe(true);
    expect(TripSetupSchema.safeParse({ ...base, unavailableHours: "yes" }).success).toBe(false);
  });
});
