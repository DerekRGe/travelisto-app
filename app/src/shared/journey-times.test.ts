import { describe, expect, it } from "vitest";
import { durationText, journeyTimes, layoverMinutes, placeCode, wallTime, type JourneyLeg, type ZoneAt } from "./journey-times";

// Real airports' zones, so the arithmetic is the world's; the journeys are made up.
const ZONES: Record<string, string> = {
  ORD: "America/Chicago",
  SYD: "Australia/Sydney",
  LAX: "America/Los_Angeles",
  TBU: "Pacific/Tongatapu",
  HNL: "Pacific/Honolulu",
  HND: "Asia/Tokyo",
  YYZ: "America/Toronto",
  LIS: "Europe/Lisbon",
  MAD: "Europe/Madrid",
};
const byCode: ZoneAt = ({ code }) => (code ? ZONES[code] : undefined);
const none: ZoneAt = () => undefined;
const leg = (over: Partial<JourneyLeg>): JourneyLeg => ({ date: "2027-01-15", from_city: "faraway", to_city: "harbourtown", ...over });
const ends = (t: ReturnType<typeof journeyTimes>) => t!.flights.map((f) => [f.from.date, f.from.time, f.to.date, f.to.time, f.minutes]);

describe("journeyTimes", () => {
  it("times one flight across zones and shows it on another zone's clock", () => {
    const t = journeyTimes(leg({ segments: "TT101 ORD 07:15 → LAX 10:45" }), byCode)!;
    expect(t.timed).toBe(true);
    expect(t.flights[0]).toMatchObject({ number: "TT101", minutes: 330, from: { code: "ORD", date: "2027-01-15", days: 0, zone: "America/Chicago" }, to: { code: "LAX", date: "2027-01-15", days: 0, zone: "America/Los_Angeles" } });
    // The same two moments for someone in Sydney: after midnight the next day, still 5h30 apart.
    expect(wallTime(t.flights[0].from.at!, "Australia/Sydney")).toEqual({ date: "2027-01-16", time: "00:15" });
    expect(wallTime(t.flights[0].to.at!, "Australia/Sydney")).toEqual({ date: "2027-01-16", time: "05:45" });
    expect(durationText(t.flights[0].minutes!)).toBe("5h30");
  });

  it("reads a leg with no segments from its own times and the code in its place names", () => {
    const t = journeyTimes(leg({ depart_time: "07:15", arrive_time: "10:45", from_place: "Faraway Airport (ORD)", to_place: "Test Airport (LAX)", number: "TT101" }), byCode)!;
    expect(t.timed).toBe(true);
    expect(ends(t)).toEqual([["2027-01-15", "07:15", "2027-01-15", "10:45", 330]]);
    expect(placeCode("Test Airport (TST)")).toBe("TST");
    expect(placeCode("Casa Rio Alfama")).toBeUndefined();
  });

  it("finds the landing day from the zones, not from the order of the clocks", () => {
    // East over the date line: lands "before" it took off, the same day. The clocks alone say the next day.
    expect(ends(journeyTimes(leg({ segments: "TT1 SYD 10:00 → LAX 06:30" }), byCode))).toEqual([["2027-01-15", "10:00", "2027-01-15", "06:30", 930]]);
    // Just after midnight, east over the date line: lands the day before.
    expect(ends(journeyTimes(leg({ segments: "TT2 TBU 00:30 → HNL 10:45" }), byCode))).toEqual([["2027-01-15", "00:30", "2027-01-14", "10:45", 555]]);
    expect(journeyTimes(leg({ segments: "TT2 TBU 00:30 → HNL 10:45" }), byCode)!.flights[0].to.days).toBe(-1);
    // West across one zone: a later clock would look like a short hop, an earlier one like an overnight. Neither is guessed.
    expect(ends(journeyTimes(leg({ segments: "TT3 MAD 23:30 → LIS 23:35" }), byCode))).toEqual([["2027-01-15", "23:30", "2027-01-15", "23:35", 65]]);
    expect(ends(journeyTimes(leg({ segments: "TT4 MAD 10:00 → LIS 09:55" }), byCode))).toEqual([["2027-01-15", "10:00", "2027-01-15", "09:55", 55]]);
    // Overnight with a later clock on arrival: the next day, though nothing says "+1".
    expect(ends(journeyTimes(leg({ segments: "TT5 LAX 22:00 → SYD 08:30" }), byCode))).toEqual([["2027-01-15", "22:00", "2027-01-17", "08:30", 930]]);
  });

  it("keeps what the booking says: a written day offset, and the row's arrive_date", () => {
    const written = journeyTimes(leg({ segments: "TT6 HND 16:00 → YYZ 12:15 +0; TT7 YYZ 17:50 → LIS 00:10 +1" }), none)!;
    expect(written.flights.map((f) => [f.to.days, f.to.guessed])).toEqual([
      [0, undefined],
      [1, undefined],
    ]);
    const dated = journeyTimes(leg({ depart_time: "22:00", arrive_time: "06:10", arrive_date: "2027-01-16" }), none)!;
    expect(dated.flights[0].to).toMatchObject({ date: "2027-01-16", days: 1 });
    expect(dated.flights[0].to.guessed).toBeUndefined();
    expect(journeyTimes(leg({ segments: "TT2 TBU 00:30 → HNL 10:45 -1" }), none)!.flights[0].to).toMatchObject({ date: "2027-01-14", days: -1 });
  });

  it("times a connection, with the wait between flights, overnight included", () => {
    const t = journeyTimes(leg({ segments: "TT8 LIS 07:15 → YYZ 12:15; TT9 YYZ 00:45 → HND 04:45" }), byCode)!;
    expect(t.timed).toBe(true);
    expect(t.flights.map((f) => [f.from.date, f.to.date])).toEqual([
      ["2027-01-15", "2027-01-15"],
      ["2027-01-16", "2027-01-17"],
    ]);
    expect(layoverMinutes(t.flights[0], t.flights[1])).toBe(12 * 60 + 30);
  });

  it("counts the real hours over a daylight-saving change", () => {
    // Clocks in Los Angeles jump from 02:00 to 03:00 on 2027-03-14: an 01:00 to 05:00 hop there is three hours, not four.
    const t = journeyTimes(leg({ date: "2027-03-14", segments: "TT10 LAX 01:00 → LAX 05:00" }), byCode)!;
    expect(t.flights[0].minutes).toBe(180);
    // And a flight that leaves before the change and lands after it in another zone keeps its true length.
    const across = journeyTimes(leg({ date: "2027-03-13", segments: "TT11 ORD 22:00 → LAX 03:30" }), byCode)!;
    expect(across.flights[0]).toMatchObject({ minutes: 390, to: { date: "2027-03-14" } });
  });

  it("keeps the local times and gives no duration when a zone is missing", () => {
    const t = journeyTimes(leg({ segments: "TT12 ORD 22:00 → XXX 06:10" }), byCode)!;
    expect(t.timed).toBe(false);
    expect(t.flights[0].minutes).toBeUndefined();
    expect(t.flights[0].from).toMatchObject({ time: "22:00", date: "2027-01-15", zone: "America/Chicago" });
    // The landing day falls back on the clocks, and says it is a guess.
    expect(t.flights[0].to).toMatchObject({ time: "06:10", date: "2027-01-16", days: 1, guessed: true });
    expect(t.flights[0].to.at).toBeUndefined();
  });

  it("gives no duration when the written days do not run forward", () => {
    // A landing written for the same day that would be before the take-off.
    const t = journeyTimes(leg({ segments: "TT13 LAX 22:00 → SYD 08:30 +0" }), byCode)!;
    expect(t.timed).toBe(false);
    expect(t.flights[0].minutes).toBeUndefined();
    expect(t.flights[0].to).toMatchObject({ date: "2027-01-15", time: "08:30" });
  });

  it("is undefined for a leg with no times, and reads one with only a departure", () => {
    expect(journeyTimes(leg({}), byCode)).toBeUndefined();
    const t = journeyTimes(leg({ depart_time: "09:00" }), byCode)!;
    expect(t.timed).toBe(false);
    expect(t.flights[0].from.time).toBe("09:00");
    expect(t.flights[0].to.time).toBeUndefined();
  });

  it("uses the leg's city for its first and last end", () => {
    const byCity: ZoneAt = ({ city }) => (city === "faraway" ? "America/Chicago" : city === "harbourtown" ? "America/Los_Angeles" : undefined);
    const t = journeyTimes(leg({ depart_time: "07:15", arrive_time: "10:45" }), byCity)!;
    expect(t.flights[0].minutes).toBe(330);
  });
});
