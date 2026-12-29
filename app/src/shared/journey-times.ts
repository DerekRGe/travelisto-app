/**
 * A journey's flights (or trains) one by one, each end with its own local date, its time zone and the exact moment: the
 * one source of a journey's timing for the day and transport details (issue 77) and the calendar (issue 98).
 *
 *   const zoneAt: ZoneAt = ({ code, city }) => zones[code ?? ""] ?? cityZones[city ?? ""];
 *   journeyTimes(leg, zoneAt);
 *   // { timed: true, flights: [{ number: "TT101", minutes: 330,
 *   //     from: { code: "FAR", time: "07:15", date: "2027-01-15", days: 0, zone: "America/Chicago", at: 1800018900000 },
 *   //     to:   { code: "TST", time: "10:45", date: "2027-01-15", days: 0, zone: "America/Los_Angeles",   at: 1800038700000 } }] }
 *
 * A plan time has no zone: a take-off is local to the airport it leaves, a landing to the airport it reaches. Which DAY
 * each is on comes from, in order:
 *   1. what the booking says: a day offset written in `segments` ("18:20+1", "12:15 +0", shared/segments.ts), the leg's
 *      `date` for its first take-off, and its `arrive_date` for its last landing;
 *   2. the zones: a landing is the first time that clock shows at the arrival airport after the take-off, and a
 *      connection leaves at the first time its clock shows after the landing before it. That is exact for any flight and
 *      any wait shorter than a day, across the date line either way;
 *   3. with no zone to go by, the order of the clocks (a landing earlier than its take-off is the next day), marked
 *      `guessed`: right within one zone, sometimes wrong across several.
 * An end has its moment (`at`) only when its day is not a guess and its zone is known. A flight has `minutes` only when both
 * ends do and it lands after it leaves. `timed` says every flight does and they run forward: only then may a screen draw
 * the journey on a clock or state how long it takes. Otherwise it keeps the local times and says the duration is not known.
 *
 * Pure, with no node or browser imports: the caller says how to find a zone (the app: lib/journey-zones.ts).
 */
import { addDays, zonedTimeToUtc } from "./deadline";
import type { TransportLeg } from "./schema";
import { parseSegments } from "./segments";

/** One end of a flight: where, and when by the clock there. */
export interface JourneyEnd {
  /** The airport or station code, when the plan gives one (a segment's, or the "(ABC)" closing the place's name). */
  code?: string;
  /** The leg's own city, for its first take-off and its last landing. */
  city?: string;
  terminal?: string;
  /** "07:15", local to this end. Missing when the plan has no time for it. */
  time?: string;
  /** The local date there (ISO). Missing only when there is no time. */
  date?: string;
  /** Days from the leg's date to `date` (1 = the day after, -1 = the day before). */
  days: number;
  /** The day is a guess from the order of the clocks (no written day, no zone to work it out from). */
  guessed?: true;
  /** The IANA zone of this end, when known. */
  zone?: string;
  /** The exact moment (ms since the epoch), when the day is known and so is the zone. */
  at?: number;
}

export interface JourneyFlight {
  /** The flight or train number, when the plan gives one. */
  number?: string;
  from: JourneyEnd;
  to: JourneyEnd;
  /** Minutes from take-off to landing. Missing when either moment is, or the landing is not after the take-off. */
  minutes?: number;
}

export interface JourneyTimes {
  flights: JourneyFlight[];
  /** Every flight has both moments, each lands after it leaves, and none leaves before the one before it has landed. */
  timed: boolean;
  /** Not timed YET: the caller is still loading zones (lib/journey-zones.ts). A screen waits instead of saying the length is not known. */
  pending?: true;
}

/** How the caller finds an end's zone: by its code, by the leg's city, or not at all. */
export type ZoneAt = (end: { code?: string; city?: string }) => string | undefined;

export type JourneyLeg = Pick<TransportLeg, "date" | "from_city" | "to_city"> &
  Partial<Pick<TransportLeg, "arrive_date" | "depart_time" | "arrive_time" | "from_place" | "to_place" | "number" | "segments">>;

/** "Test Airport (TST)" -> "TST": the code that closes a place's name. */
export const placeCode = (name: string | undefined): string | undefined => name?.match(/\(([A-Z0-9]{3})\)\s*$/)?.[1];

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY_MS = 86_400_000;

/** A local date and time in a zone as a moment, or undefined when any of the three cannot be read. */
function momentOf(date: string, time: string, zone: string): number | undefined {
  try {
    const at = Date.parse(zonedTimeToUtc(date, time, zone));
    return Number.isNaN(at) ? undefined : at;
  } catch {
    return undefined;
  }
}

/** The first local date, near `near`, on which `time` in `zone` comes after the moment `after` (or not before it, with `orAt`). */
function firstDateAfter(after: number, time: string, zone: string, near: string, orAt = false): string | undefined {
  for (const k of [-1, 0, 1, 2]) {
    const date = addDays(near, k);
    const at = momentOf(date, time, zone);
    if (at !== undefined && (orAt ? at >= after : at > after)) return date;
  }
  return undefined;
}

const daysFrom = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

/** One flight as the plan writes it, before its days are settled. */
interface RawFlight {
  number?: string;
  from: { code?: string; city?: string; terminal?: string; time?: string; days?: number };
  to: { code?: string; city?: string; terminal?: string; time?: string; days?: number; date?: string };
  /** The parser's guess from the clocks, for an end with nothing better. */
  guess: { departDays: number; arriveDays: number };
}

function rawFlights(leg: JourneyLeg): RawFlight[] | undefined {
  const segs = parseSegments(leg.segments);
  if (segs) {
    return segs.map((s, i) => {
      const last = i === segs.length - 1;
      return {
        number: s.number,
        from: { code: s.from, ...(i === 0 ? { city: leg.from_city } : {}), terminal: s.fromTerminal, time: s.depart, ...(s.departExplicit ? { days: s.departDays } : i === 0 ? { days: 0 } : {}) },
        to: { code: s.to, ...(last ? { city: leg.to_city } : {}), terminal: s.toTerminal, time: s.arrive, ...(s.arriveExplicit ? { days: s.arriveDays } : last && leg.arrive_date ? { date: leg.arrive_date } : {}) },
        guess: { departDays: s.departDays, arriveDays: s.arriveDays },
      };
    });
  }
  const depart = leg.depart_time && CLOCK.test(leg.depart_time) ? leg.depart_time : undefined;
  const arrive = leg.arrive_time && CLOCK.test(leg.arrive_time) ? leg.arrive_time : undefined;
  if (!depart && !arrive) return undefined;
  const sameDayByTheRow = leg.arrive_date ? daysFrom(leg.date, leg.arrive_date) : 0;
  return [
    {
      ...(leg.number && leg.number.length <= 8 ? { number: leg.number } : {}),
      from: { code: placeCode(leg.from_place), city: leg.from_city, time: depart, days: 0 },
      to: { code: placeCode(leg.to_place), city: leg.to_city, time: arrive, ...(leg.arrive_date ? { date: leg.arrive_date } : {}) },
      // A row with no `arrive_date` says it lands the day it leaves (data/README.md): the fallback when no zone can say otherwise.
      guess: { departDays: 0, arriveDays: sameDayByTheRow },
    },
  ];
}

/**
 * The leg's flights with their dates, zones and moments, or undefined when the plan has no time for it at all.
 * `zoneAt` is asked for each end by its code and (the leg's first and last end) its city.
 */
export function journeyTimes(leg: JourneyLeg, zoneAt: ZoneAt): JourneyTimes | undefined {
  const raw = rawFlights(leg);
  if (!raw) return undefined;
  const flights: JourneyFlight[] = [];
  let before: JourneyEnd | undefined;
  for (const r of raw) {
    const fromZone = zoneAt({ code: r.from.code, city: r.from.city });
    const toZone = zoneAt({ code: r.to.code, city: r.to.city });

    // The take-off: the day written, else the first time its clock shows after the landing before it, else the clocks' order.
    let fromDate: string;
    let fromGuessed = false;
    if (r.from.days !== undefined) fromDate = addDays(leg.date, r.from.days);
    else {
      const worked = before?.at !== undefined && before.date && fromZone && r.from.time ? firstDateAfter(before.at, r.from.time, fromZone, before.date, true) : undefined;
      fromDate = worked ?? addDays(leg.date, r.guess.departDays);
      fromGuessed = !worked;
    }
    const fromAt = !fromGuessed && fromZone && r.from.time ? momentOf(fromDate, r.from.time, fromZone) : undefined;
    const from: JourneyEnd = {
      ...(r.from.code ? { code: r.from.code } : {}),
      ...(r.from.city ? { city: r.from.city } : {}),
      ...(r.from.terminal ? { terminal: r.from.terminal } : {}),
      ...(r.from.time ? { time: r.from.time, date: fromDate } : {}),
      days: daysFrom(leg.date, fromDate),
      ...(fromGuessed ? { guessed: true as const } : {}),
      ...(fromZone ? { zone: fromZone } : {}),
      ...(fromAt !== undefined ? { at: fromAt } : {}),
    };

    // The landing: the day written, else the first time its clock shows there after the take-off, else the clocks' order.
    let toDate: string;
    let toGuessed = false;
    if (r.to.days !== undefined) toDate = addDays(leg.date, r.to.days);
    else if (r.to.date) toDate = r.to.date;
    else {
      const worked = fromAt !== undefined && toZone && r.to.time ? firstDateAfter(fromAt, r.to.time, toZone, fromDate) : undefined;
      toDate = worked ?? addDays(leg.date, r.guess.arriveDays);
      toGuessed = !worked;
    }
    const toAt = !toGuessed && toZone && r.to.time ? momentOf(toDate, r.to.time, toZone) : undefined;
    const to: JourneyEnd = {
      ...(r.to.code ? { code: r.to.code } : {}),
      ...(r.to.city ? { city: r.to.city } : {}),
      ...(r.to.terminal ? { terminal: r.to.terminal } : {}),
      ...(r.to.time ? { time: r.to.time, date: toDate } : {}),
      days: daysFrom(leg.date, toDate),
      ...(toGuessed ? { guessed: true as const } : {}),
      ...(toZone ? { zone: toZone } : {}),
      ...(toAt !== undefined ? { at: toAt } : {}),
    };

    const minutes = fromAt !== undefined && toAt !== undefined && toAt > fromAt ? Math.round((toAt - fromAt) / 60_000) : undefined;
    flights.push({ ...(r.number ? { number: r.number } : {}), from, to, ...(minutes !== undefined ? { minutes } : {}) });
    before = to;
  }
  const timed = flights.every((f, i) => f.minutes !== undefined && (i === 0 || (f.from.at as number) >= (flights[i - 1].to.at as number)));
  return { flights, timed };
}

/**
 * The end of a journey a day's stop stands for, found by its clock: any take-off or landing of any of the journey's flights,
 * the connections included ("12:15 land in the connecting city" is that city's 12:15, not the trip's). Only an end whose day
 * and zone are known counts; when two ends share the clock, the one on the stop's own day wins. Undefined when none matches.
 */
export function stopEnd(day: string, time: string, times: JourneyTimes | undefined): JourneyEnd | undefined {
  const ends = (times?.flights ?? []).flatMap((f) => [f.from, f.to]).filter((e) => e.time === time && e.zone && e.date && !e.guessed && e.at !== undefined);
  return ends.find((e) => e.date === day) ?? ends[0];
}

/** Minutes on the ground between two flights of one journey, when both moments are known and the second leaves after the first lands. */
export function layoverMinutes(a: JourneyFlight, b: JourneyFlight): number | undefined {
  if (a.to.at === undefined || b.from.at === undefined || b.from.at < a.to.at) return undefined;
  return Math.round((b.from.at - a.to.at) / 60_000);
}

/** "5h30", "45m", "2h": minutes in the short form the journey card already uses (shared/segments.ts layover). */
export function durationText(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? `${h}h${m ? String(m).padStart(2, "0") : ""}` : `${m}m`;
}

/** A moment as the local date and 24-hour time in `zone`: what a clock on the wall there shows. */
export function wallTime(at: number, zone: string): { date: string; time: string } {
  const p: Record<string, string> = {};
  for (const x of new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(at))) p[x.type] = x.value;
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${String(Number(p.hour) % 24).padStart(2, "0")}:${p.minute}` };
}
