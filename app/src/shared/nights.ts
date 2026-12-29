/**
 * Where we sleep each night: the one answer every page uses (Home in each phase, Days, a day, the keepsake, a follower's
 * Home, the map) and the route's order is built from (src/shared/stays.ts via withNights). Decided 2026-12-05
 * (docs/decisions.md): a day's `overnight` owns its night; a chosen or booked hotel whose stay covers the night fills in
 * only when the day names none. The day's `city` is where the day is spent, never where we sleep.
 *
 * A decided hotel without a stay of its own (no check_in or no check_out) can still reach the app: a booking reported in the
 * app marks the hotel booked at once (lib/booked.ts), while its dates wait in the draft. Such a hotel fills a night nothing
 * else fills when it is the only one for the day's city (within whichever of its dates it has), never on the plan's last day
 * (the day we leave). A city with two such hotels gets neither: the plan does not say which.
 *
 * Where the plan disagrees with itself (the night names one hotel while another's dates cover it, the night's hotel is
 * booked for other dates, or a stop checks in somewhere else), the night still has one answer and carries the
 * disagreement, so the plan check can warn the owner (nightWarnings, src/shared/plan/build.ts).
 *
 * Pure: the app, the build checks and the tests share it.
 */
import { slugOfCity, type StayDay } from "./stays";

export interface NightHotel {
  id: string;
  city?: string;
  status?: string;
  check_in?: string;
  check_out?: string;
}

export interface NightDay extends StayDay {
  stops?: readonly { ref?: string; refs?: readonly string[] }[];
}

/** How a night and its hotels disagree. */
export type NightConflict =
  /** Another chosen or booked hotel's dates cover this night. */
  | { kind: "dates"; hotel: string }
  /** The night's own hotel is booked for other dates. */
  | { kind: "outside"; hotel: string }
  /** A stop that day checks in at another hotel (not the night's, nor last night's). */
  | { kind: "stop"; hotel: string }
  /** No bed this night, but a chosen or booked hotel in the day's city starts the next day or ended this morning. */
  | { kind: "gap"; hotel: string };

export interface Night {
  date: string;
  /** The hotel id we sleep in; none in flight or when the plan does not say yet. */
  bed?: string;
  /** The bed's city (slug). */
  place?: string;
  inFlight?: boolean;
  /** Where the bed came from: the day's `overnight`, a hotel whose dates cover the night, or the day's city's only decided hotel with no dates. */
  from?: "day" | "dates" | "city";
  /** The day's own city (slug): where the day is spent. */
  dayPlace?: string;
  conflicts: NightConflict[];
}

const DECIDED = new Set(["chosen", "booked", "confirmed"]);
const covers = (h: NightHotel, date: string) => !!h.check_in && !!h.check_out && h.check_in <= date && date < h.check_out;
const dated = (h: NightHotel) => !!h.check_in && !!h.check_out;
/** Within the dates an undated hotel does have (a check_in alone, or a check_out alone). */
const within = (h: NightHotel, date: string) => (!h.check_in || h.check_in <= date) && (!h.check_out || date < h.check_out);
const nextDay = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
};

/** Every day's night, in date order. */
export function tripNights(days: readonly NightDay[], hotels: readonly NightHotel[]): Night[] {
  const byId = new Map(hotels.map((h) => [h.id, h]));
  const decided = hotels.filter((h) => DECIDED.has(h.status ?? ""));
  const out: Night[] = [];
  const sorted = [...days].sort((a, b) => a.date.localeCompare(b.date));
  const lastDate = sorted.at(-1)?.date;
  for (const d of sorted) {
    const dayPlace = slugOfCity(d.city) || undefined;
    const night: Night = { date: d.date, ...(dayPlace ? { dayPlace } : {}), conflicts: [] };
    const inCity = (h: NightHotel) => !!dayPlace && slugOfCity(h.city) === dayPlace;
    if (d.overnight === "in-flight") night.inFlight = true;
    else {
      const named = d.overnight ? byId.get(d.overnight) : undefined;
      let bed = named ?? decided.find((h) => covers(h, d.date));
      let from: Night["from"] = named ? "day" : "dates";
      if (!bed && d.date !== lastDate) {
        // A decided hotel with no stay of its own: the day's city's only one fills in (see the header).
        const undated = decided.filter((h) => !dated(h) && inCity(h) && within(h, d.date));
        if (undated.length === 1) [bed, from] = [undated[0], "city"];
      }
      if (bed) {
        night.bed = bed.id;
        night.from = from;
        const place = slugOfCity(bed.city);
        if (place) night.place = place;
      } else if (d.date !== lastDate) {
        // No bed, while a hotel in this city is decided for the night after or until this morning: its dates are likely a night short.
        const next = nextDay(d.date);
        for (const h of decided) if (dated(h) && inCity(h) && (h.check_in === next || h.check_out === d.date)) night.conflicts.push({ kind: "gap", hotel: h.id });
      }
      if (named) {
        if (named.check_in && named.check_out && !covers(named, d.date)) night.conflicts.push({ kind: "outside", hotel: named.id });
        for (const h of decided) if (h.id !== named.id && covers(h, d.date)) night.conflicts.push({ kind: "dates", hotel: h.id });
      }
    }
    // A stop at a hotel is a check-in (or the morning's check-out from last night's bed).
    const lastBed = out.at(-1)?.bed;
    const seen = new Set<string>();
    for (const s of d.stops ?? [])
      for (const id of [s.ref, ...(s.refs ?? [])])
        if (id && byId.has(id) && id !== night.bed && id !== lastBed && !seen.has(id) && night.bed) {
          seen.add(id);
          night.conflicts.push({ kind: "stop", hotel: id });
        }
    out.push(night);
  }
  return out;
}

/** The days with each night's bed written into `overnight`, for tripRoute (src/shared/stays.ts): the route counts the same nights the pages show. */
export function withNights<D extends StayDay>(days: readonly D[], nights: readonly Night[]): D[] {
  const by = new Map(nights.map((n) => [n.date, n]));
  return days.map((d) => {
    const n = by.get(d.date);
    const overnight = n?.inFlight ? "in-flight" : n?.bed;
    return overnight === d.overnight ? d : { ...d, overnight };
  });
}

/** One run of days under one roof's city: the days we sleep there, and the day after a last night with no bed of its own. */
export interface NightRun {
  /** City slug; for days before any night, the day's own city. */
  place?: string;
  /** 1-based, in the order of the first night in that place (a place slept in twice, apart, keeps its number). None for a run with no night. */
  number?: number;
  dates: string[];
  /** The nights of this run with a bed. */
  nights: number;
  /** The beds of this run, in order, each once. */
  beds: string[];
}

/**
 * The trip as runs of nights in one place, in date order: what Days, City by city, the keepsake, the route strip and a
 * follower's chapters group by. A day with no bed (the flight home, a night not yet planned) stays in the run before it;
 * days before the first night form a run of their own city.
 */
export function nightRuns(nights: readonly Night[]): NightRun[] {
  const runs: NightRun[] = [];
  const numbers = new Map<string, number>();
  for (const n of nights) {
    const last = runs.at(-1);
    const where = n.place;
    if (!where) {
      if (last) last.dates.push(n.date);
      else runs.push({ place: n.dayPlace, dates: [n.date], nights: 0, beds: [] });
      continue;
    }
    if (!numbers.has(where)) numbers.set(where, numbers.size + 1);
    if (last && (last.place === where || last.nights === 0)) {
      // A leading run with no night yet takes the first place we sleep.
      if (last.nights === 0 && last.place !== where) {
        last.place = where;
      }
      last.number = numbers.get(where);
      last.dates.push(n.date);
      last.nights++;
      if (n.bed && !last.beds.includes(n.bed)) last.beds.push(n.bed);
    } else runs.push({ place: where, number: numbers.get(where), dates: [n.date], nights: 1, beds: n.bed ? [n.bed] : [] });
  }
  return runs;
}

/** The places we sleep in, each once, in the order of their first night (the map's numbers). */
export const sleepOrder = (runs: readonly NightRun[]): string[] => [...new Set(runs.flatMap((r) => (r.nights && r.place ? [r.place] : [])))];

/** The plan check's advisory lines for nights that disagree, one per conflict ("itinerary/days/<date>.md: …"). */
export function nightWarnings(nights: readonly Night[], hotelName: (id: string) => string): string[] {
  const out: string[] = [];
  for (const n of nights)
    for (const c of n.conflicts) {
      const bed = n.bed ? `${hotelName(n.bed)} (${n.bed})` : "no hotel";
      const other = `${hotelName(c.hotel)} (${c.hotel})`;
      const msg =
        c.kind === "dates"
          ? `the night is at ${bed}, but ${other} is booked for this night too. Set overnight to the hotel we sleep in, or fix that hotel's check_in and check_out`
          : c.kind === "outside"
            ? `the night is at ${bed}, but its check_in and check_out do not include ${n.date}. Fix the hotel's dates, or set overnight to the right hotel`
            : c.kind === "gap"
              ? `no hotel is set for this night, but ${other}, in the same city, is chosen for the night next to it. If we sleep there tonight, fix its check_in and check_out; if not, set overnight to tonight's hotel (or in-flight)`
              : `a stop checks in at ${other}, but the night is at ${bed}. Set overnight to the hotel we sleep in, or change the stop`;
      out.push(`itinerary/days/${n.date}.md: ${msg}`);
    }
  return out;
}
