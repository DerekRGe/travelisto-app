/**
 * How long work may wait for the routine before the app says so, and before it stops waiting (roadmap O.10g, docs/development/architecture.md §9
 * "What the routine does, and what the app does without it").
 *
 * An age is counted on the trip's own clock: the instant `since`, as a date and a time of day in the trip's zone, moved on by whole
 * calendar days. A day is the trip's day (23 or 25 hours across a clock change), never a bare 24 hours. "Now" is `shiftNow()`, so the
 * local preview's day switch moves it, and a real deployment's is the real instant.
 *
 *   waitedOver(idea.created_at, WAIT_DAYS.idea)         // an idea more than a day old
 *   waitedOver(booking.updated_at ?? booking.created_at, WAIT_DAYS.booking)
 */
import { addDays, deadlineParts, shiftNow, zonedTimeToUtc } from "./deadline";
import { tripSettings } from "./trip-settings";

/** When each wait is first said out loud. */
export const WAIT_DAYS = {
  /** A new idea nobody has read yet. */
  idea: 1,
  /** A proposal that passed and is not in the draft yet. */
  passed: 3,
  /** A booking made in the app that the plan does not follow yet. */
  booking: 3,
  /** A booking cancelled or replaced that the plan still shows as chosen. */
  cancelled: 3,
  /** A forwarded booking email nobody has read yet. */
  email: 3,
} as const;

/**
 * With no routine run for this many days, a wait ends by itself (worker/routine-waits.ts): a photo request closes as kept, and a
 * hand-added option stops saying "details coming".
 */
export const ROUTINE_TIMEOUT_DAYS = 7;

/** The instant `days` trip days after `since`, at the same time of day on the trip's clock. NaN when `since` is not a time. */
export function afterTripDays(since: string, days: number): number {
  const tz = tripSettings().timeZone;
  if (Number.isNaN(Date.parse(since))) return Number.NaN;
  const { date, time } = deadlineParts(since, tz);
  return Date.parse(zonedTimeToUtc(addDays(date, days), time, tz));
}

/** Has more than `days` trip days passed since `since`? False for a missing or unreadable time. */
export function waitedOver(since: string | null | undefined, days: number, now: number = shiftNow()): boolean {
  if (!since) return false;
  const at = afterTripDays(since, days);
  return Number.isFinite(at) && now > at;
}
