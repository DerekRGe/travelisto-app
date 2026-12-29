/**
 * A journey from far away whose stops are written in each airport's own clock: the trip's clock has passed those numbers
 * long before the traveler leaves home. Home, the Day page and the family view must place the stops by their moments.
 */
import { beforeEach, describe, expect, it } from "vitest";
import type { AirportLookup } from "@/lib/airports";
import { zonedTimeToUtc } from "@/shared/deadline";
import { journeyTimes } from "@/shared/journey-times";
import type { ContentBundle, TransportLeg } from "@/shared/schema";
import { tripSettings } from "@/shared/trip-settings";
import { fixtureSettings, inFarEastZone, installFixtureSettings } from "../test/trip-settings";
import { nightSplit, planEvents, whereNow } from "./family-time";
import { setRoster } from "./roster";
import { zoneAtFor } from "./journey-zones";
import { nowNext, tripMinutes } from "./now-next";
import { carriedStops, stopMinutesOn, withCarried } from "./stop-clock";

inFarEastZone({
  cityZones: { testport: "America/Los_Angeles" },
  map: { ...fixtureSettings().map, countryBounds: { south: -47, north: -34, west: 166, east: 179 } },
});

// The connection is placed only by the airport table, as a real one is.
const airports: AirportLookup = (code) => (code === "CCC" ? { lat: 41.9, lng: -87.9, city: "Midtown", zone: "America/Chicago" } : undefined);

const leg = {
  id: "in",
  kind: "flight",
  status: "chosen",
  travelers: "Alex",
  date: "2027-02-09",
  from_city: "testport",
  to_city: "lisbon",
  depart_time: "07:15",
  arrive_time: "08:45",
  arrive_date: "2027-02-11",
  segments: "XX1 TPT 07:15 → CCC 12:15; XX2 CCC 23:45 → HBT 08:45 +2",
} as unknown as TransportLeg;

const data = {
  trip: { travelers: ["Alex", "Blair"] },
  transport: [leg],
  days: [
    { date: "2027-02-09", city: "transit", stops: [{ time: "07:15", title: "Testport Airport: XX1", ref: "in" }, { time: "12:15", title: "Midtown Airport: land and wait", ref: "in" }] },
    { date: "2027-02-11", city: "lisbon", stops: [{ time: "08:45", title: "Lisbon Airport: land", ref: "in" }] },
  ],
} as unknown as ContentBundle;

const at = (iso: string) => Date.parse(iso);
// 07:15 in Testport (UTC-8) is 15:15 UTC; 12:15 in Midtown (UTC-6) is 18:15 UTC.
const LEAVES = at("2027-02-09T15:15:00Z");
const CONNECTS = at("2027-02-09T18:15:00Z");
// Evening of the 16th on the trip's clock, but still the night before in Testport: Alex hasn't left home.
const EVENING = at("2027-02-09T05:00:00Z");

describe("a connection's stop", () => {
  it("is read in the connecting airport's zone, not the trip's", () => {
    const e = planEvents(data, airports).find((x) => x.title.startsWith("Midtown"))!;
    expect(e).toMatchObject({ at: CONNECTS, zone: "America/Chicago", place: "Midtown" });
  });

  it("does not put the traveler at the connection before they have left home", () => {
    const alex = whereNow(data, EVENING, airports).find((p) => p.who.includes("Alex"))!;
    expect(alex.status).toBe("before");
    expect(alex.next).toMatchObject({ at: LEAVES });
  });

  it("has them flying between the take-off and the last landing", () => {
    expect(whereNow(data, CONNECTS + 3_600_000, airports).find((p) => p.who.includes("Alex"))!.status).toBe("moving");
  });
});

describe("stopMinutesOn and nowNext", () => {
  const legs = new Map([[leg.id, leg]]);
  const timesOf = (l: TransportLeg) => journeyTimes(l, zoneAtFor(l.kind, (c) => c === "lisbon", airports));
  // Made inside each test: the trip's zone is installed before each one (inFarEastZone).
  const clock = () => ({ minutesOf: stopMinutesOn("2027-02-09", legs, timesOf), midnight: Date.parse(zonedTimeToUtc("2027-02-09", "00:00", tripSettings().timeZone)) });
  const stops = data.days[0].stops.map((stop, i) => ({ stop, key: `k${i}`, file: i, reordered: false, travelKept: true }));

  it("says a journey stop as minutes after the trip's midnight, past the day's end when it happens the next trip day", () => {
    const { minutesOf, midnight } = clock();
    expect(minutesOf(stops[0].stop)).toBe((LEAVES - midnight) / 60_000);
    expect(minutesOf(stops[0].stop)!).toBeGreaterThan(24 * 60);
    // A stop with no journey keeps its written clock.
    expect(minutesOf({ time: "09:30" })).toBe(570);
  });

  it("makes the take-off next, not passed, when the trip's clock is past its number", () => {
    const { minutesOf } = clock();
    const minutes = tripMinutes(EVENING);
    // The bug: by the written numbers both stops have started on the trip's clock.
    expect(minutes).toBeGreaterThan(12 * 60 + 15);
    const nn = nowNext(stops, { minutes, minutesOf });
    expect(nn.now).toBeUndefined();
    expect(nn.next?.key).toBe("k0");
    expect(nn.rows.map((r) => r.state)).toEqual(["next", "later"]);
  });
});

describe("stopMinutesOn at the edges", () => {
  const legs = new Map([[leg.id, leg]]);
  const timesOf = (l: TransportLeg) => journeyTimes(l, zoneAtFor(l.kind, (c) => c === "lisbon", airports));

  it("keeps the written clocks on an address that is not a date (a document's)", () => {
    const minutesOf = stopMinutesOn("overview", legs, timesOf);
    expect(minutesOf(data.days[0].stops[1])).toBe(12 * 60 + 15);
  });

  describe("on the night the trip's clocks go forward", () => {
    beforeEach(() => {
      installFixtureSettings({ timeZone: "Europe/London", cityZones: { testport: "America/Los_Angeles" } });
    });
    it("says the trip's wall clock, as tripMinutes reads now, not the minutes elapsed since midnight", () => {
      // London goes from 01:00 to 02:00 on 2027-03-28. A take-off at 09:00 London time: 08:00 UTC.
      const london = { ...leg, date: "2027-03-28", from_city: "lisbon", to_city: "testport", segments: undefined, depart_time: "09:00", arrive_time: "12:00", arrive_date: "2027-03-28" } as unknown as TransportLeg;
      const minutesOf = stopMinutesOn("2027-03-28", new Map([[london.id, london]]), timesOf);
      expect(minutesOf({ time: "09:00", ref: "in" })).toBe(9 * 60);
      expect(tripMinutes(Date.parse("2027-03-28T08:00:00Z"))).toBe(9 * 60);
    });
  });
});

describe("a night only some spend flying", () => {
  beforeEach(() => setRoster([{ id: null, name: "Alex" }, { id: null, name: "Blair" }]));
  it("names who is on the plane and who is not, the night the journey leaves and the nights it is under way", () => {
    expect(nightSplit(data, "2027-02-09", airports)).toEqual({ flying: ["Alex"], staying: ["Blair"] });
    expect(nightSplit(data, "2027-02-10", airports)).toEqual({ flying: ["Alex"], staying: ["Blair"] });
  });
  it("says nothing the night it lands, or when everyone flies", () => {
    expect(nightSplit(data, "2027-02-11", airports)).toBeUndefined();
    const all = { ...data, transport: [{ ...leg, travelers: "all" }] } as unknown as ContentBundle;
    expect(nightSplit(all, "2027-02-09", airports)).toBeUndefined();
  });
});

describe("carriedStops: yesterday's journey stops that happen today", () => {
  const legs = new Map([[leg.id, leg]]);
  const timesOf = (l: TransportLeg) => journeyTimes(l, zoneAtFor(l.kind, (c) => c === "lisbon", airports));
  const plan = (stops: { time?: string; title: string; ref?: string }[]) => stops.map((stop, i) => ({ stop, key: `y${i}`, file: i, reordered: false, travelKept: true }));

  it("brings the take-off and the connection, each with yesterday's date and place, at today's minutes", () => {
    // The 16th's take-off (15:15 UTC) and connection (18:15 UTC) both fall on the 17th on the trip's clock (UTC+13).
    const today = "2027-02-10";
    const midnight = Date.parse(zonedTimeToUtc(today, "00:00", tripSettings().timeZone));
    const { stops, minutes } = carriedStops("2027-02-09", plan(data.days[0].stops), stopMinutesOn("2027-02-09", legs, timesOf));
    expect(stops.map((p) => [p.key, p.from])).toEqual([
      ["y0", { date: "2027-02-09", index: 0 }],
      ["y1", { date: "2027-02-09", index: 1 }],
    ]);
    expect(minutes.get(stops[0].stop)).toBe((LEAVES - midnight) / 60_000);
    expect(minutes.get(stops[1].stop)).toBe((CONNECTS - midnight) / 60_000);
  });

  it("leaves a stop on the trip's own clock, a dropped stop, and one whose moment was yesterday", () => {
    const local = plan([{ time: "23:30", title: "Late dinner" }]);
    expect(carriedStops("2027-02-09", local, stopMinutesOn("2027-02-09", legs, timesOf)).stops).toEqual([]);
    const dropped = plan(data.days[0].stops).map((p) => ({ ...p, dropped: { by: "x" } }));
    expect(carriedStops("2027-02-09", dropped, stopMinutesOn("2027-02-09", legs, timesOf)).stops).toEqual([]);
    // Moved back a day: the stops' moments are on the 16th itself, not the next day.
    expect(carriedStops("2027-02-08", plan(data.days[0].stops), () => 600).stops).toEqual([]);
  });
});

describe("withCarried: a carried stop takes its place by time", () => {
  it("goes before the first of today's stops that starts after it, so the one that really started last is now", () => {
    const today = [{ k: "a", m: 120 }, { k: "b", m: 600 }];
    const carried = [{ k: "y", m: 255 }];
    const order = withCarried([...today], carried, (p) => p.m).map((p) => p.k);
    expect(order).toEqual(["a", "y", "b"]);
    // Nothing of today after it: it goes last. An untimed stop of today keeps its place.
    expect(withCarried([{ k: "a", m: 120 }], [{ k: "y", m: 900 }], (p) => p.m).map((p) => p.k)).toEqual(["a", "y"]);
    expect(withCarried([{ k: "u", m: undefined as number | undefined }, { k: "b", m: 600 }], [{ k: "y", m: 30 }], (p) => p.m).map((p) => p.k)).toEqual(["u", "y", "b"]);
  });
});

describe("a night only some spend flying, with an overnight train", () => {
  beforeEach(() => setRoster([{ id: null, name: "Alex" }, { id: null, name: "Blair" }]));
  it("counts flights only: Blair's overnight train is not 'on the plane'", () => {
    const train = { id: "night-train", kind: "train", status: "chosen", travelers: "Blair", date: "2027-02-09", from_city: "lisbon", to_city: "lisbon", depart_time: "22:00", arrive_time: "07:00", arrive_date: "2027-02-10" };
    const both = { ...data, transport: [leg, train] } as unknown as ContentBundle;
    // Nor is Blair "staying": they are on the train, so no line puts them at a hotel.
    expect(nightSplit(both, "2027-02-09", airports)).toEqual({ flying: ["Alex"], staying: [] });
  });
});
