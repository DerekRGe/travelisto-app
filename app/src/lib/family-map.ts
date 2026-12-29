/**
 * Geometry for the family Now map: the journey as legs, and where each party is on it. Every longitude is the copy of the
 * world nearest the route (inFrame), so a home across the Pacific sits to the right of Portugal and the flights cross the
 * ocean rather than the whole world. A flight with connections is drawn through the airports it changes planes at.
 */
import { arc, type LngLat, nearLng } from "@/lib/geo";
import { citySlug } from "@/lib/items";
import type { ContentBundle } from "@/shared/schema";
import type { AirportLookup } from "./airports";
import { familyRoute, type Leg, type LegPlace, legPlaces, type Party, planLegs } from "./family-time";
import { tripToday, zonedTimeToUtc } from "@/shared/deadline";
import { tripSettings } from "@/shared/trip-settings";

const BEND = 0.16;
/**
 * One longitude frame for the whole map: every point is the copy of the world nearest the route (`ref`, a longitude on it),
 * so a route's own pins stay where they are and a flight's far end sits beside them, whichever ocean it crosses: home
 * across the Pacific from a route at 172°E is at 254°, and home five degrees from a route at 79°W stays at 74°W.
 */
const inFrame = ([lng, lat]: LngLat, ref: number): LngLat => [nearLng(lng, ref), lat];
/**
 * Every arc bows the same way whichever way it's flown (drawn west to east, then turned round), so the flight out and
 * the flight home sit side by side instead of crossing in an X over the sea.
 */
const HOP = 32;
const hopArc = (p: LngLat, q: LngLat): LngLat[] => (p[0] <= q[0] ? arc(p, q, BEND, HOP) : arc(q, p, BEND, HOP).reverse());
type PlacedLeg = LegPlace & { fromCity: string; toCity: string };
/**
 * A leg's line, and the airports it changes planes at where the line has them. The end on the route is put in the map's
 * frame and each point after it is the copy of the world nearest the one before, so no hop goes the long way round. A
 * flight between two places on the route keeps one direct arc (the route's own line is drawn that way). `hops`: how many
 * arcs the line is made of, each HOP steps long.
 */
function legLine(l: PlacedLeg, ref: number, route: Set<string>): { points: LngLat[]; stops: MapStop[]; hops: number } {
  const fromOn = route.has(citySlug(l.fromCity));
  const toOn = route.has(citySlug(l.toCity));
  const via = fromOn && toOn ? [] : (l.via ?? []);
  const raw = [l.fromPt!, ...via.map((v) => v.pt), l.toPt!];
  const back = toOn && !fromOn;
  const framed: LngLat[] = [];
  for (const p of back ? [...raw].reverse() : raw) framed.push([nearLng(p[0], framed.at(-1)?.[0] ?? ref), p[1]]);
  const through = back ? framed.reverse() : framed;
  const points = through.slice(1).flatMap((q, i) => hopArc(through[i], q).slice(i ? 1 : 0));
  return { points, stops: via.map((v, i) => ({ key: `via-${v.code}`, name: v.name, pt: through[i + 1] })), hops: through.length - 1 };
}
/**
 * How far along its line a leg is, 0 to 1. With a time for each flight it moves only while one is in the air and waits at
 * the airport between them; without, evenly from the first take-off to the last landing.
 */
function shareOf(leg: Pick<Leg, "from" | "to" | "hops">, now: number, hops: number): number {
  if (now >= leg.to) return 1;
  if (now <= leg.from) return 0;
  if (leg.hops?.length !== hops) return (now - leg.from) / (leg.to - leg.from);
  const i = leg.hops.findIndex((h) => now < h.to);
  if (i < 0) return 1;
  const h = leg.hops[i];
  return (i + (now <= h.from ? 0 : (now - h.from) / (h.to - h.from))) / hops;
}
/** The longitude the map is framed on: an end of a leg that is one of the trip's own places, else the trip's home view. */
function frameRef(data: ContentBundle, places: Map<string, LegPlace>, route: Set<string>): number {
  for (const l of data.transport) {
    const p = places.get(l.id);
    if (p?.fromPt && route.has(citySlug(l.from_city))) return p.fromPt[0];
    if (p?.toPt && route.has(citySlug(l.to_city))) return p.toPt[0];
  }
  return tripSettings().map.home.center[0];
}

/** An airport a flight changes planes at, on the map. */
export interface MapStop {
  key: string;
  name: string;
  pt: LngLat;
}
export interface MapLeg {
  /** One per line drawn: the two cities and the airports between them. */
  key: string;
  /** The two cities' slugs, in alphabetical order, joined by "|": the same for the flight out and the flight home. */
  pair: string;
  fromCity: string;
  toCity: string;
  points: LngLat[];
  /** The airports it changes planes at, on the line. */
  stops: MapStop[];
  /** Share of this leg travelled so far: 0 to 1. */
  done: number;
  /** Leaves or reaches somewhere outside the country (with no country box set: a place that is not on the trip's route). */
  international: boolean;
}

/** A point outside the box the trip keeps its map in (settings `map.countryBounds`): somewhere abroad. */
const outsideCountry = ([lng, lat]: LngLat) => {
  const b = tripSettings().map.countryBounds;
  return lat < b.south || lat > b.north || lng < b.west || lng > b.east;
};

/** The two cities of a leg as one name, whichever way it is travelled. */
const pairOf = (a: string, b: string) => [citySlug(a), citySlug(b)].sort().join("|");

/** Every flight and train, once each (a return along the same line counts once; one through other airports is its own line; a party's own legs stay separate). */
export function mapLegs(data: ContentBundle, now: number, airports?: AirportLookup): MapLeg[] {
  const out = new Map<string, MapLeg>();
  const places = legPlaces(data, airports);
  // Abroad: outside the country's box. A trip whose box is still the whole world (none was set) has nothing outside it, so
  // there a city that is not one of the trip's own places is abroad.
  const b = tripSettings().map.countryBounds;
  const noBox = b.south <= -85 && b.north >= 85 && b.west <= -180 && b.east >= 180;
  const route = familyRoute(data);
  const abroad = (pt: LngLat, city: string) => (noBox ? !route.has(citySlug(city)) : outsideCountry(pt));
  const ref = frameRef(data, places, route);
  for (const l of data.transport) {
    const place = places.get(l.id) ?? {};
    const { fromPt, toPt } = place;
    if (!fromPt || !toPt) continue;
    const line = legLine({ ...place, fromCity: l.from_city, toCity: l.to_city }, ref, route);
    const from = l.depart_time ? Date.parse(zonedTimeToUtc(l.date, l.depart_time, tripSettings().timeZone)) : Date.parse(zonedTimeToUtc(l.date, "12:00", tripSettings().timeZone));
    const timed = planLegs({ ...data, transport: [l] }, airports)[0];
    const done = timed ? shareOf(timed, now, line.hops) : now >= from ? 1 : 0;
    const pair = pairOf(l.from_city, l.to_city);
    const codes = line.stops.map((s) => s.key);
    const key = [pair, ...(codes.join(">") <= [...codes].reverse().join(">") ? codes : [...codes].reverse())].join("|");
    const seen = out.get(key);
    if (seen) seen.done = Math.max(seen.done, done);
    else out.set(key, { key, pair, fromCity: citySlug(l.from_city), toCity: citySlug(l.to_city), points: line.points, stops: line.stops, done, international: abroad(fromPt, l.from_city) || abroad(toPt, l.to_city) });
  }
  return [...out.values()];
}

const along = (points: LngLat[], share: number): LngLat => points[Math.min(points.length - 1, Math.round(share * (points.length - 1)))];

/** Where the plan puts a party on the map; a day trip with no timed legs uses that day's city. */
export function partyPoint(party: Party, data: ContentBundle, now: number, cityPoint: (slug: string) => LngLat | undefined, airports?: AirportLookup): LngLat | undefined {
  const { leg } = party;
  const route = familyRoute(data);
  const ref = frameRef(data, legPlaces(data, airports), route);
  const lineOf = (l: Leg) => legLine(l, ref, route);
  if (leg?.fromPt && leg.toPt) {
    const line = lineOf(leg);
    return along(line.points, shareOf(leg, now, line.hops));
  }
  const at = party.status === "here" && party.place ? cityPoint(party.place) : undefined;
  if (at) return inFrame(at, ref);
  const mine = planLegs(data, airports).filter((l: Leg) => l.who.includes(party.who[0]) && l.fromPt && l.toPt);
  const last = mine.filter((l) => l.to <= now).sort((a, b) => a.to - b.to).at(-1);
  const first = mine.sort((a, b) => a.from - b.from)[0];
  // Where a leg's own line ends or starts, so the marker sits on the line's end and not on another copy of the world.
  const stopped = last ? lineOf(last).points.at(-1) : first && lineOf(first).points[0];
  if (party.status === "stop") {
    const city = data.days.find((d) => d.date === tripToday(now))?.city;
    const endpoints = new Set(mine.flatMap((l) => [l.fromCity, l.toCity]));
    const dayTrip = city && !endpoints.has(city) ? cityPoint(city) : undefined;
    if (dayTrip) return inFrame(dayTrip, ref);
  }
  return stopped;
}

/** Show the whole world only while someone is away from the country or on the way there or back. */
export const needsWorldView = (parties: Party[], legs: MapLeg[]) =>
  parties.some((p) => p.status === "before" || p.status === "after" || (p.status === "moving" && legs.some((l) => l.international && p.leg && l.pair === pairOf(p.leg.fromCity, p.leg.toCity))));
