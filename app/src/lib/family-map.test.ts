import { describe, expect, it } from "vitest";
import type { ContentBundle } from "@/shared/schema";
import { mapLegs, needsWorldView, partyPoint } from "./family-map";
import { needsFamilyAirports, whereNow } from "./family-time";
import { fixtureSettings, inFarEastZone, installFixtureSettings } from "../test/trip-settings";

inFarEastZone({
  // Sample data for this test: where the flights leave from, and the box that counts as "the country".
  cityZones: { faraway: "Australia/Sydney", testport: "America/Los_Angeles" },
  map: { ...fixtureSettings().map, countryBounds: { south: -47, north: -34, west: 166, east: 179 } },
});

const leg = (id: string, travelers: string, date: string, from_city: string, to_city: string, depart_time: string | undefined, arrive_time: string | undefined, from: number[], to: number[], arrive_date?: string) => ({
  id, kind: "flight", status: "chosen", travelers, date, from_city, to_city, depart_time, arrive_time, arrive_date,
  from_lat: from[1], from_lng: from[0], to_lat: to[1], to_lng: to[0],
});
const MEL = [144.84, -37.67], CHC = [172.53, -43.49], TEK = [170.48, -44.0], GER = [171.24, -44.09], AKA = [172.97, -43.81];
const data = {
  trip: { travelers: ["Alex", "Blair"] },
  transport: [
    leg("a", "Alex", "2027-02-09", "faraway", "lisbon", "08:00", "13:00", MEL, CHC, "2027-02-09"),
    leg("b", "all", "2027-02-11", "lisbon", "sintra", "14:05", "16:30", CHC, TEK),
    leg("c", "all", "2027-02-13", "millbrook", "seacliff", undefined, undefined, GER, AKA),
    leg("d", "all", "2027-02-12", "sintra", "millbrook", "13:00", "15:00", TEK, GER),
  ],
  days: [
    { date: "2027-02-09", city: "lisbon", stops: [{ time: "08:00", title: "QF145", ref: "a", group: "Alex" }, { time: "20:30", title: "Blair lands", group: "Blair" }] },
    { date: "2027-02-11", city: "sintra", stops: [{ time: "09:00", title: "Botanic Gardens" }, { time: "14:05", title: "Drive", ref: "b" }] },
    { date: "2027-02-13", city: "seacliff", stops: [{ time: "10:00", title: "Harbour cruise" }, { time: "20:00", title: "Back" }] },
  ],
} as unknown as ContentBundle;
const at = (iso: string) => Date.parse(iso);
const cityPoint = (s: string) => (s === "seacliff" ? (AKA as [number, number]) : undefined);
const alex = (now: number) => whereNow(data, now).find((p) => p.who.includes("Alex"))!;

describe("mapLegs", () => {
  it("crosses the sea rather than the world", () => {
    const pacific = mapLegs(data, 0).find((l) => l.international)!;
    expect(pacific.points[0][0]).toBeCloseTo(144.84);
    expect(pacific.points.at(-1)![0]).toBeCloseTo(172.53);
  });
  it("the flight out and the flight home bow the same way, so they don't cross over the sea", () => {
    const AKL = [174.79, -37.01];
    const both = { ...data, transport: [leg("out", "all", "2027-02-09", "faraway", "lisbon", "09:10", "14:30", MEL, CHC), leg("home", "all", "2027-02-14", "faraway", "faraway", "19:20", "21:30", AKL, MEL)] } as unknown as ContentBundle;
    const [out, home] = mapLegs(both, 0);
    // Each starts where it's flown from.
    expect(home.points[0][0]).toBeCloseTo(174.79);
    expect(home.points.at(-1)![0]).toBeCloseTo(144.84);
    // Halfway across, the flight to Faraway (further north) stays north of the flight to Lisbon.
    const midLat = (pts: [number, number][], lng: number) => pts.reduce((best, p) => (Math.abs(p[0] - lng) < Math.abs(best[0] - lng) ? p : best))[1];
    for (const lng of [150, 155, 160, 165]) expect(midLat(home.points, lng)).toBeGreaterThan(midLat(out.points, lng));
  });
  it("tracks progress", () => {
    const now = at("2027-02-08T22:30:00Z");
    expect(mapLegs(data, now).find((l) => l.international)!.done).toBeGreaterThan(0);
    expect(mapLegs(data, now).find((l) => l.toCity === "millbrook")!.done).toBe(0);
  });
});

describe("a flight from an airport the plan has no coordinates for, in a trip with no country box", () => {
  // As a real plan has it: the home end has no coordinates, and the booking's segments name its airport.
  const home = { id: "in", kind: "flight", status: "chosen", travelers: "all", date: "2027-02-07", from_city: "homeville", to_city: "lisbon", to_lat: CHC[1], to_lng: CHC[0], arrive_date: "2027-02-09", segments: "TT1 HOM 07:15 → HUB 12:15; TT2 HUB 00:45 → TST 08:45 +2" };
  const plan = { ...data, transport: [home] } as unknown as ContentBundle;
  const table = (code: string) => (code === "HOM" ? { lat: 19.4, lng: -99.1, city: "Homeville", zone: "America/Mexico_City" } : undefined);
  const world = { south: -85, north: 85, west: -180, east: 180 };
  // The file's beforeEach puts the fixture's own box back before the next test.
  const withWorldBox = <T,>(run: () => T): T => {
    installFixtureSettings({ timeZone: "Pacific/Apia", map: { ...fixtureSettings().map, countryBounds: world } });
    return run();
  };

  it("is not drawn without the airport table, and asks for it", () => {
    expect(mapLegs(plan, 0)).toEqual([]);
    expect(needsFamilyAirports(plan)).toBe(true);
  });
  it("is drawn from the table's point for its airport, and counts as abroad because its city is off the route", () => {
    const [leg] = withWorldBox(() => mapLegs(plan, 0, table));
    // Across the Pacific, east of the route: -99.1 unwrapped is 260.9.
    expect(leg.points.map((p) => p[0]).some((lng) => Math.abs(lng - 260.9) < 0.01)).toBe(true);
    expect(leg.international).toBe(true);
  });
  it("goes through the airports it changes planes at, each named and on the line, in the route's own frame", () => {
    const hubs = (code: string) => (code === "HUB" ? { lat: 49.2, lng: -123.2, city: "Hubville" } : table(code));
    const [leg] = withWorldBox(() => mapLegs(plan, 0, hubs));
    // Hubville is at -123.2: beside a route at 172.5 that is 236.8, between the route and home (260.9).
    expect(leg.stops).toEqual([{ key: "via-HUB", name: "Hubville", pt: [236.8, 49.2] }]);
    expect(leg.points.some((p) => Math.abs(p[0] - 236.8) < 0.01 && Math.abs(p[1] - 49.2) < 0.01)).toBe(true);
    expect(leg.points[0][0]).toBeCloseTo(260.9);
    expect(leg.points.at(-1)![0]).toBeCloseTo(CHC[0]);
    // A connection the table does not know: drawn straight, with no stop.
    expect(withWorldBox(() => mapLegs(plan, 0, table))[0].stops).toEqual([]);
  });
  it("keeps a flight's far end beside a route in the western half of the world, not a whole turn away", () => {
    // The route's end at 79°W, home at 74°W: both stay where the route's pins are drawn.
    const west = { ...plan, transport: [{ ...home, to_lat: 9, to_lng: -79 }] } as unknown as ContentBundle;
    const near = (code: string) => (code === "HOM" ? { lat: 40, lng: -74, city: "Homeville" } : undefined);
    const [leg] = withWorldBox(() => mapLegs(west, 0, near));
    expect(leg.points[0][0]).toBeCloseTo(-74);
    expect(leg.points.at(-1)![0]).toBeCloseTo(-79);
  });
  it("asks the table for an end named by its place alone, with no times entered, and then draws it", () => {
    const bare = { ...plan, transport: [{ id: "in", kind: "flight", status: "chosen", travelers: "all", date: "2027-02-07", from_city: "homeville", to_city: "lisbon", from_place: "Home Airport (HOM)", to_lat: CHC[1], to_lng: CHC[0] }] } as unknown as ContentBundle;
    expect(needsFamilyAirports(bare)).toBe(true);
    expect(mapLegs(bare, 0, table)).toHaveLength(1);
  });
  it("opens the whole-trip view for the flight home too, though the pair of cities is kept once, as the flight out", () => {
    const back = { ...home, id: "out", date: "2027-02-15", from_city: "lisbon", to_city: "homeville", from_lat: CHC[1], from_lng: CHC[0], to_lat: undefined, to_lng: undefined, arrive_date: "2027-02-16", segments: "TT3 TST 12:00 → HOM 10:00 +1" };
    const both = { ...plan, transport: [home, back] } as unknown as ContentBundle;
    withWorldBox(() => {
      const legs = mapLegs(both, 0, table);
      expect(legs).toHaveLength(1);
      const flying = at("2027-02-15T02:00:00Z");
      const parties = whereNow(both, flying, table);
      expect(parties[0].status).toBe("moving");
      expect(needsWorldView(parties, legs)).toBe(true);
    });
  });
  it("draws the flight home as its own line when it changes planes somewhere else, and keeps the marker on it, waiting at the airport between flights", () => {
    // Out through Hubville; home through Midway: leaves 12:00 on the 22nd (23:00 UTC the 21st), lands Midway 16:00 (03:00 UTC), on at 20:00 (07:00 UTC), home 10:00 the 23rd (16:00 UTC).
    const back = { ...home, id: "out", date: "2027-02-15", from_city: "lisbon", to_city: "homeville", from_lat: CHC[1], from_lng: CHC[0], to_lat: undefined, to_lng: undefined, arrive_date: "2027-02-16", segments: "TT3 TST 12:00 → MID 16:00; TT4 MID 20:00 → HOM 10:00 +1" };
    const both = { ...plan, transport: [home, back] } as unknown as ContentBundle;
    const places = (code: string) =>
      code === "HUB" ? { lat: 49.2, lng: -123.2, city: "Hubville", zone: "America/Los_Angeles" } : code === "MID" ? { lat: -17, lng: -150, city: "Midway", zone: "Pacific/Apia" } : table(code);
    withWorldBox(() => {
      const waiting = at("2027-02-15T05:00:00Z");
      const legs = mapLegs(both, waiting, places);
      expect(legs.map((l) => l.stops.map((s) => s.name))).toEqual([["Hubville"], ["Midway"]]);
      const homeward = legs[1];
      // The first of its two flights is done, the second not begun: half the line, and the marker at Midway (-150 is 210 beside the route).
      expect(homeward.done).toBe(0.5);
      const party = whereNow(both, waiting, places)[0];
      expect(party.status).toBe("moving");
      const marker = partyPoint(party, both, waiting, cityPoint, places)!;
      expect(marker[0]).toBeCloseTo(210);
      expect(marker[1]).toBeCloseTo(-17);
      expect(homeward.points.some((p) => Math.abs(p[0] - marker[0]) < 1e-6 && Math.abs(p[1] - marker[1]) < 1e-6)).toBe(true);
      // In the air on the second flight: past Midway, towards home (260.9).
      const flying = partyPoint(whereNow(both, at("2027-02-15T12:00:00Z"), places)[0], both, at("2027-02-15T12:00:00Z"), cityPoint, places)!;
      expect(flying[0]).toBeGreaterThan(210);
      expect(flying[0]).toBeLessThan(260.9);
    });
  });
  it("never sends a hop the long way round: each airport is placed beside the one before it", () => {
    // Home at 9°W, a change of planes at 55°E, the route at 172.5°E: 64° then 117°, not 296° across the map.
    const far = (code: string) => (code === "HOM" ? { lat: 38, lng: -9, city: "Homeville" } : code === "HUB" ? { lat: 25, lng: 55, city: "Hubville" } : undefined);
    const [leg] = withWorldBox(() => mapLegs(plan, 0, far));
    expect(leg.points[0][0]).toBeCloseTo(-9);
    expect(leg.stops[0].pt[0]).toBeCloseTo(55);
    expect(leg.points.at(-1)![0]).toBeCloseTo(CHC[0]);
    expect(Math.max(...leg.points.slice(1).map((p, i) => Math.abs(p[0] - leg.points[i][0])))).toBeLessThan(15);
  });
  it("leaves a flight between two places on the route as not abroad", () => {
    const inside = withWorldBox(() => mapLegs(data, 0));
    expect(inside.find((l) => l.fromCity === "lisbon" && l.toCity === "sintra")!.international).toBe(false);
    // The row may spell its city as a name rather than a slug.
    const named = { ...data, transport: [leg("b", "all", "2027-02-11", "Lisbon", "sintra", "14:05", "16:30", CHC, TEK)] } as unknown as ContentBundle;
    expect(withWorldBox(() => mapLegs(named, 0))[0].international).toBe(false);
    // And it is known by its slugs, as the route's own line and pins are.
    expect(withWorldBox(() => mapLegs(named, 0))[0]).toMatchObject({ pair: "lisbon|sintra", fromCity: "lisbon" });
  });
});

describe("partyPoint", () => {
  it("is on the arc mid-flight", () => {
    const now = at("2027-02-08T22:30:00Z");
    const [lng] = partyPoint(alex(now), data, now, cityPoint)!;
    expect(lng).toBeGreaterThan(144.84);
    expect(lng).toBeLessThan(172.53);
  });
  it("stays in Lisbon the morning of a drive filed under Sintra", () => {
    const now = at("2027-02-10T20:00:00Z");
    expect(partyPoint(alex(now), data, now, cityPoint)).toEqual(CHC);
  });
  it("moves to a day-trip city", () => {
    const now = at("2027-02-12T22:00:00Z");
    expect(partyPoint(alex(now), data, now, cityPoint)).toEqual(AKA);
  });
});

describe("needsWorldView", () => {
  it("is on for intercontinental flights and off once everyone is in Portugal", () => {
    const fly = at("2027-02-08T22:30:00Z");
    expect(needsWorldView(whereNow(data, fly), mapLegs(data, fly))).toBe(true);
    const inNz = at("2027-02-11T02:00:00Z");
    expect(needsWorldView(whereNow(data, inNz), mapLegs(data, inNz))).toBe(false);
  });
});
