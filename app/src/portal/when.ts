/**
 * Where a trip is in time, for the trips page: how many days until it starts, under way, or ended. Counted in whole calendar days
 * from the viewer's own date (the portal knows no trip's time zone), so a trip starting tomorrow is one day away whatever the hour.
 */
import type { PortalTripCard } from "@/shared/portal";

export type TripWhen = { kind: "upcoming"; days: number } | { kind: "underway" } | { kind: "ended" };

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const dayNumber = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86_400_000;

/** Today as an ISO date in the viewer's own time zone. */
export function localToday(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** Null when the trip has no dates (or they are not dates). */
export function tripWhen(dates: PortalTripCard["dates"], today: string): TripWhen | null {
  if (!dates || !ISO.test(dates.start) || !ISO.test(dates.end) || !ISO.test(today)) return null;
  const t = dayNumber(today);
  const start = dayNumber(dates.start);
  if (Number.isNaN(start) || Number.isNaN(t)) return null;
  if (t < start) return { kind: "upcoming", days: start - t };
  return t <= dayNumber(dates.end) ? { kind: "underway" } : { kind: "ended" };
}

/** The trip to put first: one under way, else the one that starts soonest. Only trips that can be opened; none when nothing is ahead. */
export function nextTrip(trips: readonly PortalTripCard[], today: string): PortalTripCard | null {
  let best: { trip: PortalTripCard; rank: number } | null = null;
  for (const trip of trips) {
    if (trip.status !== "live") continue;
    const w = tripWhen(trip.dates, today);
    if (!w || w.kind === "ended") continue;
    const rank = w.kind === "underway" ? -1 : w.days;
    if (!best || rank < best.rank) best = { trip, rank };
  }
  return best?.trip ?? null;
}
