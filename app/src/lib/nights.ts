/**
 * The app's side of src/shared/nights.ts: each night's bed and place for a plan (the travelers' bundle or a follower's),
 * worked out once per bundle. Every page that says where we sleep, or groups the days by where we sleep, reads it here.
 */
import { useMemo } from "react";
import type { ContentBundle, Hotel } from "@/shared/schema";
import { nightRuns, tripNights, type Night, type NightRun } from "@/shared/nights";
import { useContent } from "./content";

export interface Nights {
  list: Night[];
  byDate: Map<string, Night>;
  runs: NightRun[];
  hotel: (id: string | undefined) => Hotel | undefined;
}

const EMPTY: Nights = { list: [], byDate: new Map(), runs: [], hotel: () => undefined };
const cache = new WeakMap<ContentBundle, Nights>();

export function nightsOf(content: ContentBundle | undefined): Nights {
  if (!content) return EMPTY;
  const hit = cache.get(content);
  if (hit) return hit;
  const hotels = new Map((content.hotels ?? []).map((h) => [h.id, h]));
  const list = tripNights(content.days ?? [], content.hotels ?? []);
  const out: Nights = { list, byDate: new Map(list.map((n) => [n.date, n])), runs: nightRuns(list), hotel: (id) => (id ? hotels.get(id) : undefined) };
  cache.set(content, out);
  return out;
}

/** One night: its hotel (none in flight or not yet planned) and where it is. */
export function nightOf(content: ContentBundle | undefined, date: string): { hotel?: Hotel; inFlight: boolean; place?: string; night?: Night } {
  const n = nightsOf(content);
  const night = n.byDate.get(date);
  return { hotel: n.hotel(night?.bed), inFlight: !!night?.inFlight, place: night?.place, night };
}

export function useNights(): Nights {
  const { data } = useContent();
  return useMemo(() => nightsOf(data), [data]);
}

/** The run of nights a date belongs to. */
export const runOf = (n: Nights, date: string): NightRun | undefined => n.runs.find((r) => r.dates.includes(date));

/** Where a day's night belongs: the place of its run (the flight home with the last place, a day trip with its base). */
export const placeOfDay = (n: Nights, date: string): string | undefined => runOf(n, date)?.place;

/**
 * Where those not travelling spend a night some spend in the air: the day's own place, else its run's, else the trip's
 * first place (a first night only one of us flies, the others already there). Never "transit".
 */
export function stayingPlace(content: ContentBundle | undefined, date: string): string | undefined {
  const n = nightsOf(content);
  const real = (p: string | undefined) => (p && p !== "transit" ? p : undefined);
  return real(n.byDate.get(date)?.dayPlace) ?? real(placeOfDay(n, date)) ?? real(n.runs[0]?.place) ?? n.list.map((x) => real(x.dayPlace)).find(Boolean);
}
