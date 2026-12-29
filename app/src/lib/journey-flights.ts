/**
 * The flights there and back, for the whole-trip map: every decided flight that leaves from or lands somewhere off the
 * route (the travelers' home city, a connecting airport), drawn as a great-circle path through its connections, and
 * whether it is in the air at a given instant. Pure: the Map page passes the plan and how to place and name a city.
 *
 *   const flights = journeyFlights({ transport, places, route, cityPt, nameOf, refLng });
 *   flights.filter((f) => inAir(f, Date.now()));    // the legs under way now: each one pulses on the map
 *   underWay(f, now);                                // the flight it is on: its stretch of line, the estimated position
 *
 * Where a point comes from, in order: the leg's own coordinates; an airport the plan knows by its code (a `places`
 * airport, or another leg's end, named "… (ABC)"); the world's airport table by code (lib/airports.ts, when the page has
 * loaded it: `needsAirports` says when); the only airport the plan has in that city, unless it names another code; the
 * city itself. An airport code always wins over a guess by city. A leg's own codes
 * are the first and last airports of its `segments`, else the "(ABC)" in its place names. A leg whose end has none of
 * those is left out (never guessed). A connection (from the leg's `segments`) with no known point leaves the leg drawn
 * straight from its first airport to its last.
 *
 * A place off the route that the plan has no destination for (the home city, a connection) is named by the table's city
 * ("Lisbon"), else by its slug or code.
 *
 * When it is in the air: a leg with no connections between its departure and arrival; a leg with connections only within
 * each of its flights (the segment's own times), on that flight's hop, and never on the ground between them. The moments
 * come from journeyTimes (src/shared/journey-times.ts), the one source the calendar and journey details use, with the zone
 * rule of lib/journey-zones.ts: the trip's `cityZones` for the city, the trip's zone for a city on the route, else the
 * table's zone for the airport, else none. A leg that cannot be timed (an unreadable `segments`, an end with no zone, times
 * that do not run forward) or placed (drawn straight) is never shown as under way: no pulse is better than a wrong one.
 */
import type { AirportLookup } from "@/lib/airports";
import { greatCircle, nearLng, pointAlong, type LngLat } from "@/lib/geo";
import { zoneAtFor } from "@/lib/journey-zones";
import type { Place, TransportLeg } from "@/shared/schema";
import { journeyTimes, placeCode, type ZoneAt } from "@/shared/journey-times";
import { parseSegments } from "@/shared/segments";
import { tripSettings } from "@/shared/trip-settings";

export interface JourneyStop {
  /** The city slug (an end of the leg) or the airport code (a connection inside it). */
  key: string;
  name: string;
  /** Where it sits on this flight's path (longitude kept continuous with the path). */
  pt: LngLat;
  /** One of the route's places: the map already has it. */
  inRoute: boolean;
}

export interface JourneyFlight {
  id: string;
  fromCity: string;
  toCity: string;
  /** The day it leaves, and the day it lands (ISO). */
  date: string;
  arriveDate: string;
  /** "all", or the names the leg lists. */
  who: "all" | string[];
  /** The airport codes at its ends, when the plan gives them (segments, or a place named "… (ABC)"). */
  fromCode?: string;
  toCode?: string;
  /** First departure and final arrival instants, each in its own place's zone; none when the plan has no times. */
  window?: { from: number; to: number };
  /** Its flights, each with its instants and the stretch of `path` it flies; empty when it cannot be timed or placed. */
  hops: Hop[];
  /** From, any connections, to. */
  stops: JourneyStop[];
  /** The great-circle path through the stops, longitudes continuous and kept near `refLng`. */
  path: LngLat[];
}

export interface Hop {
  from: number;
  to: number;
  /** Where this flight starts and ends on the leg's `path` (indices). */
  start: number;
  end: number;
}

export interface JourneyInput {
  transport: readonly TransportLeg[];
  places: readonly Pick<Place, "kind" | "city" | "name_en" | "lat" | "lng">[];
  /** The route's city slugs: a flight with an end outside them is part of the journey there or back. */
  route: ReadonlySet<string>;
  /** A city's point, when the plan has one. */
  cityPt: (slug: string) => LngLat | undefined;
  /** A city's name (one off the route has only its slug). */
  nameOf: (slug: string) => string;
  /** The longitude the map is centred near: every path is shifted by whole turns to sit beside it. */
  refLng: number;
  /** The world's airports by code (lib/airports.ts), once loaded: for the airports the plan does not place, time or name. */
  airports?: AirportLookup;
}

const DECIDED = new Set(["chosen", "booked", "confirmed"]);
const STEPS = 48;

/** "Test Airport (TST)" -> "TST". */
const codeIn = placeCode;
const ownPt = (lat?: number, lng?: number): LngLat | undefined => (lat != null && lng != null ? [lng, lat] : undefined);

/** Shift a path by whole turns of longitude so its middle sits nearest `ref` (a Pacific crossing stays one line). */
export function wrapNear(path: LngLat[], ref: number): LngLat[] {
  if (!path.length) return path;
  const mean = path.reduce((s, p) => s + p[0], 0) / path.length;
  const k = Math.round((ref - mean) / 360);
  return k ? path.map(([lng, lat]) => [lng + 360 * k, lat]) : path;
}

/** The great-circle path through `pts`, one hop after another, longitudes continuous. Also where each point sits on it. */
export function pathThrough(pts: LngLat[]): { path: LngLat[]; at: number[] } {
  const path: LngLat[] = [pts[0]];
  const at = [0];
  for (let i = 1; i < pts.length; i++) {
    const hop = greatCircle(path.at(-1)!, pts[i], STEPS);
    // End exactly on the stop (the arc's sums drift in the last decimals), on the arc's side of the date line.
    const last = hop.at(-1)!;
    hop[hop.length - 1] = [pts[i][0] + 360 * Math.round((last[0] - pts[i][0]) / 360), pts[i][1]];
    path.push(...hop.slice(1));
    at.push(path.length - 1);
  }
  return { path, at };
}

const hopAt = (f: Pick<JourneyFlight, "hops">, now: number) => f.hops.find((h) => h.from <= now && now < h.to);

/** In the air at `now`: within one of its flights (never on the ground at a connection). A leg with no times never is. */
export const inAir = (f: Pick<JourneyFlight, "hops">, now: number): boolean => !!hopAt(f, now);

/** The flight under way at `now`: its stretch of the line, and the estimated position on it by the share of its flight time. */
export function underWay(f: Pick<JourneyFlight, "hops" | "path">, now: number): { path: LngLat[]; at: LngLat } | undefined {
  const h = hopAt(f, now);
  if (!h) return undefined;
  const path = f.path.slice(h.start, h.end + 1);
  return { path, at: pointAlong(path, (now - h.from) / (h.to - h.from)) };
}

function whoOf(travelers: string): "all" | string[] {
  if (!travelers || travelers.trim() === "all") return "all";
  return travelers
    .split(/,|\+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

export function journeyFlights(input: JourneyInput): JourneyFlight[] {
  const { transport, places, route, cityPt, nameOf, refLng, airports: table } = input;
  const airports = places.filter((p) => p.kind === "airport");
  // Airports the plan knows by code: its airport rows, and the ends of its legs that name one.
  const byCode = new Map<string, LngLat>();
  // And the city each code is in (for a connection's time zone).
  const cityByCode = new Map<string, string>();
  for (const p of airports) {
    const code = codeIn(p.name_en);
    if (code && !byCode.has(code)) byCode.set(code, [p.lng, p.lat]);
    if (code && p.city && !cityByCode.has(code)) cityByCode.set(code, p.city);
  }
  for (const l of transport) {
    for (const [name, pt, city] of [
      [l.from_place, ownPt(l.from_lat, l.from_lng), l.from_city],
      [l.to_place, ownPt(l.to_lat, l.to_lng), l.to_city],
    ] as const) {
      const code = codeIn(name);
      if (code && pt && !byCode.has(code)) byCode.set(code, pt);
      if (code && city && !cityByCode.has(code)) cityByCode.set(code, city);
    }
  }
  /** The plan's only airport in the city, unless it names a different code than the ticket's (LGA is never JFK). */
  const onlyAirportIn = (slug: string, code: string | undefined): LngLat | undefined => {
    const here = airports.filter((p) => p.city === slug);
    if (here.length !== 1) return undefined;
    const own = codeIn(here[0].name_en);
    return code && own && own !== code ? undefined : [here[0].lng, here[0].lat];
  };
  const settings = tripSettings();
  const fromTable = (code: string | undefined) => (code ? table?.(code) : undefined);
  const tablePt = (code: string | undefined): LngLat | undefined => {
    const a = fromTable(code);
    return a && [a.lng, a.lat];
  };
  const airportName = (code: string) => settings.airports?.[code] ?? fromTable(code)?.city ?? code;
  // A city the plan has (on the route, or a destination with a point) goes by its own name; else the table's city for its airport.
  const endName = (slug: string, code: string | undefined) => (route.has(slug) || cityPt(slug) ? nameOf(slug) : (fromTable(code)?.city ?? nameOf(slug)));
  // An end's zone, the one rule every screen uses (lib/journey-zones.ts): the settings' for its city, the trip's for a city on
  // the route, the table's for its airport, else none. A connection is placed in its city by the plan's own airport rows.
  const zoneAt = zoneAtFor("flight", (c) => route.has(c), table);
  const zoneOfEnd: ZoneAt = ({ code, city }) => zoneAt({ code, city: city ?? (code ? cityByCode.get(code) : undefined) });

  return transport.flatMap((l): JourneyFlight[] => {
    if (l.kind !== "flight" || !DECIDED.has(l.status)) return [];
    if (route.has(l.from_city) && route.has(l.to_city)) return [];
    const parsed = parseSegments(l.segments);
    const segs = parsed ?? [];
    // Connections the plan writes but that cannot be read: the leg is drawn straight and never timed.
    const unreadable = !parsed && !!l.segments?.trim();
    const end = (slug: string, own: LngLat | undefined, code: string | undefined) => own ?? (code ? byCode.get(code) : undefined) ?? tablePt(code) ?? onlyAirportIn(slug, code) ?? cityPt(slug);
    const fromCode = segs[0]?.from ?? codeIn(l.from_place);
    const toCode = segs.at(-1)?.to ?? codeIn(l.to_place);
    const from = end(l.from_city, ownPt(l.from_lat, l.from_lng), fromCode);
    const to = end(l.to_city, ownPt(l.to_lat, l.to_lng), toCode);
    if (!from || !to) return [];
    const vias = segs.slice(0, -1).map((s) => ({ code: s.to, pt: byCode.get(s.to) ?? tablePt(s.to) }));
    const known = vias.every((v) => v.pt) ? vias : [];
    const raw: Omit<JourneyStop, "pt">[] = [
      { key: l.from_city, name: endName(l.from_city, fromCode), inRoute: route.has(l.from_city) },
      ...known.map((v) => ({ key: v.code, name: airportName(v.code), inRoute: false })),
      { key: l.to_city, name: endName(l.to_city, toCode), inRoute: route.has(l.to_city) },
    ];
    const { path: through, at } = pathThrough([from, ...known.map((v) => v.pt!), to]);
    const path = wrapNear(through, refLng);
    // Each flight's moments from the shared journey times (also the calendar's and the journey details'); a journey that
    // cannot be timed has none, and neither has one whose connections cannot be read.
    const times = unreadable ? undefined : journeyTimes(l, zoneOfEnd);
    const timed = times?.timed ? times.flights.map((f) => ({ from: f.from.at as number, to: f.to.at as number })) : undefined;
    // The whole journey, for connects(): also when a connection in the middle has no zone but both of the journey's ends have a moment.
    const first = times?.flights[0]?.from.at;
    const landing = times?.flights.at(-1)?.to;
    const last = landing?.at;
    const window = timed ? { from: timed[0].from, to: timed.at(-1)!.to } : first !== undefined && last !== undefined && last > first ? { from: first, to: last } : undefined;
    // A hop per flight on the drawn path, only when every connection is on it (a leg drawn straight has no hop to pulse on).
    const hops: Hop[] = timed && timed.length === at.length - 1 ? timed.map((w, i) => ({ ...w, start: at[i], end: at[i + 1] })) : [];
    return [
      {
        id: l.id,
        fromCity: l.from_city,
        toCity: l.to_city,
        ...(fromCode ? { fromCode } : {}),
        ...(toCode ? { toCode } : {}),
        date: l.date,
        // The day it lands: written, else the one the shared times worked out (a flight can land two dates on), else the day it leaves.
        arriveDate: l.arrive_date || (landing?.date && !landing.guessed ? landing.date : l.date),
        who: whoOf(l.travelers),
        ...(window ? { window } : {}),
        hops,
        stops: raw.map((s, i) => ({ ...s, pt: path[at[i]] })),
        path,
      },
    ];
  });
}

/**
 * Whether the plan leaves any journey flight to the airport table (lib/airports.ts): an airport it cannot place, time or
 * name by itself. The Map page loads the table only then, so a trip without such flights never fetches it.
 */
export function needsAirports(input: Omit<JourneyInput, "airports">): boolean {
  let asked = false;
  journeyFlights({
    ...input,
    airports: () => {
      asked = true;
      return undefined;
    },
  });
  return asked;
}

const dayAfter = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** The longest wait between two flights that still counts as changing planes. */
const MAX_LAYOVER = 24 * 3_600_000;

/** Someone is on both: "all" (and a leg naming no one) is everyone, else the names must meet. */
const shareSomeone = (a: JourneyFlight["who"], b: JourneyFlight["who"]) => a === "all" || b === "all" || a.some((x) => b.some((y) => x.toLowerCase() === y.toLowerCase()));

/**
 * Whether `b` is the flight on from where `a` lands: someone is on both; the same airport when both name one, else the
 * same city; and it leaves after `a` lands, within a day (by instants when both have times, else that day or the next).
 */
export function connects(a: JourneyFlight, b: JourneyFlight): boolean {
  if (a === b || !shareSomeone(a.who, b.who)) return false;
  if (a.toCode && b.fromCode ? a.toCode !== b.fromCode : a.toCity !== b.fromCity) return false;
  if (a.window && b.window) return b.window.from > a.window.to && b.window.from - a.window.to <= MAX_LAYOVER;
  return b.date === a.arriveDate || b.date === dayAfter(a.arriveDate);
}

/**
 * The places to mark on the map: each off-route stop once. A connection is a stop inside a leg, or a place one flight
 * lands at and the same travelers' next flight leaves from soon after (connects); the home city (left at the start,
 * back at the end) is not one.
 */
export function journeyMarks(flights: readonly JourneyFlight[]): { key: string; name: string; pt: LngLat; connection: boolean }[] {
  const out = new Map<string, { key: string; name: string; pt: LngLat; connection: boolean }>();
  const changes = (key: string) => flights.some((a) => a.toCity === key && flights.some((b) => connects(a, b)));
  for (const f of flights)
    f.stops.forEach((s, i) => {
      if (s.inRoute || out.has(s.key)) return;
      const inside = i > 0 && i < f.stops.length - 1;
      out.set(s.key, { key: s.key, name: s.name, pt: s.pt, connection: inside || changes(s.key) });
    });
  return [...out.values()];
}

/**
 * The whole-trip map's points to frame, every longitude on one continuous range beside `ref` (the route's centre,
 * centreLng in lib/geo.ts): the route's places moved to their copy nearest it, each flight's path shifted beside it as
 * journeyFlights draws it. Pins drawn with the same shift (nearLng) land in the world copy this frames.
 */
export function journeyBounds(route: readonly LngLat[], paths: readonly (readonly LngLat[])[], ref: number): LngLat[] {
  return [...route.map(([lng, lat]): LngLat => [nearLng(lng, ref), lat]), ...paths.flatMap((p) => wrapNear([...p], ref))];
}
