import { beforeEach, describe, expect, it } from "vitest";
import { centreLng, nearLng, pointAlong, type LngLat } from "@/lib/geo";
import type { TransportLeg } from "@/shared/schema";
import { airportLookup } from "@/lib/airports";
import { inAir, journeyBounds, journeyFlights, journeyMarks, type JourneyInput, needsAirports, underWay, wrapNear } from "./journey-flights";
import { installFixtureSettings } from "../test/trip-settings";

// Made-up places: home is Faraway, the route is Harbourtown and Baytown, Hubville is where planes are changed.
beforeEach(() => {
  installFixtureSettings({ timeZone: "Europe/Lisbon", cityZones: { faraway: "America/Los_Angeles", hubville: "Asia/Tokyo" }, airports: { HUB: "Hubville" } });
});

const leg = (x: Partial<TransportLeg> & Pick<TransportLeg, "id" | "from_city" | "to_city">): TransportLeg =>
  ({ status: "chosen", kind: "flight", travelers: "all", date: "2027-02-08", ...x }) as TransportLeg;

const pts: Record<string, LngLat> = { faraway: [-36.16, 44.53], harbourtown: [-8.32, 38.62], baytown: [-8.1, 39.0], hubville: [139.78, 35.55] };
const input = (transport: TransportLeg[], extra: Partial<JourneyInput> = {}): JourneyInput => ({
  transport,
  places: [],
  route: new Set(["harbourtown", "baytown"]),
  cityPt: (s) => (s === "harbourtown" || s === "baytown" ? pts[s] : undefined),
  nameOf: (s) => s.replace(/^\w/, (c) => c.toUpperCase()),
  refLng: -8,
  ...extra,
});
const at = (iso: string) => Date.parse(iso);

describe("journeyFlights: which legs make the journey", () => {
  const out = leg({ id: "out", from_city: "faraway", to_city: "harbourtown", from_lat: 44.53, from_lng: -36.16, from_place: "Faraway Airport (FAR)", to_place: "Test Airport (TST)", to_lat: 38.62, to_lng: -8.32 });
  const home = leg({ id: "home", date: "2027-02-14", from_city: "baytown", to_city: "faraway", from_place: "Test Airport (TST)", to_place: "Faraway Airport (FAR)" });
  const hop = leg({ id: "hop", from_city: "harbourtown", to_city: "baytown" });
  const rejected = leg({ id: "no", status: "rejected", from_city: "faraway", to_city: "harbourtown", from_lat: 1, from_lng: 1, to_lat: 2, to_lng: 2 });
  const drive = leg({ id: "car", kind: "car", from_city: "faraway", to_city: "harbourtown", from_lat: 1, from_lng: 1, to_lat: 2, to_lng: 2 });

  it("takes the decided flights to and from somewhere off the route, never a hop on it, a rejected one or a drive", () => {
    expect(journeyFlights(input([out, home, hop, rejected, drive])).map((f) => f.id)).toEqual(["out", "home"]);
  });

  it("places a leg with no coordinates of its own by an airport code another leg gives", () => {
    const f = journeyFlights(input([out, home]))[1];
    expect(f.stops.map((s) => [s.key, s.pt])).toEqual([
      ["baytown", [-8.32, 38.62]],
      ["faraway", [-36.16, 44.53]],
    ]);
  });

  it("leaves out a leg whose end it cannot place, rather than guess", () => {
    const lost = leg({ id: "lost", from_city: "nowhere", to_city: "harbourtown", to_lat: 38.62, to_lng: -8.32 });
    expect(journeyFlights(input([lost]))).toEqual([]);
  });

  it("uses the only airport the plan has in a city, then the city itself", () => {
    const bare = leg({ id: "bare", from_city: "faraway", to_city: "harbourtown" });
    const f = journeyFlights(input([bare], { places: [{ kind: "airport", city: "faraway", name_en: "Faraway Field", lat: 44, lng: -36 }] }))[0];
    expect(f.stops.map((s) => s.pt)).toEqual([
      [-36, 44],
      [-8.32, 38.62],
    ]);
  });

  it("never puts a ticket's airport at the city's only other airport: the code wins, from the plan or the table", () => {
    // Faraway has two airports; the plan has a row for the small one (FAS) only, the ticket says FAR.
    const places = [{ kind: "airport", city: "faraway", name_en: "Faraway South (FAS)", lat: 40, lng: -30 }] as const;
    const ticket = leg({ id: "t", from_city: "faraway", to_city: "harbourtown", to_lat: 38.62, to_lng: -8.32, segments: "TT1 FAR 09:00 → TST 12:00" });
    const table = airportLookup({ zones: ["America/Los_Angeles"], airports: { FAR: [44.53, -36.16, "Faraway", 0], FAS: [40, -30, "Faraway", 0] } });
    // Before the table: not placed at FAS, so left out (never guessed), and the table is asked for.
    expect(journeyFlights(input([ticket], { places: [...places] }))).toEqual([]);
    expect(needsAirports(input([ticket], { places: [...places] }))).toBe(true);
    expect(journeyFlights(input([ticket], { places: [...places], airports: table }))[0].stops[0].pt).toEqual([-36.16, 44.53]);
    // The same ticket naming FAS, or naming no airport: the city's only airport.
    const fas = { ...ticket, segments: "TT1 FAS 09:00 → TST 12:00" };
    const bare = { ...ticket, segments: undefined };
    for (const l of [fas, bare]) expect(journeyFlights(input([l], { places: [...places] }))[0].stops[0].pt).toEqual([-30, 40]);
  });

  it("draws through a connection inside the leg when the plan knows that airport, else straight", () => {
    const via = leg({ id: "via", from_city: "faraway", to_city: "harbourtown", from_lat: 44.53, from_lng: -36.16, to_lat: 38.62, to_lng: -8.32, segments: "TT1 FAR 09:00 → HUB 12:00; TT2 HUB 14:00 → TST 18:00" });
    const known = journeyFlights(input([via], { places: [{ kind: "airport", city: "hubville", name_en: "Hubville Airport (HUB)", lat: 35.55, lng: 139.78 }] }))[0];
    expect(known.stops.map((s) => [s.key, s.name, s.inRoute])).toEqual([
      ["faraway", "Faraway", false],
      ["HUB", "Hubville", false],
      ["harbourtown", "Harbourtown", true],
    ]);
    expect(journeyFlights(input([via]))[0].stops.map((s) => s.key)).toEqual(["faraway", "harbourtown"]);
  });

  it("marks home once as where the flights leave from, and a change of planes between two legs as a connection", () => {
    const first = leg({ id: "a", from_city: "faraway", to_city: "hubville", from_lat: 44.53, from_lng: -36.16, to_lat: 35.55, to_lng: 139.78 });
    const second = leg({ id: "b", date: "2027-02-09", from_city: "hubville", to_city: "harbourtown", from_lat: 35.55, from_lng: 139.78, to_lat: 38.62, to_lng: -8.32 });
    const back = leg({ id: "c", date: "2027-02-14", from_city: "baytown", to_city: "faraway", from_lat: 39, from_lng: -8.1, to_lat: 44.53, to_lng: -36.16 });
    const marks = journeyMarks(journeyFlights(input([first, second, back])));
    expect(marks.map((m) => [m.key, m.connection])).toEqual([
      ["faraway", false],
      ["hubville", true],
    ]);
  });
});

describe("the arc", () => {
  it("crosses the Pacific the short way, as one continuous line beside the trip", () => {
    // From a west-coast city (lng -118) to a South Pacific one (lng 175), the trip's map centred near 172.
    const across = leg({ id: "x", from_city: "faraway", to_city: "harbourtown", from_lat: 33.9, from_lng: -118.4, to_lat: -37.0, to_lng: 174.8 });
    const f = journeyFlights(input([across], { refLng: 172 }))[0];
    const lngs = f.path.map((p) => p[0]);
    expect(lngs.length).toBeGreaterThan(1);
    for (let i = 1; i < lngs.length; i++) expect(Math.abs(lngs[i] - lngs[i - 1])).toBeLessThan(10);
    expect(lngs[0]).toBeCloseTo(241.6, 1);
    expect(lngs.at(-1)).toBeCloseTo(174.8, 1);
    // Over the ocean between them, never round the other side of the world.
    expect(Math.min(...lngs)).toBeGreaterThan(174.7);
    expect(Math.max(...lngs)).toBeLessThan(241.7);
    expect(f.stops[0].pt[0]).toBeCloseTo(241.6, 1);
  });

  it("wrapNear shifts by whole turns only", () => {
    expect(wrapNear([[-170, 0], [-160, 0]], 175)).toEqual([[190, 0], [200, 0]]);
    expect(wrapNear([[10, 0]], 0)).toEqual([[10, 0]]);
  });

  it("pointAlong goes by length", () => {
    const path: LngLat[] = [[0, 0], [10, 0], [10, 10]];
    expect(pointAlong(path, 0.25)).toEqual([5, 0]);
    expect(pointAlong(path, 0.5)).toEqual([10, 0]);
    expect(pointAlong(path, 1)).toEqual([10, 10]);
    expect(pointAlong(path, 2)).toEqual([10, 10]);
  });
});

describe("in the air", () => {
  // Leaves Faraway (Los Angeles time) at 22:00 on the 14th, lands in Harbourtown (Lisbon time) at 18:00 on the 15th.
  const night = leg({ id: "n", date: "2027-02-07", arrive_date: "2027-02-08", depart_time: "22:00", arrive_time: "18:00", from_city: "faraway", to_city: "harbourtown", from_lat: 44.53, from_lng: -36.16, to_lat: 38.62, to_lng: -8.32 });
  const f = () => journeyFlights(input([night]))[0];

  it("reads departure and arrival each in its own place's zone", () => {
    expect(f().window).toEqual({ from: at("2027-02-08T06:00:00Z"), to: at("2027-02-08T18:00:00Z") });
  });
  it("is under way between them, and not a minute either side", () => {
    expect(inAir(f(), at("2027-02-08T05:59:00Z"))).toBe(false);
    expect(inAir(f(), at("2027-02-08T06:00:00Z"))).toBe(true);
    expect(inAir(f(), at("2027-02-08T17:59:00Z"))).toBe(true);
    expect(inAir(f(), at("2027-02-08T18:00:00Z"))).toBe(false);
    // Half its flight time: half way along its line, the whole line its hop.
    const on = underWay(f(), at("2027-02-08T12:00:00Z"));
    expect(on?.path).toEqual(f().path);
    expect(on?.at).toEqual(pointAlong(f().path, 0.5));
  });
  it("never animates a leg with no times", () => {
    const untimed = journeyFlights(input([{ ...night, depart_time: undefined }]))[0];
    expect(untimed.window).toBeUndefined();
    expect(inAir(untimed, at("2027-02-08T12:00:00Z"))).toBe(false);
    expect(underWay(untimed, at("2027-02-08T12:00:00Z"))).toBeUndefined();
  });
  it("names who is on it as the leg does", () => {
    expect(journeyFlights(input([{ ...night, travelers: "Blair, Casey" }]))[0].who).toEqual(["Blair", "Casey"]);
    expect(f().who).toBe("all");
  });
});

describe("a leg with a connection inside it", () => {
  // Leaves Faraway 09:00 on the 15th (Los Angeles time: 17:00 UTC), lands at Hubville 12:00 on the 16th (Tokyo time:
  // 03:00 UTC); on at 14:00 Hubville time (05:00 UTC), lands in Harbourtown 18:00 that day (Lisbon time: 18:00 UTC).
  const hub = { kind: "airport", city: "hubville", name_en: "Hubville Airport (HUB)", lat: 35.55, lng: 139.78 } as const;
  const via = leg({ id: "via", from_city: "faraway", to_city: "harbourtown", from_lat: 44.53, from_lng: -36.16, to_lat: 38.62, to_lng: -8.32, segments: "TT1 FAR 09:00 → HUB 12:00+1; TT2 HUB 14:00 → TST 18:00+1" });
  const f = (l: TransportLeg = via, places: JourneyInput["places"] = [hub]) => journeyFlights(input([l], { places }))[0];

  it("times each flight in its own airport's zone, and the leg from the first take-off to the last landing", () => {
    expect(f().hops.map((h) => [h.from, h.to])).toEqual([
      [at("2027-02-08T17:00:00Z"), at("2027-02-09T03:00:00Z")],
      [at("2027-02-09T05:00:00Z"), at("2027-02-09T18:00:00Z")],
    ]);
    expect(f().window).toEqual({ from: at("2027-02-08T17:00:00Z"), to: at("2027-02-09T18:00:00Z") });
  });

  it("is in the air on each flight, on that flight's stretch of the line only, and not on the ground between them", () => {
    const first = underWay(f(), at("2027-02-08T22:00:00Z"));
    expect(first?.path[0]).toEqual(f().stops[0].pt);
    expect(first?.path.at(-1)).toEqual(f().stops[1].pt);
    expect(inAir(f(), at("2027-02-09T04:00:00Z"))).toBe(false);
    expect(underWay(f(), at("2027-02-09T04:00:00Z"))).toBeUndefined();
    const second = underWay(f(), at("2027-02-09T05:00:00Z"));
    // Just taken off from Hubville: the ring is there, not part-way along the whole leg.
    expect(second?.at).toEqual(f().stops[1].pt);
    expect(second?.path.at(-1)).toEqual(f().stops[2].pt);
  });

  it("never animates a leg whose connection it cannot place, time or read", () => {
    // Hubville known by its code nowhere: drawn straight, no hop to pulse on.
    expect(f(via, []).hops).toEqual([]);
    expect(inAir(f(via, []), at("2027-02-08T22:00:00Z"))).toBe(false);
    // Placed, but in no city the plan knows (so no zone): untimed.
    expect(f(via, [{ ...hub, city: "" }]).hops).toEqual([]);
    // Its two ends still have their moments, so the whole journey keeps its window (for the flight on from it).
    expect(f(via, [{ ...hub, city: "" }]).window).toEqual({ from: at("2027-02-08T17:00:00Z"), to: at("2027-02-09T18:00:00Z") });
    // Written but unreadable: drawn straight and untimed, even with the leg's own times.
    const garbled = { ...via, segments: "TT1 FAR at nine to HUB", depart_time: "09:00", arrive_time: "18:00", arrive_date: "2027-02-09" };
    expect(f(garbled).hops).toEqual([]);
    expect(f(garbled).window).toBeUndefined();
  });
});

describe("a flight whose landing day the plan does not write (the shared journey times)", () => {
  // Faraway is on Sydney time here, Harbourtown (on the route) on Los Angeles time.
  beforeEach(() => {
    installFixtureSettings({ timeZone: "America/Los_Angeles", cityZones: { faraway: "Australia/Sydney" }, airports: {} });
  });
  const base = { from_city: "faraway", to_city: "harbourtown", from_lat: 44.53, from_lng: -36.16, to_lat: 38.62, to_lng: -8.32 };

  it("pulses over its real hours when it crosses the date line eastward and lands the same day with an earlier clock", () => {
    // Leaves Sydney 10:00 on the 15th (23:00 UTC the 14th), lands in Los Angeles 06:30 the same date (14:30 UTC).
    const f = journeyFlights(input([leg({ id: "d", ...base, segments: "TT1 FAR 10:00 → TST 06:30" })]))[0];
    expect(f.window).toEqual({ from: at("2027-02-07T23:00:00Z"), to: at("2027-02-08T14:30:00Z") });
    expect(inAir(f, at("2027-02-08T06:00:00Z"))).toBe(true);
    // The old guess (a landing earlier than its take-off is the next day) put the pulse a day late.
    expect(inAir(f, at("2027-02-09T06:00:00Z"))).toBe(false);
  });
  it("times an overnight flight with no arrive_date and no +1", () => {
    // Leaves Sydney 22:00 on the 15th (11:00 UTC), lands 06:00 in Los Angeles the 15th (14:00 UTC): the first 06:00 after it left.
    const f = journeyFlights(input([leg({ id: "o", ...base, depart_time: "22:00", arrive_time: "06:00" })]))[0];
    expect(f.window).toEqual({ from: at("2027-02-08T11:00:00Z"), to: at("2027-02-08T14:00:00Z") });
    expect(f.hops).toHaveLength(1);
    expect(inAir(f, at("2027-02-08T12:00:00Z"))).toBe(true);
  });
  it("does not pulse a journey it cannot time: an end with no zone, or days that do not run forward", () => {
    const noZone = journeyFlights(input([leg({ id: "z", ...base, from_city: "nowhere", from_lat: 1, from_lng: 1, depart_time: "10:00", arrive_time: "12:00" })]))[0];
    expect(noZone.window).toBeUndefined();
    expect(noZone.hops).toEqual([]);
    const backwards = journeyFlights(input([leg({ id: "b", ...base, segments: "TT1 FAR 10:00 → TST 06:30 -1" })]))[0];
    expect(backwards.window).toBeUndefined();
    expect(backwards.hops).toEqual([]);
    expect(inAir(backwards, at("2027-02-08T06:00:00Z"))).toBe(false);
  });
});

describe("journeyMarks: a change of planes between two legs", () => {
  const toHub = (x: Partial<TransportLeg> = {}) => leg({ id: "a", from_city: "faraway", to_city: "hubville", from_lat: 44.53, from_lng: -36.16, to_lat: 35.55, to_lng: 139.78, ...x });
  const onward = (x: Partial<TransportLeg> = {}) => leg({ id: "b", from_city: "hubville", to_city: "harbourtown", from_lat: 35.55, from_lng: 139.78, to_lat: 38.62, to_lng: -8.32, ...x });
  const hubIsConnection = (legs: TransportLeg[]) => journeyMarks(journeyFlights(input(legs))).find((m) => m.key === "hubville")?.connection;

  it("is one when the same travelers fly on soon after landing", () => {
    expect(hubIsConnection([toHub({ travelers: "Blair" }), onward({ travelers: "blair" })])).toBe(true);
    // Everyone's flight, and one of them flying on.
    expect(hubIsConnection([toHub(), onward({ travelers: "Blair" })])).toBe(true);
  });

  it("is not one for two travelers on different flights", () => {
    expect(hubIsConnection([toHub({ travelers: "Blair" }), onward({ travelers: "Casey" })])).toBe(false);
  });

  it("is not one for unrelated flights the same day: one leaving before the other lands, much later, or from another airport", () => {
    // Lands at Hubville 12:00 on the 15th (Tokyo time); the other left at 08:00 that morning.
    const lands = toHub({ date: "2027-02-07", arrive_date: "2027-02-08", depart_time: "09:00", arrive_time: "12:00" });
    expect(hubIsConnection([lands, onward({ date: "2027-02-08", depart_time: "08:00", arrive_time: "20:00" })])).toBe(false);
    expect(hubIsConnection([lands, onward({ date: "2027-02-08", depart_time: "14:00", arrive_time: "20:00" })])).toBe(true);
    // The next day but 26 hours on: a stay, not a change of planes.
    expect(hubIsConnection([lands, onward({ date: "2027-02-09", depart_time: "14:00", arrive_time: "20:00" })])).toBe(false);
    // Same city and day, but two airports.
    expect(hubIsConnection([toHub({ to_place: "Hubville North (HBN)" }), onward({ from_place: "Hubville South (HBS)" })])).toBe(false);
    expect(hubIsConnection([toHub({ to_place: "Hubville North (HBN)" }), onward({ from_place: "Hubville North (HBN)" })])).toBe(true);
  });

  it("is one by the day the first flight really lands, when the flight on has no times", () => {
    // Leaves Faraway 22:00 on the 14th (Los Angeles time: 06:00 UTC the 15th); the first 06:00 at Hubville after that is the 16th, two dates on.
    const lands = toHub({ date: "2027-02-07", depart_time: "22:00", arrive_time: "06:00" });
    expect(hubIsConnection([lands, onward({ date: "2027-02-09" })])).toBe(true);
    expect(hubIsConnection([lands, onward({ date: "2027-02-07" })])).toBe(false);
  });
});

describe("journeyBounds: one longitude range for the route and the flights", () => {
  // A route near 175°E, home near 118°W: the flight crosses the Pacific beside the route.
  const home: LngLat = [-118.4, 33.9];
  const fly = (route: LngLat[]) => {
    const ref = centreLng(route.map((p) => p[0]))!;
    const out = leg({ id: "x", from_city: "faraway", to_city: "harbourtown", from_lat: home[1], from_lng: home[0], to_lat: route[0][1], to_lng: route[0][0] });
    const flights = journeyFlights(input([out], { refLng: ref }));
    return { ref, flights, bounds: journeyBounds(route, flights.map((f) => f.path), ref) };
  };
  const span = (pts: LngLat[]) => Math.max(...pts.map((p) => p[0])) - Math.min(...pts.map((p) => p[0]));

  it("frames the Pacific crossing, not the world", () => {
    const { bounds } = fly([[174.8, -41.3], [176.2, -38.1]]);
    expect(span(bounds)).toBeLessThan(70);
    expect(Math.min(...bounds.map((p) => p[0]))).toBeCloseTo(174.8, 1);
    expect(Math.max(...bounds.map((p) => p[0]))).toBeCloseTo(241.6, 1);
  });

  it("keeps a route that straddles the date line in one piece, with the flight beside it", () => {
    const route: LngLat[] = [[174.8, -41.3], [-178.5, -17.8]];
    const { ref, bounds, flights } = fly(route);
    expect(ref).toBeCloseTo(178.15, 2);
    expect(span(bounds)).toBeLessThan(70);
    // The raw longitudes together would span nearly the whole world.
    expect(span([...route, ...flights[0].path])).toBeGreaterThan(300);
    // A pin moved by the same shift lands where the bounds put it.
    expect(nearLng(-178.5, ref)).toBe(181.5);
    expect(bounds).toContainEqual([181.5, -17.8]);
  });
});

describe("flights through airports the plan has no row for (the world's airport table)", () => {
  // The shape a live trip had: home is a city slug with no destination and no coordinates, the place names carry no
  // "(ABC)", the plan has no airports, and only the segments name the airports. Home is Westhaven (it flies from LIS), the
  // trip is Harbourtown (CTS); the planes are changed at YYZ and NRT going, at HND and YYZ coming back.
  const table = airportLookup({
    zones: ["Europe/Lisbon", "America/Toronto", "Asia/Tokyo"],
    airports: {
      LIS: [38.781, -9.136, "Lisbon", 0],
      YYZ: [43.676, -79.629, "Toronto", 1],
      NRT: [35.769, 140.389, "Narita", 2],
      HND: [35.55, 139.787, "Tokyo", 2],
      CTS: [42.775, 141.69, "Sapporo", 2],
    },
  });
  const going = leg({
    id: "going",
    date: "2027-02-06",
    from_city: "westhaven",
    to_city: "harbourtown",
    to_lat: 42.775,
    to_lng: 141.69,
    from_place: "Westhaven International Airport",
    to_place: "Harbourtown Airport",
    depart_time: "07:15",
    segments: "AC2097 LIS T1 07:15 → YYZ M 12:15; AC35 YYZ M 00:45 → NRT I 08:45 +2; VA324 NRT D 10:55 → CTS T3 14:15",
  });
  const back = leg({
    id: "back",
    date: "2027-02-14",
    from_city: "harbourtown",
    to_city: "westhaven",
    from_lat: 42.775,
    from_lng: 141.69,
    from_place: "Harbourtown Airport",
    to_place: "Westhaven International Airport",
    depart_time: "12:00",
    segments: "AC2795 CTS T3 12:00 → HND T2 13:25; AC38 HND T1 16:00 → YYZ M 12:15 +0; AC2096 YYZ M 17:50 → LIS T1 00:10 +1",
  });
  const base = (): JourneyInput => ({ ...input([going, back]), route: new Set(["harbourtown"]), cityPt: (s) => (s === "harbourtown" ? [141.35, 43.06] : undefined), refLng: 141 });
  const flights = () => journeyFlights({ ...base(), airports: table });
  beforeEach(() => {
    // The trip's zone is the trip city's; nothing in the settings for home or the connections.
    installFixtureSettings({ timeZone: "Asia/Tokyo", cityZones: {}, airports: {} });
  });

  it("leaves both legs out without the table, and asks for it", () => {
    expect(journeyFlights(base())).toEqual([]);
    expect(needsAirports(base())).toBe(true);
    // A plan that places, times and names every airport itself never fetches it.
    expect(needsAirports(input([leg({ id: "x", from_city: "faraway", to_city: "harbourtown", from_lat: 44.53, from_lng: -36.16, to_lat: 38.62, to_lng: -8.32 })]))).toBe(false);
  });

  it("draws both legs through their connections, each with three flights", () => {
    const [g, b] = flights();
    expect(g.stops.map((s) => [s.key, s.name, s.inRoute])).toEqual([
      ["westhaven", "Lisbon", false],
      ["YYZ", "Toronto", false],
      ["NRT", "Narita", false],
      ["harbourtown", "Harbourtown", true],
    ]);
    expect(b.stops.map((s) => [s.key, s.name])).toEqual([
      ["harbourtown", "Harbourtown"],
      ["HND", "Tokyo"],
      ["YYZ", "Toronto"],
      ["westhaven", "Lisbon"],
    ]);
    expect(g.hops).toHaveLength(3);
    expect(b.hops).toHaveLength(3);
    expect([g.fromCode, g.toCode, b.fromCode, b.toCode]).toEqual(["LIS", "CTS", "CTS", "LIS"]);
    // Home sits at its airport, the trip end at the leg's own coordinates.
    expect(nearLng(g.stops[0].pt[0], 0)).toBeCloseTo(-9.136, 3);
    expect(g.stops[0].pt[1]).toBeCloseTo(38.781, 3);
    expect(g.stops[3].pt).toEqual([141.69, 42.775]);
    // One continuous line each, the Pacific crossed the short way.
    expect([g, b].every((f) => f.path.length > 1)).toBe(true);
    for (const f of [g, b]) for (let i = 1; i < f.path.length; i++) expect(Math.abs(f.path[i][0] - f.path[i - 1][0])).toBeLessThan(10);
  });

  it("marks home as where the flights leave from and every change of planes as a connection, once each", () => {
    expect(journeyMarks(flights()).map((m) => [m.key, m.name, m.connection])).toEqual([
      ["westhaven", "Lisbon", false],
      ["YYZ", "Toronto", true],
      ["NRT", "Narita", true],
      ["HND", "Tokyo", true],
    ]);
  });

  it("times each flight in its airport's own zone, with the +N days and the date line", () => {
    const [g, b] = flights();
    const iso = (f: typeof g) => f.hops.map((h) => [new Date(h.from).toISOString(), new Date(h.to).toISOString()]);
    expect(iso(g)).toEqual([
      // 07:15 Lisbon -> 12:15 Toronto, the 13th.
      ["2027-02-06T07:15:00.000Z", "2027-02-06T17:15:00.000Z"],
      // 00:45 Toronto on the 14th (after midnight) -> 08:45 Tokyo time on the 15th (+2).
      ["2027-02-07T05:45:00.000Z", "2027-02-07T23:45:00.000Z"],
      // 10:55 -> 14:15 Tokyo time, the 15th.
      ["2027-02-08T01:55:00.000Z", "2027-02-08T05:15:00.000Z"],
    ]);
    expect(iso(b)).toEqual([
      ["2027-02-14T03:00:00.000Z", "2027-02-14T04:25:00.000Z"],
      // 16:00 Tokyo -> 12:15 Toronto the same date (+0): across the date line, ten hours in the air.
      ["2027-02-14T07:00:00.000Z", "2027-02-14T17:15:00.000Z"],
      // 17:50 Toronto -> 00:10 Lisbon the next day (+1).
      ["2027-02-14T22:50:00.000Z", "2027-02-15T00:10:00.000Z"],
    ]);
    expect(g.window).toEqual({ from: at("2027-02-06T07:15:00Z"), to: at("2027-02-08T05:15:00Z") });
  });

  it("is in the air inside a flight, on that flight's stretch, and not on the ground at a connection", () => {
    const [g, b] = flights();
    // Over the Pacific from Toronto to Narita.
    const on = underWay(g, at("2027-02-07T12:00:00Z"));
    expect(on?.path[0]).toEqual(g.stops[1].pt);
    expect(on?.path.at(-1)).toEqual(g.stops[2].pt);
    // The night at Toronto, and the morning at Narita: on the ground.
    expect(inAir(g, at("2027-02-07T00:00:00Z"))).toBe(false);
    expect(inAir(g, at("2027-02-08T01:00:00Z"))).toBe(false);
    // Coming home: over the Pacific, then waiting at Toronto, then over the Atlantic.
    expect(inAir(b, at("2027-02-14T12:00:00Z"))).toBe(true);
    expect(inAir(b, at("2027-02-14T20:00:00Z"))).toBe(false);
    expect(inAir(b, at("2027-02-14T23:30:00Z"))).toBe(true);
  });

  it("prefers the trip's own zone for a city over the table's", () => {
    // Settings that put home on Toronto time (for the test's sake): its take-off moves with them.
    installFixtureSettings({ timeZone: "Asia/Tokyo", cityZones: { westhaven: "America/Toronto" }, airports: {} });
    expect(new Date(flights()[0].hops[0].from).toISOString()).toBe("2027-02-06T12:15:00.000Z");
  });
});
