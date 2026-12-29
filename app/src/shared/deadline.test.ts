import { describe, expect, it } from "vitest";
import { addDays, cancelDeadline, deadlineParts, earlierDeadline, isValidTimeZone, tripDayEnd, tripDayStart, tripToday, zonedTimeToUtc } from "./deadline";
import { inFarEastZone, inWestZone } from "../test/trip-settings";

inFarEastZone();

/** M10: a cancellation cutoff keeps its time and time zone, and is compared as an instant. */
describe("zonedTimeToUtc", () => {
  it("turns a local wall time in a zone into the UTC instant", () => {
    expect(zonedTimeToUtc("2026-11-14", "18:00", "Asia/Singapore")).toBe("2026-11-14T10:00:00.000Z");
    expect(zonedTimeToUtc("2026-11-14", "00:30", "Asia/Singapore")).toBe("2026-11-13T16:30:00.000Z");
    expect(zonedTimeToUtc("2026-11-14", "18:00", "Australia/Sydney")).toBe("2026-11-14T07:00:00.000Z"); // AEDT +11
    // Los Angeles leaves daylight time on 2026-11-01: PDT (-7) before, PST (-8) after.
    // (Not Testport: British Columbia stays on -7 from November 2026 in newer tz data.)
    expect(zonedTimeToUtc("2026-10-31", "23:30", "America/Los_Angeles")).toBe("2026-11-01T06:30:00.000Z");
    expect(zonedTimeToUtc("2026-11-02", "23:30", "America/Los_Angeles")).toBe("2026-11-03T07:30:00.000Z");
    expect(zonedTimeToUtc("2026-11-14", "18:00", "UTC")).toBe("2026-11-14T18:00:00.000Z");
  });

  it("refuses nonsense", () => {
    expect(() => zonedTimeToUtc("2026-11-14", "25:00", "Asia/Singapore")).toThrow();
    expect(() => zonedTimeToUtc("2026-11-14", "18:00", "Mars/Olympus")).toThrow();
    expect(isValidTimeZone("Asia/Singapore")).toBe(true);
    expect(isValidTimeZone("Mars/Olympus")).toBe(false);
  });

  it("reads the local date and time back in the booking's zone", () => {
    expect(deadlineParts("2026-11-14T10:00:00.000Z", "Asia/Singapore")).toEqual({ date: "2026-11-14", time: "18:00" });
    expect(deadlineParts("2026-11-14T10:00:00.000Z", "America/Los_Angeles")).toEqual({ date: "2026-11-14", time: "02:00" });
  });
});

describe("cancelDeadline", () => {
  const exact = { cancel_by: "2026-11-14", cancel_at: "2026-11-14T10:00:00.000Z", cancel_tz: "Asia/Singapore" };
  const ms = (iso: string) => Date.parse(iso);

  it("is open until the exact cutoff and closed from it, even on the same day", () => {
    expect(cancelDeadline(exact, ms("2026-11-14T09:59:00Z"))).toMatchObject({ exact: true, open: true });
    expect(cancelDeadline(exact, ms("2026-11-14T10:00:00Z"))).toMatchObject({ exact: true, open: false });
    // The last minute of the 14th on the trip: past the exact cutoff, but a date-only check would still call this free.
    const evening = tripDayEnd("2026-11-14") - 60_000;
    expect(cancelDeadline(exact, evening)?.open).toBe(false);
    expect(cancelDeadline({ cancel_by: "2026-11-14" }, evening)).toMatchObject({ exact: false, open: true });
  });

  it("doesn't depend on where the viewer is: the cutoff is one instant", () => {
    // 20:00 in Faraway on the 14th is 17:00 in Northgate: still open.
    expect(cancelDeadline(exact, ms("2026-11-14T09:00:00Z"))?.open).toBe(true);
    // Late on the 13th in Testport is already the 14th after 18:00 in Northgate.
    expect(cancelDeadline(exact, ms("2026-11-14T10:30:00Z"))?.open).toBe(false);
  });

  it("date-only deadlines stay labelled as such and use the date in the trip's zone", () => {
    const end = tripDayEnd("2026-11-14"); // 00:00 on the 15th in TRIP_TZ
    const d = cancelDeadline({ cancel_by: "2026-11-14" }, end - 60_000); // 23:59 on the trip
    expect(d).toMatchObject({ exact: false, open: true, date: "2026-11-14" });
    expect(cancelDeadline({ cancel_by: "2026-11-14" }, end)?.open).toBe(false);
  });

  it("counts days left from the viewer's trip date to the cutoff's local date", () => {
    expect(cancelDeadline(exact, ms("2026-11-07T10:00:00Z"))?.daysLeft).toBe(7);
    expect(cancelDeadline(exact, ms("2026-11-14T01:00:00Z"))?.daysLeft).toBe(0);
  });

  it("counts days left in trip dates even when the cutoff is in another zone", () => {
    // 23:00 on 14 Nov in Los Angeles is 15:00 on 15 Nov on the trip.
    const la = { cancel_by: "2026-11-14", cancel_at: zonedTimeToUtc("2026-11-14", "23:00", "America/Los_Angeles"), cancel_tz: "America/Los_Angeles" };
    const d = cancelDeadline(la, ms("2026-11-14T01:00:00Z")); // 09:00 on 14 Nov on the trip
    expect(d).toMatchObject({ date: "2026-11-14", time: "23:00", daysLeft: 1 });
  });

  it("returns undefined without a deadline, and picks the earlier of two", () => {
    expect(cancelDeadline({}, Date.now())).toBeUndefined();
    const dateOnly = { cancel_by: "2026-11-14" };
    const later = { cancel_by: "2026-11-15", cancel_at: "2026-11-15T04:00:00.000Z", cancel_tz: "Asia/Singapore" };
    expect(earlierDeadline(later, exact)).toBe(exact);
    expect(earlierDeadline(exact, later)).toBe(exact);
    // Same day: the exact one is the firmer, earlier-or-equal cutoff.
    expect(earlierDeadline(dateOnly, exact)).toBe(exact);
    expect(earlierDeadline(undefined, dateOnly)).toBe(dateOnly);
  });
});

/** Clock changes and the leap day, with fixed expected instants (Los Angeles: forward 2027-03-14 02:00 → 03:00, back 2027-11-07 02:00 → 01:00). */
describe("zonedTimeToUtc across a clock change", () => {
  it("a wall time inside the spring-forward gap comes out shifted by the gap", () => {
    // 02:30 on 14 Mar 2027 never happened in Los Angeles; it is read with the old offset (PST, -8) and so lands at 03:30 PDT.
    expect(zonedTimeToUtc("2027-03-14", "02:30", "America/Los_Angeles")).toBe("2027-03-14T10:30:00.000Z");
    expect(deadlineParts("2027-03-14T10:30:00.000Z", "America/Los_Angeles")).toEqual({ date: "2027-03-14", time: "03:30" });
    // The minute either side of the gap is exact.
    expect(zonedTimeToUtc("2027-03-14", "01:59", "America/Los_Angeles")).toBe("2027-03-14T09:59:00.000Z");
    expect(zonedTimeToUtc("2027-03-14", "03:00", "America/Los_Angeles")).toBe("2027-03-14T10:00:00.000Z");
  });

  it("a wall time repeated by the fall-back resolves to one of its two instants, the same one each call", () => {
    // 01:30 on 7 Nov 2027 happens twice: 08:30Z (PDT) and 09:30Z (PST).
    const first = zonedTimeToUtc("2027-11-07", "01:30", "America/Los_Angeles");
    expect(["2027-11-07T08:30:00.000Z", "2027-11-07T09:30:00.000Z"]).toContain(first);
    expect(first).toBe("2027-11-07T08:30:00.000Z");
    expect(zonedTimeToUtc("2027-11-07", "01:30", "America/Los_Angeles")).toBe(first);
    // Outside the repeated hour it is exact: 00:59 is still PDT, 02:00 is PST.
    expect(zonedTimeToUtc("2027-11-07", "00:59", "America/Los_Angeles")).toBe("2027-11-07T07:59:00.000Z");
    expect(zonedTimeToUtc("2027-11-07", "02:00", "America/Los_Angeles")).toBe("2027-11-07T10:00:00.000Z");
  });

  it("the leap day exists in a leap year and not in the year after", () => {
    expect(zonedTimeToUtc("2028-02-29", "12:00", "UTC")).toBe("2028-02-29T12:00:00.000Z");
    expect(zonedTimeToUtc("2028-02-29", "10:00", "Australia/Sydney")).toBe("2028-02-28T23:00:00.000Z"); // AEDT +11
    expect(deadlineParts("2028-02-28T23:00:00.000Z", "Australia/Sydney")).toEqual({ date: "2028-02-29", time: "10:00" });
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2028-02-29", 1)).toBe("2028-03-01");
    expect(addDays("2027-02-28", 1)).toBe("2027-03-01");
    expect(addDays("2028-03-01", -1)).toBe("2028-02-29");
  });
});

describe("the trip's day when the zone is west of UTC and the clocks change", () => {
  inWestZone();

  it("a day is 23 hours long when the clocks go forward and 25 when they go back", () => {
    expect(tripDayEnd("2027-03-14") - tripDayStart("2027-03-14")).toBe(23 * 3_600_000);
    expect(tripDayEnd("2027-11-07") - tripDayStart("2027-11-07")).toBe(25 * 3_600_000);
    expect(tripDayEnd("2027-06-01") - tripDayStart("2027-06-01")).toBe(24 * 3_600_000);
    expect(new Date(tripDayStart("2027-03-14")).toISOString()).toBe("2027-03-14T08:00:00.000Z");
    expect(new Date(tripDayEnd("2027-11-07")).toISOString()).toBe("2027-11-08T08:00:00.000Z");
  });

  it("the trip's date is behind UTC's in the evening", () => {
    expect(tripToday(Date.parse("2027-02-10T03:00:00Z"))).toBe("2027-02-09");
    expect(tripToday(Date.parse("2027-02-10T08:00:00Z"))).toBe("2027-02-10");
  });

  it("a date-only deadline stays open to the end of a 25-hour trip day", () => {
    const d = { cancel_by: "2027-11-07" };
    expect(cancelDeadline(d, Date.parse("2027-11-08T07:59:00Z"))).toMatchObject({ open: true });
    expect(cancelDeadline(d, Date.parse("2027-11-08T08:00:00Z"))).toMatchObject({ open: false });
  });
});
