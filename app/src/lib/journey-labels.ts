/**
 * Words for a journey's times, so a reader in another zone understands them (issue 77). A time is never converted: it is the
 * clock at its own airport, and it is named with that airport's zone.
 *
 *   endZone(flight.from)            // { short: "CST", title: "Central Standard Time, UTC-6" }, or undefined with no zone known
 *   dayMarkText(1)                  // " (+1d)"; dayMarkText(-1) is " (−1d)"
 *   journeyLine(leg, timesOf(leg))  // { times: "07:15 CST → 10:45 PST", mark: " (+1d)" }
 *
 * The one-line form names the zones only where they matter: a flight with both zones known, or any leg whose two ends are in
 * different zones. With a zone missing nothing is named and nothing is guessed.
 */
import { t } from "@/i18n";
import { daysBetween } from "@/lib/dates";
import type { JourneyEnd, JourneyTimes } from "@/shared/journey-times";
import type { TransportLeg } from "@/shared/schema";
import { zoneLong, zoneOffset, zoneShort } from "./zone-names";

export interface EndZone {
  /** "CST": beside the time. */
  short: string;
  /** "Central Standard Time, UTC-6": for a tooltip and screen readers. */
  title: string;
}

/** The moment to name an end's zone at: the flight's own, else noon on its date (the name only changes with daylight saving). */
const nameAt = (end: JourneyEnd): number => end.at ?? (end.date ? Date.parse(`${end.date}T12:00:00Z`) : Date.now());

export function endZone(end: JourneyEnd): EndZone | undefined {
  if (!end.zone) return undefined;
  const at = nameAt(end);
  return { short: zoneShort(end.zone, at), title: t.transport.zoneTitle(zoneLong(end.zone, at), zoneOffset(end.zone, at)) };
}

/** " (+1d)" for a later day, " (−1d)" for an earlier one, "" for the same day. */
export const dayMarkText = (days: number): string => (days > 0 ? t.transport.nextDay(days) : days < 0 ? t.transport.previousDay(-days) : "");

type LineLeg = Pick<TransportLeg, "kind" | "date" | "depart_time" | "arrive_time" | "arrive_date">;

/** A leg's "07:15 → 10:45" (zones named where they matter) and its day mark, from the journey's times when there are some. */
export function journeyLine(leg: LineLeg, times?: JourneyTimes): { times?: string; mark: string } {
  const first = times?.flights[0]?.from;
  const last = times?.flights.at(-1)?.to;
  const depart = first?.time ?? leg.depart_time;
  const arrive = last?.time ?? leg.arrive_time;
  const named = !!first?.zone && !!last?.zone && (leg.kind === "flight" || first.zone !== last.zone);
  const from = first && named ? endZone(first) : undefined;
  const to = last && named ? endZone(last) : undefined;
  const text = depart && arrive ? `${depart}${from ? ` ${from.short}` : ""} → ${arrive}${to ? ` ${to.short}` : ""}` : depart || arrive || undefined;
  const days = last?.time ? last.days : leg.arrive_date && leg.arrive_date !== leg.date ? Math.max(1, daysBetween(leg.date, leg.arrive_date)) : 0;
  return { ...(text ? { times: text } : {}), mark: depart && arrive ? dayMarkText(days) : "" };
}
