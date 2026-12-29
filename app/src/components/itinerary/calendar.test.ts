import { describe, expect, it } from "vitest";
import type { Availability } from "@/shared/availability";
import { journeyTimes, type ZoneAt } from "@/shared/journey-times";
import { calendarDay, calendarPage, columnsFor, flightPlan, hourMarks, hourRange, packLanes, pageCount, pageDays, pageOf, place, startPage, withFlightDates } from "./calendar";

const D = "2027-02-11";
const block = (over: Partial<Availability>): Availability => ({ id: "av-1", user_id: "u-blair", user: "Blair", date: D, start: "09:00", end: "12:00", reason: "Work", created_at: "", updated_at: "", ...over });

describe("a calendar day", () => {
  it("puts stops with no clock time in the any-time row, a word time keeping its word", () => {
    const day = calendarDay(D, [{ title: "Pack the day bag" }, { time: "morning", title: "Belém riverside walk" }, { time: "09:30", end: "11:00", title: "Market" }], []);
    expect(day.anyTime).toMatchObject([{ title: "Pack the day bag" }, { title: "Belém riverside walk", word: "morning" }]);
    expect(day.anyTime[0].word).toBeUndefined();
    expect(day.stops).toHaveLength(1);
    expect(day.stops[0]).toMatchObject({ time: "09:30", end: "11:00", from: 570, to: 660 });
  });

  it("gives a stop with no end an hour, and a very short one half an hour, to be drawn", () => {
    const day = calendarDay(D, [{ time: "13:00", title: "Lunch" }, { time: "15:00", end: "15:10", title: "Quick stop" }], []);
    expect(day.stops.map((s) => [s.from, s.to])).toEqual([
      [780, 840],
      [900, 930],
    ]);
    expect(day.stops[1].end).toBe("15:10");
  });

  it("keeps the order of the plan's own ids and the ref a stop is about", () => {
    const day = calendarDay(D, [{ time: "09:00", title: "A", ref: "rest-1" }], []);
    expect(day.stops[0]).toMatchObject({ id: `${D}~0`, ref: "rest-1" });
  });

  it("sits overlapping stops side by side and leaves the rest full width", () => {
    const day = calendarDay(
      D,
      [
        { time: "09:00", end: "11:00", title: "Market" },
        { time: "10:00", end: "10:30", title: "Coffee" },
        { time: "11:00", title: "Lunch" },
      ],
      [],
    );
    const by = Object.fromEntries(day.stops.map((s) => [s.title, [s.lane, s.lanes]]));
    expect(by).toEqual({ Market: [0, 2], Coffee: [1, 2], Lunch: [0, 1] });
  });

  it("a block on another day does not show, and a day with nothing is empty", () => {
    expect(calendarDay(D, [], [block({ date: "2027-02-12" })]).away).toEqual([]);
    expect(calendarDay(D, [], [])).toMatchObject({ anyTime: [], stops: [], away: [], awayLanes: 0 });
  });

  it("puts each person's hours in a lane of their own when they overlap", () => {
    const day = calendarDay(D, [], [block({ id: "a", start: "09:00", end: "12:00" }), block({ id: "b", user_id: "u-casey", user: "Casey", start: "10:00", end: "11:00" }), block({ id: "c", user_id: "u-dana", user: "Dana", start: "15:00", end: "16:00" })]);
    expect(day.awayLanes).toBe(2);
    expect(day.away.map((a) => [a.user, a.lane, a.lanes])).toEqual([
      ["Blair", 0, 2],
      ["Casey", 1, 2],
      ["Dana", 0, 1],
    ]);
  });

  it("names the people who can't be at a stop: overlapping hours only, an hour when the plan gives no end, each person once", () => {
    const blocks = [
      block({ id: "a", start: "12:30", end: "13:30" }), // overlaps lunch (13:00 to 14:00)
      block({ id: "b", user_id: "u-casey", user: "Casey", start: "13:45", end: "15:00" }), // overlaps its last quarter hour
      block({ id: "c", user_id: "u-casey", user: "Casey", start: "13:10", end: "13:20" }), // Casey again: still one name
      block({ id: "d", user_id: "u-dana", user: "Dana", start: "14:00", end: "16:00" }), // starts as lunch ends: no clash
      block({ id: "e", user_id: "u-eli", user: "Eli", start: "11:00", end: "13:00" }), // ends as lunch starts: no clash
    ];
    const day = calendarDay(D, [{ time: "13:00", title: "Lunch" }, { title: "Pack" }], blocks);
    expect(day.stops[0].away.map((a) => a.user)).toEqual(["Blair", "Casey"]);
  });
});

describe("packLanes", () => {
  it("shares one lane count across a chain of overlaps, and reuses a lane that has freed up", () => {
    const r = packLanes([
      { id: "a", from: 0, to: 60 },
      { id: "b", from: 30, to: 90 },
      { id: "c", from: 60, to: 120 },
    ]);
    expect(r.map((x) => [x.id, x.lane, x.lanes])).toEqual([
      ["a", 0, 2],
      ["b", 1, 2],
      ["c", 0, 2],
    ]);
  });
});

describe("the hour range", () => {
  it("is 08:00 to 20:00 at least, and grows to hold the earliest and latest block", () => {
    expect(hourRange([calendarDay(D, [{ time: "10:00", title: "A" }], [])])).toEqual({ fromHour: 8, toHour: 20 });
    expect(hourRange([calendarDay(D, [{ time: "06:15", title: "Early flight" }, { time: "21:30", end: "22:20", title: "Late" }], [])])).toEqual({ fromHour: 6, toHour: 23 });
    expect(hourRange([calendarDay(D, [], [block({ start: "07:00", end: "21:00" })])])).toEqual({ fromHour: 7, toHour: 21 });
  });

  it("never runs past the day", () => {
    expect(hourRange([calendarDay(D, [{ time: "23:30", end: "23:59", title: "Night" }], [])]).toHour).toBe(24);
    expect(hourRange([calendarDay(D, [{ time: "23:50", title: "Last" }], [])]).toHour).toBe(24);
  });

  it("is set by the days shown, and the page says where its first block starts", () => {
    const stops: Record<string, { time: string; title: string }[]> = { "2027-02-09": [{ time: "05:30", title: "Dawn" }], "2027-02-10": [{ time: "14:00", title: "Tour" }] };
    const one = calendarPage(["2027-02-10"], (d) => stops[d], []);
    expect(one.range).toEqual({ fromHour: 8, toHour: 20 });
    expect(one.firstAt).toBe(840);
    const two = calendarPage(["2027-02-09", "2027-02-10"], (d) => stops[d], []);
    expect(two.range.fromHour).toBe(5);
    expect(two.firstAt).toBe(330);
    expect(calendarPage(["2027-02-11"], () => undefined, []).firstAt).toBeUndefined();
  });
});

describe("where a block sits", () => {
  it("is a share of the axis, by start and length", () => {
    const range = { fromHour: 8, toHour: 20 };
    expect(place({ from: 9 * 60, to: 10 * 60 }, range)).toEqual({ top: (1 / 12) * 100, height: (1 / 12) * 100 });
    expect(hourMarks(range)).toHaveLength(12);
    expect(hourMarks(range)[0]).toEqual({ hour: 8, label: "08:00", top: 0 });
  });
});

describe("paging through the trip", () => {
  const dates = ["d1", "d2", "d3", "d4", "d5", "d6", "d7", "d8", "d9"];
  it("shows as many days as fit, from one to seven", () => {
    expect(columnsFor(1100, 48, 144)).toBe(7);
    expect(columnsFor(358, 48, 144)).toBe(2);
    expect(columnsFor(260, 48, 144)).toBe(1);
    expect(columnsFor(2000, 48, 144)).toBe(7);
  });
  it("splits the trip into pages and finds the one a day is on", () => {
    expect(pageCount(9, 7)).toBe(2);
    expect(pageCount(6, 7)).toBe(1);
    expect(pageCount(0, 7)).toBe(1);
    expect(pageDays(dates, 1, 7)).toEqual(["d8", "d9"]);
    expect(pageOf(7, 7)).toBe(1);
    expect(pageOf(1, 2)).toBe(0);
  });
  it("opens on the page with today when the trip is under way, else the first", () => {
    expect(startPage(dates, "d8", 7)).toBe(1);
    expect(startPage(dates, "d3", 2)).toBe(1);
    expect(startPage(dates, "before", 7)).toBe(0);
  });
});

// ---- flights from their moments (issue 98)
const ZONES: Record<string, string> = { ORD: "America/Chicago", LAX: "America/Los_Angeles", SYD: "Australia/Sydney", TBU: "Pacific/Tongatapu", HNL: "Pacific/Honolulu" };
const byCode: ZoneAt = ({ code }) => (code ? ZONES[code] : undefined);
const journey = (id: string, segments: string, date = "2027-01-08") => ({ id, times: journeyTimes({ date, from_city: "faraway", to_city: "lisbon", segments }, byCode) });
const planOf = (zone: string, ...journeys: ReturnType<typeof journey>[]) => flightPlan({ zone, journeys });
const pieces = (plan: ReturnType<typeof flightPlan>) =>
  [...plan.flights.entries()].flatMap(([date, list]) => list.map((f) => ({ date, from: f.from, to: f.to, start: `${f.startDate} ${f.startTime}`, end: `${f.endDate} ${f.endTime}`, minutes: f.minutes })));
const WORKED = "TT101 ORD 07:15 → LAX 10:45";

describe("flights drawn from their moments", () => {
  it("draws the worked example the same 5h30 on any zone, moving both ends together", () => {
    // Chicago 07:15 (UTC-6) to Los Angeles 10:45 (UTC-8), on 8 January.
    expect(pieces(planOf("Australia/Sydney", journey("leg-1", WORKED)))).toEqual([{ date: "2027-01-09", from: 15, to: 345, start: "2027-01-09 00:15", end: "2027-01-09 05:45", minutes: 330 }]);
    expect(pieces(planOf("America/Los_Angeles", journey("leg-1", WORKED)))).toEqual([{ date: "2027-01-08", from: 315, to: 645, start: "2027-01-08 05:15", end: "2027-01-08 10:45", minutes: 330 }]);
    expect(pieces(planOf("America/Chicago", journey("leg-1", WORKED)))).toEqual([{ date: "2027-01-08", from: 435, to: 765, start: "2027-01-08 07:15", end: "2027-01-08 12:45", minutes: 330 }]);
    // Back on the first zone, the first view again.
    expect(pieces(planOf("Australia/Sydney", journey("leg-1", WORKED)))[0].date).toBe("2027-01-09");
  });

  it("grows the hour range to hold a flight at 00:15, and opens the grid on it", () => {
    const page = calendarPage(["2027-01-09"], () => [], [], planOf("Australia/Sydney", journey("leg-1", WORKED)));
    expect(page.range.fromHour).toBe(0);
    expect(page.firstAt).toBe(15);
    expect(page.days[0].flights).toHaveLength(1);
    expect(page.days[0].flights[0]).toMatchObject({ legId: "leg-1", number: "TT101", fromCode: "ORD", toCode: "LAX", zone: "Australia/Sydney" });
  });

  it("splits an overnight flight over two dates, each piece knowing the whole flight", () => {
    const got = planOf("America/Los_Angeles", journey("leg-2", "TT5 LAX 22:00 → SYD 08:30"));
    const list = [...got.flights.entries()].flatMap(([date, l]) => l.map((f) => ({ date, from: f.from, to: f.to, before: f.continuesFromBefore, after: f.continuesAfter, minutes: f.minutes })));
    expect(list).toEqual([
      { date: "2027-01-08", from: 1320, to: 1440, before: false, after: true, minutes: 930 },
      { date: "2027-01-09", from: 0, to: 810, before: true, after: false, minutes: 930 },
    ]);
    expect(got.dates).toEqual(["2027-01-08", "2027-01-09"]);
  });

  it("draws an eastward flight over the date line on the day it really is, and adds a column outside the trip", () => {
    const tonga = journey("leg-3", "TT2 TBU 00:30 → HNL 10:45");
    expect(pieces(planOf("Pacific/Tongatapu", tonga))).toEqual([{ date: "2027-01-08", from: 30, to: 585, start: "2027-01-08 00:30", end: "2027-01-08 09:45", minutes: 555 }]);
    const honolulu = planOf("Pacific/Honolulu", tonga);
    expect(pieces(honolulu)).toEqual([{ date: "2027-01-07", from: 90, to: 645, start: "2027-01-07 01:30", end: "2027-01-07 10:45", minutes: 555 }]);
    expect(withFlightDates(["2027-01-08", "2027-01-09"], honolulu)).toEqual(["2027-01-07", "2027-01-08", "2027-01-09"]);
    expect(withFlightDates(["2027-01-08"], planOf("Pacific/Tongatapu", tonga))).toEqual(["2027-01-08"]);
  });

  it("draws each flight of a connection, with the wait between them", () => {
    const plan = planOf("America/Los_Angeles", journey("leg-4", "TT1 ORD 07:15 → LAX 10:45; TT2 LAX 14:00 → SYD 22:00"));
    const day = calendarDay("2027-01-08", [], [], plan);
    expect(day.flights.map((f) => [f.index, f.from, f.to])).toEqual([
      [0, 315, 645],
      [1, 840, 1440],
    ]);
    expect(day.waits).toEqual([{ id: "leg-4~wait0~2027-01-08", legId: "leg-4", minutes: 195, from: 645, to: 840, first: true }]);
    // The wait is part of the page's hours.
    expect(calendarPage(["2027-01-08"], () => [], [], plan).range.toHour).toBe(24);
  });

  it("keeps a flight's true length across a daylight-saving change", () => {
    // Sydney is on summer time in March (UTC+11): 22:00 in Chicago on 13 March is 15:00 on the 14th there.
    const got = pieces(planOf("Australia/Sydney", journey("leg-5", "TT11 ORD 22:00 → LAX 03:30", "2027-03-13")));
    expect(got).toEqual([{ date: "2027-03-14", from: 900, to: 1290, start: "2027-03-14 15:00", end: "2027-03-14 21:30", minutes: 390 }]);
    // Los Angeles clocks jump at 02:00 that night: the landing reads 03:30 although only 390 minutes passed.
    expect(pieces(planOf("America/Los_Angeles", journey("leg-5", "TT11 ORD 22:00 → LAX 03:30", "2027-03-13")))[1]).toMatchObject({ date: "2027-03-14", end: "2027-03-14 03:30", minutes: 390 });
  });

  it("draws a flight through the hour that comes twice as long as it really is", () => {
    // Los Angeles clocks go back at 02:00 on 7 November 2027: 01:50 (summer time) to 01:30 (standard time) is 40 minutes later, not 20 earlier.
    const got = pieces(planOf("America/Los_Angeles", journey("leg-6", "TT12 HNL 22:50 → HNL 23:30", "2027-11-06")));
    expect(got).toEqual([{ date: "2027-11-07", from: 110, to: 150, start: "2027-11-07 01:50", end: "2027-11-07 01:30", minutes: 40 }]);
  });

  it("gives one set of blocks for several stops that refer to one journey, and leaves out their boxes", () => {
    const plan = planOf("America/Chicago", journey("leg-1", WORKED));
    const day = calendarDay(
      "2027-01-08",
      [
        { time: "07:15", title: "Fly to Test Airport", ref: "leg-1" },
        { time: "09:00", title: "In flight", ref: "leg-1" },
        { title: "Land at Test Airport", ref: "leg-1" },
        { time: "12:00", title: "Lunch" },
      ],
      [],
      plan,
    );
    expect(day.flights).toHaveLength(1);
    expect(day.stops.map((s) => s.title)).toEqual(["Lunch"]);
    expect(day.anyTime).toEqual([]);
  });

  it("keeps the stop boxes of a journey it cannot time, and says its length is not known", () => {
    const stops = [
      { time: "22:00", title: "Fly", ref: "leg-6" },
      { title: "Land", ref: "leg-6" },
    ];
    // A zone is missing: not `timed`.
    const unknown = planOf("America/Chicago", journey("leg-6", "TT12 ORD 22:00 → XXX 06:10"));
    const day = calendarDay("2027-01-08", stops, [], unknown);
    expect(day.flights).toEqual([]);
    expect(day.stops).toMatchObject([{ time: "22:00", title: "Fly", lengthUnknown: true }]);
    expect(day.anyTime).toMatchObject([{ title: "Land", lengthUnknown: true }]);
    // A leg the plan gives no time for is not timed either.
    const none = calendarDay("2027-01-08", stops, [], flightPlan({ zone: "America/Chicago", journeys: [{ id: "leg-6" }] }));
    expect(none.stops[0].lengthUnknown).toBe(true);
    // A stop that refers to something else is untouched.
    expect(calendarDay("2027-01-08", [{ time: "10:00", title: "Museum", ref: "exp-1" }], [], unknown).stops[0].lengthUnknown).toBeUndefined();
  });

  it("leaves every other stop and every unavailable hour where the plan has it, on any selected zone", () => {
    const stops = [{ time: "09:30", end: "11:00", title: "Old market", ref: "exp-1" }, { time: "13:00", title: "Lunch" }, { title: "Pack the bag" }];
    const away = [block({ date: "2027-01-08", start: "12:30", end: "17:00" })];
    const asPlanned = calendarDay("2027-01-08", stops, away);
    for (const zone of ["Australia/Sydney", "America/Los_Angeles", "Pacific/Tongatapu"]) {
      const day = calendarDay("2027-01-08", stops, away, planOf(zone, journey("leg-1", WORKED)));
      const where = (d: typeof asPlanned) => d.stops.map((s) => ({ id: s.id, time: s.time, end: s.end, from: s.from, to: s.to, away: s.away }));
      expect(where(day)).toEqual(where(asPlanned));
      expect(day.away).toEqual(asPlanned.away);
      expect(day.anyTime).toEqual(asPlanned.anyTime);
    }
  });

  it("a follower's view, with no unavailable hours, still draws the flights it is served", () => {
    const page = calendarPage(["2027-01-08"], () => [{ time: "07:15", title: "Fly", ref: "leg-1" }], [], planOf("America/Chicago", journey("leg-1", WORKED)));
    expect(page.days[0].away).toEqual([]);
    expect(page.days[0].awayLanes).toBe(0);
    expect(page.days[0].stops).toEqual([]);
    expect(page.days[0].flights).toHaveLength(1);
  });

  it("puts a flight beside an overlapping plan box rather than over it", () => {
    const day = calendarDay("2027-01-08", [{ time: "09:00", end: "10:00", title: "Cafe" }], [], planOf("America/Chicago", journey("leg-1", WORKED)));
    expect(day.stops[0].lanes).toBe(2);
    expect(day.flights[0].lanes).toBe(2);
    expect(day.flights[0].lane).not.toBe(day.stops[0].lane);
  });
});
