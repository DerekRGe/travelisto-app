/** Shared bits for the itinerary and day pages. */
import { BedDouble, Binoculars, Car, Coffee, FerrisWheel, MapPin, ShoppingBag, Sparkles, Ticket, Utensils, type LucideIcon } from "lucide-react";
import type { ContentBundle, Day, Experience, Restaurant, TransportLeg } from "@/shared/schema";
type DayStop = Day["stops"][number];
import type { PeopleApi } from "@/lib/people";
import { citySlug, isBooked, isDecided } from "@/lib/items";
import { t } from "@/i18n";
import type { AddedStopKind } from "@/shared/stop-edits";

export const STOP_ICON: Record<NonNullable<DayStop["kind"]>, LucideIcon> = {
  sight: Binoculars,
  meal: Utensils,
  transport: Car,
  hotel: BedDouble,
  shopping: ShoppingBag,
  show: Ticket,
  // Anything there is to do: a class, a ride, a boat. Nothing that says one sport.
  activity: FerrisWheel,
  free: Coffee,
};
export const stopIcon = (k?: DayStop["kind"]) => (k && STOP_ICON[k]) || Sparkles;
/** A kind as a typed-in stop shows it: "free" is free time in the plan, and "Other" on a stop someone named. */
export const addedKindIcon = (k: AddedStopKind): LucideIcon => (k === "free" ? MapPin : STOP_ICON[k]);

export interface BookItem {
  id: string;
  kind: "experience" | "restaurant";
  name_en: string;
  name_local?: string;
  status: Experience["status"];
  book_by?: string;
  booking_opens?: string;
  provider?: string;
  price?: string;
  time?: string;
  reported: boolean;
}

/** Experiences and restaurants that need booking on `date` (by their date, or referenced by that day's stops). */
export function bookAheadFor(data: ContentBundle | undefined, date: string, refs: string[], people: PeopleApi): BookItem[] {
  if (!data) return [];
  const out: BookItem[] = [];
  const want = (x: { id: string; date?: string; status: string; needs_booking?: string }) =>
    x.needs_booking === "yes" && x.status !== "rejected" && (x.date === date || refs.includes(x.id));
  const cityOk = (c: string) => !!citySlug(c);
  for (const e of data.experiences as Experience[])
    if (want(e) && cityOk(e.city))
      out.push({ id: e.id, kind: "experience", name_en: e.name_en, name_local: e.name_local, status: e.status, book_by: e.book_by, booking_opens: e.booking_opens, provider: e.provider, price: e.price_local_pp, time: e.start_time, reported: people.bookingsFor(e.id).length > 0 });
  for (const r of data.restaurants as Restaurant[])
    if (want(r) && cityOk(r.city))
      out.push({ id: r.id, kind: "restaurant", name_en: r.name_en, name_local: r.name_local, status: r.status, book_by: r.book_by, price: r.price_local_pp, reported: people.bookingsFor(r.id).length > 0 });
  return out;
}

/** Still needs someone to book it. */
export const stillOpen = (b: BookItem) => !isBooked(b.status) && !b.reported;

export const legsOn = (data: ContentBundle | undefined, date: string): TransportLeg[] =>
  (data?.transport ?? [])
    .filter((l) => (l.date === date || l.arrive_date === date) && l.status !== "rejected")
    .sort((a, b) => (a.depart_time ?? "99").localeCompare(b.depart_time ?? "99"));

/**
 * The day's main inter-city move on the chosen path (e.g. "HSR to Westfield 13:00"),
 * or undefined on a stay-put day. Same-city transfers and undecided options are ignored.
 */
export function travelLeg(data: ContentBundle | undefined, date: string): TransportLeg | undefined {
  return (data?.transport ?? [])
    .filter((l) => l.date === date && l.from_city !== l.to_city && isDecided(l.status))
    .sort((a, b) => (a.travelers === "all" ? -1 : 0) - (b.travelers === "all" ? -1 : 0) || (a.depart_time ?? "99").localeCompare(b.depart_time ?? "99"))[0];
}
/** "Fly", "HSR", "Train"… for the day card's "Fly to Westfield" line. */
export const travelWord = (l: TransportLeg) => t.itinerary.travelWords[l.kind] ?? t.itinerary.travelOther;
