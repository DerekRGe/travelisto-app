/**
 * A day's stops on the trip's own clock. A stop on a journey is written in the clock of the place it happens ("07:15" is
 * the departure city's 07:15, "12:15" the connecting city's), so comparing that number with the trip's clock puts a
 * traveler far away hours ahead or behind. This places such a stop by its own moment and says it as minutes after the
 * trip's midnight on the stop's day: below 0 when it happens the evening before, past 1440 when it happens the next day.
 *
 *   const minutesOf = useStopMinutes(today);
 *   nowNext(plan.stops, { minutes: tripMinutes(now), me, minutesOf });
 */
import { useMemo } from "react";
import { useAirports } from "@/lib/airports";
import { useContent } from "@/lib/content";
import { useJourneyTimes } from "@/lib/journey-zones";
import { tripMinutes, tripToday } from "@/shared/deadline";
import { type JourneyEnd, type JourneyTimes, stopEnd } from "@/shared/journey-times";
import type { TransportLeg } from "@/shared/schema";
import { timeMinutes } from "@/shared/stop-edits";
import { tripSettings } from "@/shared/trip-settings";

type Timed = { time?: string | null; ref?: string | null };

const CLOCK = /^\d{2}:\d{2}$/;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The stops of `yesterday`'s plan whose moment falls on the next trip day (a take-off far to the west, after the trip's
 * midnight), as copies marked with the day and place they come from, and the minutes of each on that next day. A dropped or
 * moved-away stop, and a stop that is not a journey's (its written clock is the trip's), stay where they are.
 */
export function carriedStops<P extends { stop: Timed; dropped?: unknown; movedOut?: unknown }>(
  yesterday: string,
  stops: readonly P[],
  minutesOf: (stop: P["stop"]) => number | undefined,
): { stops: (P & { from: { date: string; index: number } })[]; minutes: Map<P["stop"], number> } {
  const minutes = new Map<P["stop"], number>();
  const out: (P & { from: { date: string; index: number } })[] = [];
  stops.forEach((p, index) => {
    if (p.dropped || p.movedOut || !p.stop.ref) return;
    const m = minutesOf(p.stop);
    if (m === undefined || m < 1440 || m >= 2880) return;
    const stop = { ...p.stop };
    minutes.set(stop, m - 1440);
    out.push({ ...p, stop, from: { date: yesterday, index } });
  });
  return { stops: out, minutes };
}

/**
 * Today's stops with the carried ones slotted in by their time: each goes before the first of today's timed stops that
 * starts after it, so the list stays in time order and "now" is the stop that really started last. Today's own order holds.
 */
export function withCarried<P>(today: readonly P[], carried: readonly P[], minutesOf: (p: P) => number | undefined): P[] {
  const out = [...today];
  for (const c of carried) {
    const m = minutesOf(c) ?? 0;
    const at = out.findIndex((p) => !carried.includes(p) && (minutesOf(p) ?? -Infinity) > m);
    out.splice(at < 0 ? out.length : at, 0, c);
  }
  return out;
}
const DAY_MS = 86_400_000;

/**
 * Pure form of useStopMinutes: `timesOf` gives a leg's journey times (lib/journey-zones.ts useJourneyTimes). The minutes are
 * the trip's wall clock at the stop's moment (as tripMinutes reads "now", so a clock change that night does not shift it),
 * plus 1440 for each trip day after `date`. `date` not a date (a document's address): every stop keeps its written clock.
 */
export function stopMinutesOn(date: string, legs: ReadonlyMap<string, TransportLeg>, timesOf: (leg: TransportLeg) => JourneyTimes | undefined): (stop: Timed) => number | undefined {
  const isDate = DATE.test(date);
  return (stop) => {
    const written = timeMinutes(stop.time ?? undefined);
    const leg = stop.ref ? legs.get(stop.ref) : undefined;
    if (!isDate || !leg || !stop.time || !CLOCK.test(stop.time)) return written;
    const end = stopEnd(date, stop.time, timesOf(leg));
    if (end?.at === undefined) return written;
    const days = Math.round((Date.parse(`${tripToday(end.at)}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / DAY_MS);
    return tripMinutes(end.at) + days * 1440;
  };
}

export function useStopMinutes(date: string): (stop: Timed) => number | undefined {
  const { data } = useContent();
  const timesOf = useJourneyTimes();
  return useMemo(() => stopMinutesOn(date, new Map((data?.transport ?? []).map((l) => [l.id, l])), timesOf), [date, data, timesOf]);
}

/** Where and when a journey stop happens when that is not the trip's own zone: its moment, its zone and the place to name. */
export interface StopElsewhere {
  at: number;
  zone: string;
  /** A city slug (the leg's own ends) or a city name (a connection, from the airport table), else the airport code. */
  place: string;
}

/** A day's journey stops that happen in another zone, for a card to say "07:15 in <place>" and the trip's own time beside it. */
export function useStopElsewhere(date: string): (stop: Timed) => StopElsewhere | undefined {
  const { data } = useContent();
  const timesOf = useJourneyTimes();
  const airports = useAirports(useMemo(() => (data?.transport ?? []).some((l) => l.kind === "flight"), [data]));
  return useMemo(() => {
    const legs = new Map((data?.transport ?? []).map((l) => [l.id, l]));
    const zone = tripSettings().timeZone;
    return (stop) => {
      const leg = stop.ref ? legs.get(stop.ref) : undefined;
      const end: JourneyEnd | undefined = DATE.test(date) && leg && stop.time && CLOCK.test(stop.time) ? stopEnd(date, stop.time, timesOf(leg)) : undefined;
      if (end?.at === undefined || !end.zone || end.zone === zone) return undefined;
      const place = end.city ?? (end.code ? (airports?.(end.code)?.city ?? end.code) : undefined);
      return place ? { at: end.at, zone: end.zone, place } : undefined;
    };
  }, [date, data, timesOf, airports]);
}
