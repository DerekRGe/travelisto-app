/**
 * The whole trip as the route maps draw it (Home hero, the Days page with no day in focus, Destinations, the family
 * journey map): numbered stops only where we sleep, a small dot for every other place we pass through (each once),
 * and the journey as one continuous line in travel order (drives solid, flights dashed and arced).
 *
 * Built from the day files (src/shared/stays.ts: steps, sleepStops, passedThrough, journeyLegs) and the plan's
 * chosen flights, so a family member's plan (which keeps the flights and the days) draws the same journey.
 */
import { useMemo } from "react";
import { locale } from "@/i18n";
import { useContent } from "@/lib/content";
import { fmtDate, fmtRange } from "@/lib/dates";
import { arc, type LngLat } from "@/lib/geo";
import { cityPoint, citySlug, isDecided, tripRouteOf, useCities, type City } from "@/lib/items";
import type { ContentBundle } from "@/shared/schema";
import { journeyLegs, passedThrough, sleepStops, type JourneyFlight, type Stay } from "@/shared/stays";

export interface JourneyPlace {
  slug: string;
  name: string;
  lng: number;
  lat: number;
  /** Set for a place we sleep in: its number on the map (by first night), nights and stays. */
  sleep?: { number: number; nights: number; stays: Stay[] };
  /** Days we are there (a stop, a night or passing through). */
  dates: string[];
}

export interface JourneyPath {
  id: string;
  mode: "drive" | "flight";
  /** [lng, lat]: a drive is a polyline through the places in order, a flight a gentle arc. */
  points: LngLat[];
  /** The places (slugs) it joins, in order: a drive's every stop, a flight's two ends. */
  places: string[];
  /** The day of each leg (places[k] → places[k+1]). */
  dates: string[];
}

export interface TripJourney {
  sleeps: JourneyPlace[];
  passes: JourneyPlace[];
  /** In travel order; consecutive drives are joined into one line. */
  paths: JourneyPath[];
}

const EMPTY: TripJourney = { sleeps: [], passes: [], paths: [] };
const cache = new WeakMap<ContentBundle, WeakMap<City[], TripJourney>>();

/** The chosen flights of the plan (city slugs). */
export function planFlights(content: ContentBundle | undefined): JourneyFlight[] {
  return (content?.transport ?? [])
    .filter((l) => l.kind === "flight" && (!l.status || isDecided(l.status)))
    .map((l) => ({ date: l.date, from: citySlug(l.from_city), to: citySlug(l.to_city) }));
}

export function tripJourney(content: ContentBundle | undefined, cities: City[]): TripJourney {
  if (!content) return EMPTY;
  const hit = cache.get(content)?.get(cities);
  if (hit) return hit;
  const route = tripRouteOf(content);
  const flights = planFlights(content);
  const legs = journeyLegs(route, flights);
  // A flight's far end that isn't one of our cities (Midhaven): from the leg itself when we don't know the city.
  const landing = new Map<string, LngLat>();
  for (const l of content.transport ?? []) {
    if (l.kind !== "flight") continue;
    if (l.to_lat != null && l.to_lng != null) landing.set(citySlug(l.to_city), [l.to_lng, l.to_lat]);
    if (l.from_lat != null && l.from_lng != null) landing.set(citySlug(l.from_city), [l.from_lng, l.from_lat]);
  }
  const pointOf = (slug: string): { name: string; pt: LngLat } | undefined => {
    const c = cityPoint(cities, slug);
    if (c) return c;
    const pt = landing.get(slug);
    return pt ? { name: slug.charAt(0).toUpperCase() + slug.slice(1), pt } : undefined;
  };

  const place = (slug: string, dates: string[], sleep?: JourneyPlace["sleep"]): JourneyPlace[] => {
    const p = pointOf(slug);
    return p ? [{ slug, name: p.name, lng: p.pt[0], lat: p.pt[1], dates, ...(sleep ? { sleep } : {}) }] : [];
  };
  const visits = new Map(route.visits.map((v) => [v.city, v]));
  const sleeps = sleepStops(route).flatMap((s) => place(s.city, visits.get(s.city)?.dates ?? [], { number: s.number, nights: s.nights, stays: s.stays }));
  const passes = passedThrough(route).flatMap((v) => place(v.city, v.dates));
  // Places the journey touches that aren't on the day files (where a flight lands), in travel order.
  const known = new Set([...sleeps, ...passes].map((p) => p.slug));
  for (const l of legs)
    for (const slug of [l.from, l.to])
      if (!known.has(slug)) {
        known.add(slug);
        passes.push(...place(slug, [l.date]));
      }

  const paths: JourneyPath[] = [];
  for (const l of legs) {
    const a = pointOf(l.from)?.pt;
    const b = pointOf(l.to)?.pt;
    if (!a || !b) continue;
    const last = paths.at(-1);
    if (l.mode === "drive" && last?.mode === "drive" && last.places.at(-1) === l.from) {
      last.points.push(b);
      last.places.push(l.to);
      last.dates.push(l.date);
    } else if (l.mode === "drive") paths.push({ id: `drive-${paths.length}`, mode: "drive", points: [a, b], places: [l.from, l.to], dates: [l.date] });
    else paths.push({ id: `flight-${paths.length}`, mode: "flight", points: arc(a, b, 0.12, 40), places: [l.from, l.to], dates: [l.date] });
  }
  const out = { sleeps, passes, paths };
  if (!cache.has(content)) cache.set(content, new WeakMap());
  cache.get(content)!.set(cities, out);
  return out;
}

/**
 * A sleep stop's dates, short: one stay as check-in–check-out ("10–12 Feb"), several by the night each starts
 * ("16 and 12 Feb").
 */
export function sleepDates(stays: readonly Stay[]): string {
  if (stays.length === 1) return fmtRange(stays[0].checkIn, stays[0].checkOut);
  return dayList(stays.map((s) => s.checkIn));
}

/** Days as a short list: "17 and 12 Feb", "30 Jan and 2 Feb", "10 Feb". */
export function dayList(dates: readonly string[]): string {
  if (!dates.length) return "";
  const month = (iso: string) => iso.slice(0, 7);
  const sameMonth = dates.every((d) => month(d) === month(dates[0]));
  const days = dates.map((d, i) => (sameMonth && i < dates.length - 1 ? String(Number(d.slice(8, 10))) : fmtDate(d)));
  return new Intl.ListFormat(locale(), { style: "long", type: "conjunction" }).format(days);
}

/** The trip's journey for the signed-in person's plan (a family member's plan draws the same journey). */
export function useTripJourney(): TripJourney {
  const { data } = useContent();
  const cities = useCities();
  return useMemo(() => tripJourney(data, cities), [data, cities]);
}
