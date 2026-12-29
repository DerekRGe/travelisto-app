import { describe, expect, it } from "vitest";
import type { ContentBundle } from "@/shared/schema";
import { roster } from "./roster";
import { dayTravel, needsFamilyAirports, planEvents, planLegs, stopsOn, whereNow, zoneOffset } from "./family-time";
import { fixtureSettings, inFarEastZone } from "../test/trip-settings";

inFarEastZone({
  // Sample data for this test: where the flights leave from, and the box that counts as "the country".
  cityZones: { faraway: "Australia/Sydney", testport: "America/Los_Angeles" },
  map: { ...fixtureSettings().map, countryBounds: { south: -47, north: -34, west: 166, east: 179 } },
});

const data = {
  trip: { travelers: ["Alex", "Blair", "Casey"] },
  transport: [
    { id: "mel", kind: "flight", travelers: "Alex", date: "2027-02-09", from_city: "faraway", to_city: "harbourtown", depart_time: "08:00", arrive_time: "13:00", arrive_date: "2027-02-09" },
    { id: "home", kind: "flight", travelers: "all", date: "2027-02-14", from_city: "harbourtown", to_city: "faraway", depart_time: "13:45", arrive_time: "15:10", arrive_date: "2027-02-14" },
  ],
  days: [
    { date: "2027-02-09", city: "harbourtown", stops: [{ time: "08:00", title: "QF145", ref: "mel", group: "Alex" }, { time: "13:00", title: "Alex lands" }, { time: "14:00", title: "Blair and Casey: Botanic Gardens" }, { time: "20:00", title: "Dinner" }] },
    { date: "2027-02-14", city: "harbourtown", stops: [{ time: "13:45", title: "QF140", ref: "home" }, { time: "15:10", title: "QF140 lands", ref: "home" }] },
  ],
} as unknown as ContentBundle;
const at = (iso: string) => Date.parse(iso);

describe("planEvents", () => {
  it("reads a departure in the departure city's zone", () => {
    // Faraway is on daylight time (UTC+11) in February; 08:00 there is 21:00 UTC the day before.
    expect(planEvents(data)[0].at).toBe(at("2027-02-08T21:00:00Z"));
  });
  it("reads an arrival on its arrival date and zone", () => {
    expect(new Date(planEvents(data).at(-1)!.at).toISOString()).toBe("2027-02-14T04:10:00.000Z");
  });
});

describe("stops with a word for a time", () => {
  it("keep their place in the day and don't crash", () => {
    const evening = { ...data, transport: [], days: [{ date: "2027-02-11", stops: [{ time: "evening", title: "Dinner at the lake" }] }] } as unknown as ContentBundle;
    // "evening" sits at 19:00 Testland time (UTC+13 in February).
    expect(planEvents(evening)[0]).toMatchObject({ word: "evening", at: at("2027-02-11T06:00:00Z") });
  });
});

describe("whereNow", () => {
  it("splits the group while Alex flies", () => {
    const parties = whereNow(data, at("2027-02-08T23:00:00Z"));
    expect(parties.map((p) => [p.who, p.status])).toEqual([
      [["Alex"], "moving"],
      // The trip has begun and nothing brings them to Harbourtown (their one flight is the one home): they are there.
      [["Blair", "Casey"], "here"],
    ]);
    expect(parties[1].place).toBe("harbourtown");
    expect(parties[0].next?.arriveCity).toBe("harbourtown");
  });
  it("Alex's stop isn't Blair and Casey's", () => {
    const p = whereNow(data, at("2027-02-09T01:00:00Z")).find((x) => x.who.includes("Blair"))!;
    expect(p.title).toBe("Blair and Casey: Botanic Gardens");
    expect(p.next?.title).toBe("Dinner");
  });
  it("is at the hotel a while after the day's last stop", () => {
    expect(whereNow(data, at("2027-02-09T12:00:00Z"))[0]).toMatchObject({ status: "hotel", day: "2027-02-09" });
  });
  it("has them in the air on the way home, then home", () => {
    expect(whereNow(data, at("2027-02-14T02:00:00Z"))[0].status).toBe("moving");
    expect(whereNow(data, at("2027-02-15T00:00:00Z"))[0].status).toBe("after");
  });
});

describe("flights timed by the shared journey times (src/shared/journey-times.ts)", () => {
  // Faraway is on Sydney time, Testport on Los Angeles time (cityZones above); Harbourtown is a day city, so in the trip's zone.
  const flight = (x: Record<string, unknown>) => ({ id: "f", kind: "flight", status: "chosen", travelers: "Alex", from_city: "faraway", to_city: "testport", ...x });
  const bundle = (...transport: Record<string, unknown>[]) => ({ ...data, transport, days: [{ date: "2027-02-13", city: "harbourtown", stops: [] }] }) as unknown as ContentBundle;
  const status = (b: ContentBundle, iso: string) => whereNow(b, at(iso)).find((p) => p.who.includes("Alex"))!.status;

  it("is moving over a flight's real hours when it crosses the date line eastward and lands the same day with an earlier clock", () => {
    // Leaves Sydney 10:00 on the 15th (23:00 UTC the 14th), lands in Los Angeles 06:30 the same date (14:30 UTC). No written landing day.
    const b = bundle(flight({ date: "2027-02-08", depart_time: "10:00", arrive_time: "06:30", segments: "TT1 FAR 10:00 → TST 06:30" }));
    expect(status(b, "2027-02-07T22:00:00Z")).not.toBe("moving");
    expect(status(b, "2027-02-08T06:00:00Z")).toBe("moving");
    expect(status(b, "2027-02-08T14:29:00Z")).toBe("moving");
    expect(status(b, "2027-02-08T14:31:00Z")).not.toBe("moving");
  });
  it("times an overnight flight with no arrive_date and no +1", () => {
    // Leaves Testport 22:00 on the 14th (06:00 UTC the 15th); the first 06:00 in Harbourtown (UTC+13) after that is the 16th (17:00 UTC the 15th).
    const b = bundle(flight({ from_city: "testport", to_city: "harbourtown", date: "2027-02-07", depart_time: "22:00", arrive_time: "06:00" }));
    expect(status(b, "2027-02-08T12:00:00Z")).toBe("moving");
    expect(status(b, "2027-02-08T18:00:00Z")).not.toBe("moving");
  });
  it("puts a stop at the landing on the day it lands there", () => {
    const b = {
      ...bundle(flight({ from_city: "testport", to_city: "harbourtown", date: "2027-02-07", depart_time: "22:00", arrive_time: "06:00" })),
      days: [{ date: "2027-02-09", city: "harbourtown", stops: [{ time: "06:00", title: "Lands", ref: "f" }] }],
    } as unknown as ContentBundle;
    expect(planEvents(b)[0].at).toBe(at("2027-02-08T17:00:00Z"));
  });
  it("keeps a stop on the leg's day when the flight cannot be timed, so it never leaves the day page", () => {
    const b = {
      ...bundle(flight({ from_city: "nowhere", to_city: "harbourtown", date: "2027-02-07", depart_time: "22:00", arrive_time: "06:00", arrive_date: "2027-02-08" })),
      days: [
        { date: "2027-02-07", city: "harbourtown", stops: [{ time: "22:00", title: "Leaves", ref: "f" }] },
        { date: "2027-02-08", city: "harbourtown", stops: [{ time: "06:00", title: "Lands", ref: "f" }] },
      ],
    } as unknown as ContentBundle;
    // Nothing places "nowhere": its take-off is read on the leg's date in the trip's zone (UTC+13), the landing on its written date.
    expect(planEvents(b).map((e) => [e.title, e.day, e.at, e.zone])).toEqual([
      ["Leaves", "2027-02-07", at("2027-02-07T09:00:00Z"), "Pacific/Apia"],
      ["Lands", "2027-02-08", at("2027-02-07T17:00:00Z"), "Pacific/Apia"],
    ]);
    expect(planLegs(b)).toEqual([]);
  });
  it("is still one stretch of moving when only a connection in the middle has no zone", () => {
    // Leaves Sydney 10:00 on the 15th (23:00 UTC the 14th), changes at an airport nothing places, lands in Los Angeles 06:30 on the 16th (14:30 UTC).
    const b = bundle(flight({ date: "2027-02-08", segments: "TT1 FAR 10:00 → XXA 14:00; TT2 XXA 16:00 → TST 06:30+1" }));
    expect(planLegs(b).map((l) => [l.from, l.to])).toEqual([[at("2027-02-07T23:00:00Z"), at("2027-02-09T14:30:00Z")]]);
    expect(status(b, "2027-02-08T20:00:00Z")).toBe("moving");
  });
  it("reads a stop at a take-off the booking gives in its segments only, in that airport's zone", () => {
    const b = {
      ...bundle(flight({ date: "2027-02-08", segments: "TT1 FAR 10:00 → TST 06:30" })),
      days: [{ date: "2027-02-08", city: "harbourtown", stops: [{ time: "10:00", title: "Leaves", ref: "f" }, { time: "06:30", title: "Lands", ref: "f" }] }],
    } as unknown as ContentBundle;
    expect(planEvents(b).map((e) => [e.title, e.at])).toEqual([
      ["Leaves", at("2027-02-07T23:00:00Z")],
      ["Lands", at("2027-02-08T14:30:00Z")],
    ]);
  });
  it("gives no moving status for a journey it cannot time: an unknown zone, or days that do not run forward", () => {
    const unknown = bundle(flight({ from_city: "nowhere", to_city: "harbourtown", date: "2027-02-08", depart_time: "10:00", arrive_time: "12:00" }));
    expect(planLegs(unknown)).toEqual([]);
    expect(status(unknown, "2027-02-08T01:00:00Z")).not.toBe("moving");
    // Written to land the day before it leaves.
    const backwards = bundle(flight({ date: "2027-02-08", depart_time: "10:00", arrive_time: "06:30", segments: "TT1 FAR 10:00 → TST 06:30 -1" }));
    expect(planLegs(backwards)).toEqual([]);
    expect(status(backwards, "2027-02-08T01:00:00Z")).not.toBe("moving");
  });
  it("uses the airport table for an end nothing else places, only when given", () => {
    const ok = bundle(flight({ from_city: "nowhere", to_city: "harbourtown", date: "2027-02-08", depart_time: "10:00", arrive_time: "07:00", segments: "TT1 NOW 10:00 → TST 07:00" }));
    const table = (code: string) => (code === "NOW" ? { lat: 0, lng: 0, city: "Nowhere", zone: "Europe/Lisbon" } : undefined);
    expect(planLegs(ok)).toEqual([]);
    expect(needsFamilyAirports(ok)).toBe(true);
    expect(planLegs(ok, table)).toHaveLength(1);
    // Zones and both ends' coordinates known from the plan itself: nothing to ask the table. With no coordinates it is asked where the ends are.
    const placed = { date: "2027-02-08", depart_time: "10:00", arrive_time: "06:30", segments: "TT1 FAR 10:00 → TST 06:30" };
    expect(needsFamilyAirports(bundle(flight({ ...placed, from_lat: 1, from_lng: 2, to_lat: 3, to_lng: 4 })))).toBe(false);
    expect(needsFamilyAirports(bundle(flight(placed)))).toBe(true);
  });
});

describe("a journey only one person is on, named by account id as the plan has it", () => {
  // Alex flies in from Faraway (Sydney time): leaves 22:00 on the 14th (11:00 UTC), lands 06:00 on the 16th in Harbourtown (17:00 UTC the 15th).
  const alexId = () => roster().find((p) => p.name === "Alex")!.id!;
  const plan = () =>
    ({
      ...data,
      transport: [{ id: "in", kind: "flight", status: "chosen", travelers: alexId(), date: "2027-02-07", from_city: "faraway", to_city: "harbourtown", depart_time: "22:00", arrive_time: "06:00", arrive_date: "2027-02-09" }],
      days: [
        { date: "2027-02-07", city: "transit", stops: [{ time: "22:00", title: "Flight leaves", ref: "in" }] },
        { date: "2027-02-09", city: "harbourtown", stops: [{ time: "06:00", title: "Flight lands", ref: "in" }] },
        { date: "2027-02-10", city: "harbourtown", stops: [{ time: "09:30", title: "Market" }, { time: "13:00", title: "Lunch" }] },
      ],
    }) as unknown as ContentBundle;

  it("has that person flying and nobody else", () => {
    const parties = whereNow(plan(), at("2027-02-08T00:00:00Z"));
    expect(parties.find((p) => p.who.includes("Alex"))).toMatchObject({ who: ["Alex"], status: "moving" });
    // The others are not on the flight and its stops are not theirs: nothing of theirs has happened yet.
    expect(parties.find((p) => p.who.includes("Blair"))).toMatchObject({ who: ["Blair", "Casey"], status: "before" });
  });
  it("has the people with no journey at the trip's first place from its first day, and not before it", () => {
    // The trip's dates are the fixture's (16 to 14 February): the 15th is before it, the 16th its first day.
    const others = (iso: string) => whereNow(plan(), at(iso)).find((p) => p.who.includes("Blair"))!;
    expect(others("2027-02-07T12:00:00Z").status).toBe("before");
    expect(others("2027-02-09T00:00:00Z")).toMatchObject({ who: ["Blair", "Casey"], status: "here", place: "harbourtown" });
    // From their first stop on, they are at it.
    expect(others("2027-02-09T21:00:00Z").status).toBe("stop");
    // Alex has a journey: never "here", whatever the day.
    expect(whereNow(plan(), at("2027-02-07T00:00:00Z")).find((p) => p.who.includes("Alex"))!.status).toBe("before");
  });
  it("gives the journey's stops to the people on it", () => {
    expect(planEvents(plan()).map((e) => [e.title, e.who])).toEqual([
      ["Flight leaves", ["Alex"]],
      ["Flight lands", ["Alex"]],
      ["Market", ["Alex", "Blair", "Casey"]],
      ["Lunch", ["Alex", "Blair", "Casey"]],
    ]);
  });
  it("says which part of the journey each day is, and who is on it", () => {
    const on = (date: string) => dayTravel(plan(), date);
    expect(on("2027-02-06")).toEqual([]);
    expect(on("2027-02-07")).toEqual([{ who: ["Alex"], everyone: false, toCity: "harbourtown", part: "starts", kind: "flight" }]);
    expect(on("2027-02-08")[0].part).toBe("onTheWay");
    expect(on("2027-02-09")[0].part).toBe("arrives");
    expect(on("2027-02-10")).toEqual([]);
    // Two people as the plan lists them (ids joined by "+"), and as the followers' file names them.
    const blairId = roster().find((p) => p.name === "Blair")!.id!;
    const two = (travelers: string) => dayTravel({ ...plan(), transport: [{ ...plan().transport[0], travelers }] } as unknown as ContentBundle, "2027-02-07")[0].who;
    expect(two(`${alexId()}+${blairId}`)).toEqual(["Alex", "Blair"]);
    expect(two("Alex, Blair")).toEqual(["Alex", "Blair"]);
    // East over the date line, landing on the date before it leaves: a journey on each of the two dates, never "on the way".
    const east = { ...plan(), transport: [{ ...plan().transport[0], from_city: "harbourtown", to_city: "testport", date: "2027-02-13", depart_time: "10:00", arrive_time: "13:00", arrive_date: "2027-02-12" }] } as unknown as ContentBundle;
    expect([dayTravel(east, "2027-02-12")[0].part, dayTravel(east, "2027-02-13")[0].part, dayTravel(east, "2027-02-14")]).toEqual(["travels", "travels", []]);
    // Everyone, there and back the same day.
    expect(dayTravel(data, "2027-02-14")).toEqual([{ who: ["Alex", "Blair", "Casey"], everyone: true, toCity: "faraway", part: "travels", kind: "flight" }]);
  });
});

describe("zoneOffset", () => {
  it("knows the family's zones in February", () => {
    const t = at("2027-02-13T01:00:00Z");
    expect(zoneOffset(t, "Pacific/Apia")).toBe(13);
    expect(zoneOffset(t, "Pacific/Apia") - zoneOffset(t, "America/Regina")).toBe(19);
    expect(zoneOffset(t, "Pacific/Apia") - zoneOffset(t, "Australia/Sydney")).toBe(2);
  });
});

describe("planEvents keys", () => {
  it("gives each stop the key check-ins and Went marks use", () => {
    expect(planEvents(data).find((e) => e.title === "Dinner")?.key).toBe("2027-02-09~n3");
    expect(stopsOn(planEvents(data), "2027-02-09").map((e) => e.title)).toEqual(["QF145", "Alex lands", "Blair and Casey: Botanic Gardens", "Dinner"]);
  });
});
