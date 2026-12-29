/**
 * The itinerary's week view (issue 73), as plain data: for each shown day, where each plan item and each person's unavailable hours
 * sit on a shared clock, side by side where they overlap, and the hour range the grid needs. Pure, so it is tested without a screen.
 *
 * - A stop with a clock time is a block from its start to its `end` (an hour when it has none; never drawn shorter than half an
 *   hour, so a short stop stays readable). Stops that overlap sit in lanes side by side.
 * - A stop with no clock time, or only a word ("morning"), goes in the day's "any time" row: the plan did not say when, and the grid
 *   would claim more than it knows.
 * - A person's unavailable hours are blocks of their own, in lanes of their own, so many people at once stay apart. A stop whose hours
 *   overlap a person's lists that person (`away`), so a clash is read from the stop as well as from the block.
 * - Blocks are the signed-in travelers' only: a follower passes none, and so sees none.
 * - The trip is shown a page of days at a time (`pageOf`, `startPage`).
 * - Flights (issue 98) are the one thing drawn from real moments, not the plan's clock: a journey whose flights are all `timed`
 *   (shared/journey-times.ts) is converted to the viewer's chosen zone, one block per flight, split at midnight where it runs
 *   over, with the wait between connecting flights, and replaces the plan's own boxes for that journey (the stops that refer to it
 *   by `ref`). Every other stop, and people's unavailable hours, stay on the plan's clock. A journey that is not `timed` keeps its
 *   stops as they are and says its length is not known.
 */
import { timeMinutes } from "@/shared/stop-edits";
import { type Availability, clockMinutes } from "@/shared/availability";
import { addDays } from "@/shared/deadline";
import { type JourneyTimes, layoverMinutes, wallTime } from "@/shared/journey-times";

/** How long a timed stop with no end is taken to last. */
export const DEFAULT_STOP_MINUTES = 60;
/** The shortest a block is drawn and laid out, so a 10-minute stop still has room for its title. */
export const MIN_BLOCK_MINUTES = 30;
/** The axis always covers at least these hours; it grows to fit anything outside them. */
export const MIN_FROM_HOUR = 8;
export const MIN_TO_HOUR = 20;
const CLOCK = /(\d{1,2}):(\d{2})/;
const DAY_MINUTES = 24 * 60;

export interface CalStopInput {
  time?: string;
  end?: string;
  title: string;
  /** The item the stop is about, if any (the list links to it). */
  ref?: string;
}
export interface AwayRef {
  id: string;
  user_id: string;
  user: string;
}
/** A stop with no clock time: shown in the "any time" row, with the word the plan has ("morning") when it has one. */
export interface AnyTimeStop {
  id: string;
  title: string;
  ref?: string;
  word?: string;
  lengthUnknown?: boolean;
}
/** A stop with a clock time, placed in the grid. */
export interface PlacedStop {
  id: string;
  title: string;
  ref?: string;
  /** "09:30" */
  time: string;
  /** "11:00" when the plan gives an end after the start. */
  end?: string;
  /** Minutes after midnight, as drawn (the end is at least `MIN_BLOCK_MINUTES` after the start). */
  from: number;
  to: number;
  lane: number;
  lanes: number;
  /** Whose hours overlap this stop. */
  away: AwayRef[];
  /** The stop refers to a flight whose length cannot be worked out (a zone unknown, or days that do not run forward). */
  lengthUnknown?: boolean;
}
export interface PlacedAway {
  id: string;
  user_id: string;
  user: string;
  start: string;
  end: string;
  reason: string;
  from: number;
  to: number;
  lane: number;
  lanes: number;
}
/** One flight (or the part of it on this date), on the selected zone's clock. */
export interface PlacedFlight {
  id: string;
  /** The transport leg (the journey) it belongs to, and its place in the journey. */
  legId: string;
  index: number;
  number?: string;
  fromCode?: string;
  toCode?: string;
  zone: string;
  /** Minutes after midnight in this column, as drawn (a piece shorter than `MIN_BLOCK_MINUTES` is drawn that tall). */
  from: number;
  to: number;
  lane: number;
  lanes: number;
  /** Take-off and landing on the selected zone's clock, whatever column this piece is in. */
  startTime: string;
  startDate: string;
  endTime: string;
  endDate: string;
  /** The whole flight's length. */
  minutes: number;
  /** This piece begins before / ends after this column (the flight crosses midnight). */
  continuesFromBefore: boolean;
  continuesAfter: boolean;
}
/** The wait between two connecting flights, or its part on this date. */
export interface PlacedWait {
  id: string;
  legId: string;
  minutes: number;
  from: number;
  to: number;
  /** Only the first piece of a wait that crosses midnight carries its label. */
  first: boolean;
}
export interface CalDay {
  date: string;
  anyTime: AnyTimeStop[];
  stops: PlacedStop[];
  flights: PlacedFlight[];
  waits: PlacedWait[];
  away: PlacedAway[];
  /** How many lanes the day's unavailable hours need side by side (0 when there are none). */
  awayLanes: number;
}
export interface CalRange {
  /** Whole hours: the axis runs from `fromHour`:00 to `toHour`:00. */
  fromHour: number;
  toHour: number;
}
/** The journeys the plan's stops refer to, and the zone the viewer wants flights shown in. `times` is undefined for a leg the plan gives no time for. */
export interface FlightView {
  zone: string;
  journeys: readonly { id: string; times?: JourneyTimes }[];
}
type Piece<T> = Omit<T, "lane" | "lanes">;
/** The flights of a view worked out per date, before they meet the day's other blocks. */
export interface FlightPlan {
  flights: Map<string, Piece<PlacedFlight>[]>;
  waits: Map<string, PlacedWait[]>;
  /** The legs drawn from their moments: the stops that refer to them are left out. */
  hidden: ReadonlySet<string>;
  /** The legs whose stops stay, marked as having no known length. */
  unknown: ReadonlySet<string>;
  /** Every date a block of the plan falls on, in the selected zone. */
  dates: string[];
}
export interface CalPage {
  days: CalDay[];
  range: CalRange;
  /** Minutes after midnight of the earliest block drawn; undefined when the page has none. */
  firstAt?: number;
}

const pad = (n: number) => String(n).padStart(2, "0");
export const clockText = (min: number) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;

/**
 * Puts items that overlap in time into lanes, side by side. Items that touch (one ends as the next starts) do not overlap.
 * A group of items that overlap one another, directly or through a third, shares one lane count, so widths line up.
 */
export function packLanes<T extends { from: number; to: number }>(items: readonly T[]): (T & { lane: number; lanes: number })[] {
  const order = items.map((item, i) => ({ item, i })).sort((a, b) => a.item.from - b.item.from || b.item.to - a.item.to || a.i - b.i);
  const out = new Map<number, T & { lane: number; lanes: number }>();
  let group: { item: T; i: number; lane: number }[] = [];
  let laneEnds: number[] = [];
  let groupEnd = -1;
  const close = () => {
    for (const g of group) out.set(g.i, { ...g.item, lane: g.lane, lanes: laneEnds.length });
    group = [];
    laneEnds = [];
  };
  for (const o of order) {
    if (group.length && o.item.from >= groupEnd) close();
    let lane = laneEnds.findIndex((end) => end <= o.item.from);
    if (lane < 0) lane = laneEnds.length;
    laneEnds[lane] = o.item.to;
    group.push({ ...o, lane });
    groupEnd = Math.max(groupEnd, o.item.to);
  }
  close();
  return items.map((_, i) => out.get(i) as T & { lane: number; lanes: number });
}

/** One day: any-time stops, timed stops in lanes, and who is unavailable when. */
export function calendarDay(date: string, stops: readonly CalStopInput[], blocks: readonly Availability[], plan?: FlightPlan): CalDay {
  const mine = blocks.filter((b) => b.date === date);
  const anyTime: AnyTimeStop[] = [];
  const timed: Omit<PlacedStop, "lane" | "lanes">[] = [];
  stops.forEach((s, i) => {
    const id = `${date}~${i}`;
    if (s.ref && plan?.hidden.has(s.ref)) return;
    const unknown = s.ref !== undefined && plan?.unknown.has(s.ref) ? ({ lengthUnknown: true } as const) : {};
    const clock = s.time?.match(CLOCK);
    if (!clock) {
      const word = timeMinutes(s.time) !== undefined ? s.time : undefined;
      anyTime.push({ id, title: s.title, ref: s.ref, ...(word ? { word } : {}), ...unknown });
      return;
    }
    const start = Math.min(Number(clock[1]) * 60 + Number(clock[2]), DAY_MINUTES - 1);
    const endAt = s.end ? timeMinutes(s.end) : undefined;
    const real = endAt !== undefined && endAt > start ? endAt : start + DEFAULT_STOP_MINUTES;
    const away = mine.filter((b) => clockMinutes(b.start) < real && start < clockMinutes(b.end)).map((b): AwayRef => ({ id: b.id, user_id: b.user_id, user: b.user }));
    timed.push({
      id,
      title: s.title,
      ref: s.ref,
      time: clockText(start),
      ...(endAt !== undefined && endAt > start ? { end: clockText(Math.min(endAt, DAY_MINUTES)) } : {}),
      from: start,
      to: Math.min(Math.max(real, start + MIN_BLOCK_MINUTES), DAY_MINUTES),
      away: dedupe(away),
      ...unknown,
    });
  });
  const away = packLanes(
    mine
      .map((b) => ({ id: b.id, user_id: b.user_id, user: b.user, start: b.start, end: b.end, reason: b.reason, from: clockMinutes(b.start), to: Math.max(clockMinutes(b.end), clockMinutes(b.start) + MIN_BLOCK_MINUTES) }))
      .sort((a, b) => a.from - b.from || a.user.localeCompare(b.user)),
  );
  // Flights share the day's lanes with the plan's boxes, so a flight over a lunch sits beside it and covers nothing.
  const flights = plan?.flights.get(date) ?? [];
  const packed = packLanes<{ stop?: Omit<PlacedStop, "lane" | "lanes">; flight?: Piece<PlacedFlight>; from: number; to: number }>([
    ...timed.map((stop) => ({ stop, from: stop.from, to: stop.to })),
    ...flights.map((flight) => ({ flight, from: flight.from, to: flight.to })),
  ]);
  return {
    date,
    anyTime,
    stops: packed.flatMap((p) => (p.stop ? [{ ...p.stop, lane: p.lane, lanes: p.lanes }] : [])),
    flights: packed.flatMap((p) => (p.flight ? [{ ...p.flight, lane: p.lane, lanes: p.lanes }] : [])),
    waits: plan?.waits.get(date) ?? [],
    away,
    awayLanes: away.reduce((n, a) => Math.max(n, a.lanes), 0),
  };
}

const clockOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** The stretch from one moment to another as one piece per date on `zone`'s clock (a last piece that is empty is left out). */
function splitAt(from: number, to: number, zone: string): { date: string; from: number; to: number; first: boolean; last: boolean }[] {
  const a = wallTime(from, zone);
  const b = wallTime(to, zone);
  const out: { date: string; from: number; to: number; first: boolean; last: boolean }[] = [];
  let date = a.date;
  for (let n = 0; n < 8 && date <= b.date; n++, date = addDays(date, 1)) {
    const first = date === a.date;
    const last = date === b.date;
    const s = first ? clockOf(a.time) : 0;
    let e = last ? clockOf(b.time) : DAY_MINUTES;
    // The hour that comes twice when daylight saving ends: the clock at the end is not after the clock at the start, so the piece is as long as the time that passed.
    if (first && last && e <= s) e = Math.min(DAY_MINUTES, s + Math.round((to - from) / 60_000));
    if (!first && e <= s) continue;
    out.push({ date, from: s, to: e, first, last });
  }
  return out;
}

/**
 * The journeys' flights and waits laid out per date on `view.zone`'s clock. A journey is drawn this way only when it is `timed`;
 * any other keeps its stops and is marked as having no known length. Without a view, nothing changes.
 */
export function flightPlan(view?: FlightView): FlightPlan {
  const plan: FlightPlan = { flights: new Map(), waits: new Map(), hidden: new Set(), unknown: new Set(), dates: [] };
  if (!view) return plan;
  const hidden = plan.hidden as Set<string>;
  const unknown = plan.unknown as Set<string>;
  const dates = new Set<string>();
  const add = <T>(m: Map<string, T[]>, date: string, x: T) => {
    m.set(date, [...(m.get(date) ?? []), x]);
    dates.add(date);
  };
  for (const j of view.journeys) {
    const times = j.times;
    if (!times?.timed) {
      // Zones still loading: the stops stay as they are, without yet saying the length is not known.
      if (!times?.pending) unknown.add(j.id);
      continue;
    }
    hidden.add(j.id);
    times.flights.forEach((f, i) => {
      const next = times.flights[i + 1];
      const start = wallTime(f.from.at as number, view.zone);
      const end = wallTime(f.to.at as number, view.zone);
      for (const p of splitAt(f.from.at as number, f.to.at as number, view.zone)) {
        add(plan.flights, p.date, {
          id: `${j.id}~${i}~${p.date}`,
          legId: j.id,
          index: i,
          ...(f.number ? { number: f.number } : {}),
          ...(f.from.code ? { fromCode: f.from.code } : {}),
          ...(f.to.code ? { toCode: f.to.code } : {}),
          zone: view.zone,
          from: Math.min(p.from, DAY_MINUTES - 1),
          to: Math.min(Math.max(p.to, p.from + MIN_BLOCK_MINUTES), DAY_MINUTES),
          startTime: start.time,
          startDate: start.date,
          endTime: end.time,
          endDate: end.date,
          minutes: f.minutes as number,
          continuesFromBefore: !p.first,
          continuesAfter: !p.last,
        });
      }
      const wait = next ? layoverMinutes(f, next) : undefined;
      if (next && wait) {
        for (const p of splitAt(f.to.at as number, next.from.at as number, view.zone)) {
          add(plan.waits, p.date, { id: `${j.id}~wait${i}~${p.date}`, legId: j.id, minutes: wait, from: Math.min(p.from, DAY_MINUTES - 1), to: Math.min(Math.max(p.to, p.from + 1), DAY_MINUTES), first: p.first });
        }
      }
    });
  }
  plan.dates = [...dates].sort();
  return plan;
}

/** The trip's dates plus any date a converted flight falls on that is not one of them (the day before the first, say), in order. */
export function withFlightDates(tripDates: readonly string[], plan: FlightPlan): string[] {
  const have = new Set(tripDates);
  const extra = plan.dates.filter((d) => !have.has(d));
  return extra.length ? [...tripDates, ...extra].sort() : [...tripDates];
}

/** One entry per person, in the order met. */
const dedupe = (list: AwayRef[]): AwayRef[] => [...new Map(list.map((a) => [a.user_id, a])).values()];

/** The hours the grid covers for these days: 08:00 to 20:00 at least, wider to hold the earliest and latest block. */
export function hourRange(days: readonly CalDay[]): CalRange {
  let lo = MIN_FROM_HOUR * 60;
  let hi = MIN_TO_HOUR * 60;
  for (const d of days)
    for (const b of [...d.stops, ...d.away, ...d.flights, ...d.waits]) {
      lo = Math.min(lo, b.from);
      hi = Math.max(hi, b.to);
    }
  return { fromHour: Math.max(0, Math.floor(lo / 60)), toHour: Math.min(24, Math.ceil(hi / 60)) };
}

/** The days given, laid out on one shared axis. `stopsOf` gives a day's stops as the plan has them now (the group's edits included). */
export function calendarPage(dates: readonly string[], stopsOf: (date: string) => readonly CalStopInput[] | undefined, blocks: readonly Availability[], plan?: FlightPlan): CalPage {
  const days = dates.map((d) => calendarDay(d, stopsOf(d) ?? [], blocks, plan));
  const starts = days.flatMap((d) => [...d.stops, ...d.away, ...d.flights].map((b) => b.from));
  return { days, range: hourRange(days), firstAt: starts.length ? Math.min(...starts) : undefined };
}

/** Where a block sits in the axis, as percentages of its height. */
export function place(b: { from: number; to: number }, range: CalRange): { top: number; height: number } {
  const span = (range.toHour - range.fromHour) * 60;
  return { top: ((b.from - range.fromHour * 60) / span) * 100, height: ((b.to - b.from) / span) * 100 };
}

/** The hour labels down the axis, each with its place as a percentage (the last line closes the grid and has no label). */
export function hourMarks(range: CalRange): { hour: number; label: string; top: number }[] {
  const n = range.toHour - range.fromHour;
  return Array.from({ length: n }, (_, i) => ({ hour: range.fromHour + i, label: `${pad(range.fromHour + i)}:00`, top: (i / n) * 100 }));
}

/** How many days fit side by side: as many as `width` allows with columns of at least `minColumn`, beside a gutter, from 1 to 7. */
export function columnsFor(width: number, gutter: number, minColumn: number): number {
  return Math.max(1, Math.min(7, Math.floor((width - gutter) / minColumn)));
}

/** The page (0-based) that holds the day at `index`, when `perPage` days are shown at a time. */
export const pageOf = (index: number, perPage: number): number => Math.floor(Math.max(0, index) / Math.max(1, perPage));

/** The days on a page. */
export const pageDays = <T>(dates: readonly T[], page: number, perPage: number): T[] => dates.slice(page * perPage, page * perPage + perPage);

/** How many pages the trip takes. */
export const pageCount = (days: number, perPage: number): number => Math.max(1, Math.ceil(days / Math.max(1, perPage)));

/** The page to open on: the one holding today when the trip is under way, else the first. */
export function startPage(dates: readonly string[], today: string, perPage: number): number {
  const i = dates.indexOf(today);
  return i < 0 ? 0 : pageOf(i, perPage);
}
