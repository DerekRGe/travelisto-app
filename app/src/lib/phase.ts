/**
 * The trip's phase: the one value that decides which tabs, hubs, search suggestions and Home a person gets.
 *
 *   planning    more than 7 days before the first trip day
 *   final-week  the 7 days before it (1–7 days to go)
 *   trip        from the first trip day until the last traveler is home
 *   after       from the day after that
 *
 * The trip ends on TRIP_END, or later when a chosen or booked leg (a flight home) lands after it: "Trip
 * finished" showed while people were still flying. Pure `phaseFor` for tests and non-React code; `usePhase`
 * reads today from lib/clock.ts (so a test sets the day with the system time) and the legs from the plan.
 */
import { useMemo } from "react";
import type { TransportLeg } from "@/shared/schema";
import { useToday } from "./clock";
import { useContent } from "./content";
import { daysBetween, dayNumber } from "./dates";
import { tripSettings } from "@/shared/trip-settings";
import { isDecided } from "./items";

export type PhaseMode = "planning" | "final-week" | "trip" | "after";

export interface Phase {
  mode: PhaseMode;
  /** On the trip: today's trip day, 1-based from TRIP_START. */
  day?: number;
  /** On the trip: the number of trip days, up to the day the last traveler is home. */
  of?: number;
  /** Before the trip (planning, final-week): whole days until TRIP_START. */
  daysUntil?: number;
  /** After the trip: whole days since the last traveler got home (1 on the first day after). */
  daysSince?: number;
  /** The last day of the trip: TRIP_END or the last leg's arrival, whichever is later. */
  end: string;
}

/** How many days before TRIP_START the final week begins. */
export const FINAL_WEEK_DAYS = 7;

type Leg = Pick<TransportLeg, "date" | "arrive_date" | "status">;

/** The day the last traveler is home: the latest arrival of a chosen or booked leg, never before TRIP_END. */
export function tripEndFor(legs?: readonly Leg[]): string {
  let end = tripSettings().dates.end;
  for (const l of legs ?? []) {
    if (!isDecided(l.status) || l.date < tripSettings().dates.start) continue;
    const arrives = l.arrive_date && l.arrive_date > l.date ? l.arrive_date : l.date;
    if (arrives > end) end = arrives;
  }
  return end;
}

/** The phase on a trip calendar date (YYYY-MM-DD). Pass the plan's legs so a later flight home extends the trip. */
export function phaseFor(today: string, legs?: readonly Leg[]): Phase {
  const end = tripEndFor(legs);
  const until = daysBetween(today, tripSettings().dates.start);
  if (until > FINAL_WEEK_DAYS) return { mode: "planning", daysUntil: until, end };
  if (until > 0) return { mode: "final-week", daysUntil: until, end };
  if (today <= end) return { mode: "trip", day: dayNumber(today), of: dayNumber(end), end };
  return { mode: "after", daysSince: daysBetween(end, today), end };
}

/** The phase now, updated every minute and when the app comes back into view. */
export function usePhase(): Phase {
  const today = useToday();
  const legs = useContent().data?.transport;
  return useMemo(() => phaseFor(today, legs), [today, legs]);
}

/** True once the trip has started (trip or after): bookings default to Booked, Prepare is behind us. */
export const underway = (mode: PhaseMode) => mode === "trip" || mode === "after";
