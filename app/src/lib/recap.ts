/**
 * What actually happened (post-trip A3, F6). The plan says what was meant to happen; only a traveler's Went mark or
 * a check-in says what did (lib/family-presence stopStatus), and only a journal post has real photos. Everything
 * here is pure so the Home recap, the Keepsake and the family Day page agree.
 *
 *   buildRecapDays(days, presence, posts)   // per day: stops that happened, stops that were only planned, the posts
 *   tripNumbers(days, presence, posts, legs) // days, cities, stops went/skipped, photos, posts, km
 *   daysWithoutPosts(days, posts)            // trip days nobody has written about or photographed
 *
 * Nothing in the output carries money, votes, bookings or notes; posts marked travelers-only are the caller's
 * to leave out (`sharedPosts`).
 */
import { distanceKm } from "@/lib/geo";
import { NO_PRESENCE, stopStatus, type StopStatus } from "@/lib/family-presence";
import { journalItemsOf, type FamilyPresence, type JournalPost } from "@/shared/api";
import { stopKeys } from "@/shared/stops";
import type { TransportLeg } from "@/shared/schema";

/** A stop as the day shows it (after the group's edits), with the key presence marks use. */
export interface RecapStop {
  key: string;
  time?: string;
  title: string;
  ref?: string;
  kind?: string;
}
export interface RecapDayInput {
  date: string;
  city: string;
  title: string;
  stops: readonly RecapStop[];
}

export interface HappenedStop {
  stop: RecapStop;
  /** Went: a traveler marked it. Checked in: a traveler said "we're here". Post: a journal post that day is about it. */
  how: "went" | "checkin" | "post";
  /** When it was marked (NaN for "post": the posts carry the time). */
  at: number;
  note: string | null;
  posts: JournalPost[];
}
export interface RecapPhoto {
  id: string;
  post: JournalPost;
}
export interface RecapDay {
  date: string;
  city: string;
  title: string;
  /** In the day's order. */
  happened: HappenedStop[];
  /** Check-ins that name no stop ("We're at the station"). */
  checkIns: { at: number; note: string | null; travelers: string[] }[];
  /** On the plan, with no Went mark and not skipped. Never shown with a photo. */
  planned: RecapStop[];
  /** Posts about this day that aren't on a stop above. */
  posts: JournalPost[];
  /** Every real photo of the day, post by post. */
  photos: RecapPhoto[];
}

/** Getting there and sleeping aren't things to have "gone to": an unmarked flight or hotel isn't listed as missed. */
const isLogistics = (s: Pick<RecapStop, "kind">) => s.kind === "transport" || s.kind === "hotel";

/** The recap's view of a day file's stops, with the key presence marks use (the served key, else its place in the day). */
export function recapDay(day: { date: string; city: string; title: string; stops: readonly { key?: string; time?: string; title: string; ref?: string; kind?: string }[] }): RecapDayInput {
  const keys = stopKeys(day.date, day.stops);
  return { date: day.date, city: day.city, title: day.title, stops: day.stops.map((s, i) => ({ key: s.key ?? keys[i], title: s.title, time: s.time, ref: s.ref, kind: s.kind })) };
}

/** What a stop's day says happened: a mark or check-in, else a post that day about it (unless it was skipped). */
function whatHappened(stop: RecapStop, p: FamilyPresence, linked: ReadonlySet<string>): { how: HappenedStop["how"]; at: number; note: string | null } | "skipped" | null {
  const st: StopStatus = stopStatus(stop, p);
  if (st.kind === "skipped") return "skipped";
  if (st.kind === "went") return { how: "went", at: st.at, note: null };
  if (st.kind === "checkin") return { how: "checkin", at: st.at, note: st.note };
  return stop.ref && linked.has(stop.ref) ? { how: "post", at: Number.NaN, note: null } : null;
}

const linkedOn = (posts: readonly JournalPost[], date: string) => new Set(posts.filter((x) => x.trip_date === date).flatMap((x) => journalItemsOf(x).map((i) => i.id)));

/** A post is "on" the first happened stop it links to; the rest stay in the day's feed. */
export function buildRecapDays(days: readonly RecapDayInput[], presence: FamilyPresence | undefined, posts: readonly JournalPost[]): RecapDay[] {
  const p = presence ?? NO_PRESENCE;
  return days.map((day) => {
    const dayPosts = posts.filter((x) => x.trip_date === day.date).sort((a, b) => a.created_at.localeCompare(b.created_at));
    const happened: HappenedStop[] = [];
    const planned: RecapStop[] = [];
    const linked = linkedOn(posts, day.date);
    for (const stop of day.stops) {
      const h = whatHappened(stop, p, linked);
      if (h === "skipped") continue;
      if (h) happened.push({ stop, ...h, posts: [] });
      else if (!isLogistics(stop)) planned.push(stop);
    }
    const rest: JournalPost[] = [];
    for (const post of dayPosts) {
      const ids = new Set(journalItemsOf(post).map((i) => i.id));
      const on = happened.find((h) => h.stop.ref && ids.has(h.stop.ref));
      if (on) on.posts.push(post);
      else rest.push(post);
    }
    const known = new Set(day.stops.map((s) => s.key));
    const checkIns = p.checkins
      .filter((c) => c.date === day.date && (!c.stop_key || !known.has(c.stop_key)))
      .map((c) => ({ at: Date.parse(c.at), note: c.note, travelers: c.travelers }))
      .filter((c) => Number.isFinite(c.at))
      .sort((a, b) => a.at - b.at);
    return {
      date: day.date,
      city: day.city,
      title: day.title,
      happened,
      checkIns,
      planned,
      posts: rest,
      photos: dayPosts.flatMap((post) => post.photos.map((id) => ({ id, post }))),
    };
  });
}

/** Posts a family member may see, and the ones the Keepsake may print: never travelers-only. */
export const sharedPosts = (posts: readonly JournalPost[] | undefined): JournalPost[] => (posts ?? []).filter((x) => !x.travelers_only);

const inCountry = (lat: number, lng: number) => lat > 18 && lat < 54 && lng > 73 && lng < 135;
const DECIDED = new Set(["chosen", "booked", "confirmed"]);

/** Straight-line km between cities along the legs that were taken inside the trip's country (a flight home is left out). Null when no leg has coordinates. */
export function legKm(legs: readonly Pick<TransportLeg, "status" | "from_lat" | "from_lng" | "to_lat" | "to_lng">[]): number | null {
  let km = 0;
  let any = false;
  for (const l of legs) {
    if (!DECIDED.has(l.status ?? "") || l.from_lat == null || l.from_lng == null || l.to_lat == null || l.to_lng == null) continue;
    if (!inCountry(l.from_lat, l.from_lng) || !inCountry(l.to_lat, l.to_lng)) continue;
    km += distanceKm({ lat: l.from_lat, lng: l.from_lng }, { lat: l.to_lat, lng: l.to_lng });
    any = true;
  }
  return any ? Math.round(km / 10) * 10 : null;
}

export interface TripNumbers {
  days: number;
  cities: number;
  /** Stops a traveler marked Went or checked in at. */
  went: number;
  /** Stops a traveler marked Skipped. */
  skipped: number;
  photos: number;
  posts: number;
  km: number | null;
}

export function tripNumbers(days: readonly RecapDayInput[], presence: FamilyPresence | undefined, posts: readonly JournalPost[], legs: Parameters<typeof legKm>[0] = []): TripNumbers {
  const p = presence ?? NO_PRESENCE;
  const dates = new Set(days.map((d) => d.date));
  let went = 0;
  let skipped = 0;
  for (const day of days) {
    const linked = linkedOn(posts, day.date);
    for (const stop of day.stops) {
      const h = whatHappened(stop, p, linked);
      if (h === "skipped") skipped++;
      else if (h) went++;
    }
  }
  const mine = posts.filter((x) => dates.has(x.trip_date));
  return {
    days: days.length,
    cities: new Set(days.map((d) => d.city).filter((c) => c && c !== "transit")).size,
    went,
    skipped,
    photos: mine.reduce((n, x) => n + x.photos.length, 0),
    posts: mine.length,
    km: legKm(legs),
  };
}

/** Trip days (ascending) with no post at all. `upTo`: ignore days after it (the trip is not over yet). */
export function daysWithoutPosts(days: readonly { date: string }[], posts: readonly Pick<JournalPost, "trip_date">[], upTo?: string): string[] {
  const written = new Set(posts.map((x) => x.trip_date));
  return days
    .map((d) => d.date)
    .filter((d) => !written.has(d) && (!upTo || d <= upTo))
    .sort();
}

/** One city of the trip as it happened: the days filed under it, the stops that happened there and its photos. */
export interface TripChapter {
  city: string;
  from: string;
  to: string;
  days: number;
  /** Happened stops that aren't getting there or sleeping. */
  went: number;
  photos: RecapPhoto[];
}

/**
 * The trip place by place, in the order we first slept there ("transit" days left out). `placeOf(date)` is where that day's
 * night belongs (lib/nights.ts: the run of nights it is in, so a day trip stays in its base city and the flight home in
 * the last one); without it, or for a day it does not know, the day's own city.
 */
export function tripChapters(days: readonly RecapDay[], placeOf: (date: string) => string | undefined = () => undefined): TripChapter[] {
  const byCity = new Map<string, TripChapter>();
  for (const d of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
    const city = placeOf(d.date) ?? d.city;
    if (!city || city === "transit") continue;
    const c = byCity.get(city) ?? { city, from: d.date, to: d.date, days: 0, went: 0, photos: [] };
    c.to = d.date;
    c.days++;
    c.went += d.happened.filter((h) => !isLogistics(h.stop)).length;
    c.photos.push(...d.photos);
    byCity.set(city, c);
  }
  return [...byCity.values()];
}

/** A chapter's cover: the first photo someone described, else the one from the middle of the stay (the first is often the airport). */
export const coverPhoto = (photos: readonly RecapPhoto[]): RecapPhoto | undefined =>
  photos.find((p) => p.post.captions?.[p.id]) ?? photos[Math.floor(photos.length / 2)];

/** Every photo of these posts in trip order (by day, then as they were posted). */
export function photosInOrder(posts: readonly JournalPost[]): RecapPhoto[] {
  return [...posts]
    .sort((a, b) => a.trip_date.localeCompare(b.trip_date) || a.created_at.localeCompare(b.created_at))
    .flatMap((post) => post.photos.map((id) => ({ id, post })));
}

/**
 * Up to `n` photos spread over the whole trip, kept in trip order: the first photo of `n` evenly spaced days when
 * there are enough days, else every day's first, then every day's second, and so on.
 */
export function spreadPhotos(photos: readonly RecapPhoto[], n: number): RecapPhoto[] {
  if (n <= 0) return [];
  const byDay = new Map<string, RecapPhoto[]>();
  for (const p of photos) byDay.set(p.post.trip_date, [...(byDay.get(p.post.trip_date) ?? []), p]);
  const days = [...byDay.keys()].sort();
  if (days.length >= n) {
    const step = days.length / n;
    return Array.from({ length: n }, (_, i) => byDay.get(days[Math.floor(i * step + step / 2)])![0]);
  }
  const picked = new Set<RecapPhoto>();
  const want = Math.min(n, photos.length);
  for (let round = 0; picked.size < want; round++)
    for (const d of days) {
      const p = byDay.get(d)![round];
      if (p && picked.size < want) picked.add(p);
    }
  return photos.filter((p) => picked.has(p));
}
