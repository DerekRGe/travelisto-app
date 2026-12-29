/**
 * Which stops the evening wrap-up asks about (post-trip U9): only the ones whose time has come. A timed stop counts
 * once its start time has passed; an untimed one once a later timed stop has passed; a stop someone already marked
 * always shows (so its Undo stays reachable). An earlier day: every stop.
 *
 *   passedStops(needs.markable, { date, today, minutes: tripMinutes(now) })
 *   dayIsOver(needs.markable, minutes)   // the last timed stop has started: Home may offer the wrap-up
 */
import { splitStopTitle } from "@/components/itinerary/Timeline";
import { withoutOptionalMark } from "@/shared/stops";

interface Markable {
  stop: { time?: string | null };
  outcome?: unknown;
}

/** "09:30" (or "09:30–10:30") → 570. Undefined when there's no clock time. */
export function startMinutes(time?: string | null): number | undefined {
  const m = time?.match(/(\d{1,2}):(\d{2})/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : undefined;
}

/** A stop's start in minutes after the trip's midnight (lib/stop-clock.ts useStopMinutes); the written clock when left out. */
type MinutesOf<P extends Markable> = (stop: P["stop"]) => number | undefined;

export function passedStops<P extends Markable>(stops: readonly P[], { date, today, minutes, minutesOf }: { date: string; today: string; minutes: number; minutesOf?: MinutesOf<P> }): P[] {
  if (date < today) return [...stops];
  if (date > today) return stops.filter((s) => s.outcome);
  const startOf = (s: P) => (minutesOf ? minutesOf(s.stop) : startMinutes(s.stop.time));
  let last = -1;
  stops.forEach((s, i) => {
    const at = startOf(s);
    if (at !== undefined && at <= minutes) last = i;
  });
  return stops.filter((s, i) => {
    if (s.outcome) return true;
    const at = startOf(s);
    return at !== undefined ? at <= minutes : i < last;
  });
}

/** True once the day's last timed stop has started (false when no stop has a time). */
export function dayIsOver<P extends Markable>(stops: readonly P[], minutes: number, minutesOf?: MinutesOf<P>): boolean {
  const times = stops.map((s) => (minutesOf ? minutesOf(s.stop) : startMinutes(s.stop.time))).filter((x): x is number => x !== undefined);
  return times.length > 0 && Math.max(...times) <= minutes;
}

/**
 * A stop's title split for a narrow row: the name alone, and the bracketed note ("booked: entry 09:31-10:30" →
 * "entry 09:31-10:30") as a small second line. The Chinese stays out (it's on the stop's own sheet).
 */
export const wrapUpName = (title: string): { name: string; note?: string } => splitStopTitle(withoutOptionalMark(title));
