/** The trip as chapters for the family view: one per hotel stay, with its lead photo and the journey to the next. */
import { fmtRange } from "@/lib/dates";
import { nightsOf } from "@/lib/nights";
import { citySlug } from "@/lib/items";
import { journalItemsOf, type JournalPost } from "@/shared/api";
import type { ContentBundle, Day, TransportLeg } from "@/shared/schema";
import type { PlanEvent } from "./family-time";

export interface Chapter {
  city: string;
  hotel?: string;
  days: Day[];
}

/**
 * By where we sleep (src/shared/nights.ts, the same runs as Days), so a day trip stays inside its base city, and the
 * flight home inside the last one.
 */
export function tripChapters(data: ContentBundle): Chapter[] {
  const byDate = new Map(data.days.map((d) => [d.date, d]));
  return nightsOf(data).runs.map((r) => ({ city: r.place ?? "transit", hotel: r.beds[0], days: r.dates.flatMap((d) => byDate.get(d) ?? []) }));
}

/** "11–12 Feb", or one date for a one-day stay. */
export const chapterRange = (c: Chapter) => fmtRange(c.days[0].date, c.days.at(-1)!.date);

const itemCity = (data: ContentBundle, id: string) => {
  const city = [...data.experiences, ...data.restaurants, ...data.shopping, ...data.places].find((x) => x.id === id)?.city;
  return city ? citySlug(city) : undefined;
};

/** A day's stops that have a photo, in the day's order. The hotel isn't one of the day's sights. */
export const photoRefs = (data: ContentBundle, day: Day): string[] =>
  day.stops.flatMap((s) => (s.ref && s.kind !== "hotel" && data.images[s.ref] ? [s.ref] : []));

/** The photo to lead with: a sight if there is one, and in `city` if asked (a travel day starts in the last city). */
export function leadRef(data: ContentBundle, days: Day[], city?: string): { ref: string; city?: string } | undefined {
  const stops = days.flatMap((d) => d.stops.filter((s) => s.ref && s.kind !== "hotel" && data.images[s.ref]));
  const here = stops.filter((s) => !city || itemCity(data, s.ref!) === city);
  const lead = here.find((s) => s.kind === "sight") ?? here[0];
  return lead && { ref: lead.ref!, city: itemCity(data, lead.ref!) };
}

/**
 * This day's posts, each in exactly one place: on the first of the day's stops it's about, or in the
 * day's feed. A post belongs to its own trip date, so a place visited on two days keeps them apart.
 */
export function placeDayPosts(posts: JournalPost[], stops: PlanEvent[], date: string): { onStop: Map<PlanEvent, JournalPost[]>; rest: JournalPost[] } {
  const firstStop = new Map<string, PlanEvent>();
  for (const s of stops) if (s.ref && !firstStop.has(s.ref)) firstStop.set(s.ref, s);
  const onStop = new Map<PlanEvent, JournalPost[]>();
  const rest: JournalPost[] = [];
  for (const p of posts) {
    if (p.trip_date !== date) continue;
    // A post about several stops (dinner, then the show) sits on the earliest of them, once: the day reads as one thread.
    const stop = stops.find((s) => s.ref && firstStop.get(s.ref) === s && journalItemsOf(p).some((x) => x.id === s.ref));
    if (stop) onStop.set(stop, [...(onStop.get(stop) ?? []), p]);
    else rest.push(p);
  }
  return { onStop, rest };
}

/** The flight or train that ends one chapter and starts the next. */
export const legBetween = (data: ContentBundle, from: Chapter, to: Chapter): TransportLeg | undefined =>
  data.transport.find((l) => l.date === to.days[0].date && l.from_city === from.city && l.to_city === to.city);
