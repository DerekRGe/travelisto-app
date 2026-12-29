// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { CALENDAR_ZONE_KEY, readCalendarZone, writeCalendarZone, zoneChoices } from "./calendar-zone";

beforeEach(() => localStorage.clear());

describe("the calendar's zone, kept on the device", () => {
  it("keeps a pick, forgets it on null, and ignores a stored name the browser does not know", () => {
    expect(readCalendarZone()).toBeNull();
    writeCalendarZone("Asia/Tokyo");
    expect(readCalendarZone()).toBe("Asia/Tokyo");
    writeCalendarZone(null);
    expect(readCalendarZone()).toBeNull();
    localStorage.setItem(CALENDAR_ZONE_KEY, "Not/AZone");
    expect(readCalendarZone()).toBeNull();
  });

  it("lists the device's zone first, then the trip's, then the rest, each once", () => {
    const c = zoneChoices("Australia/Sydney", ["Europe/Lisbon", "Australia/Sydney", "Asia/Tokyo"], ["Asia/Tokyo", "Africa/Cairo", "Europe/Lisbon", "Australia/Sydney"]);
    expect(c).toEqual({ device: "Australia/Sydney", trip: ["Europe/Lisbon", "Asia/Tokyo"], rest: ["Africa/Cairo"] });
  });
});
