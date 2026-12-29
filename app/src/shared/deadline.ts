import { devToday } from "./dev-clock";
import { tripSettings } from "./trip-settings";

/**
 * Free-cancellation deadlines (remediation M10). A booking may know its exact cutoff ("before
 * 18:00 on 2026-11-07, trip time"): then it's stored as the UTC instant `cancel_at` plus the
 * IANA zone `cancel_tz` it was given in, and `cancel_by` keeps the local date. When only the date
 * is known, `cancel_by` alone is a date-only deadline, shown as such: we never invent a time.
 * Shared by the worker (which computes `cancel_at`) and the app (which shows and compares it).
 *
 *   zonedTimeToUtc("2027-02-07", "18:00", "Europe/Lisbon")   // "2027-02-07T05:00:00.000Z"
 *   cancelDeadline(booking, Date.now())                         // { open, exact, daysLeft, … }
 */

export interface CancelFields {
  /** ISO date: last day to cancel for free (the cutoff's local date when the time is known) */
  cancel_by?: string | null;
  /** ISO instant (UTC) of the exact cutoff, when known */
  cancel_at?: string | null;
  /** IANA time zone the cutoff was given in, e.g. "Europe/Lisbon" */
  cancel_tz?: string | null;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const partsFmt = new Map<string, Intl.DateTimeFormat>();
function wallClock(ms: number, tz: string) {
  let f = partsFmt.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    partsFmt.set(tz, f);
  }
  const p: Record<string, string> = {};
  for (const x of f.formatToParts(new Date(ms))) p[x.type] = x.value;
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second };
}

/** The zone's offset from UTC at that instant, in ms. */
function offsetAt(ms: number, tz: string): number {
  const w = wallClock(ms, tz);
  return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s) - Math.floor(ms / 1000) * 1000;
}

/** A local date and time ("2026-11-07", "18:00") in `tz` → the UTC instant (ISO). Throws on bad input. */
export function zonedTimeToUtc(date: string, time: string, tz: string): string {
  const t = TIME.exec(time);
  if (!DATE.test(date) || !t) throw new Error(`bad date or time: ${date} ${time}`);
  if (!isValidTimeZone(tz)) throw new Error(`unknown time zone: ${tz}`);
  const [y, mo, d] = date.split("-").map(Number);
  const wall = Date.UTC(y, mo - 1, d, +t[1], +t[2]);
  // The offsets a day either side are the two a clock change can choose between. A wall time that one of them maps back onto itself
  // exists; when both do (the fall-back repeat) the earlier instant is taken. One the change skipped (02:30 when clocks jump
  // 02:00 → 03:00) maps back onto neither, and takes the offset from before the change, so it lands the gap later (03:30 local).
  const DAY = 86_400_000;
  const before = offsetAt(wall - DAY, tz);
  const after = offsetAt(wall + DAY, tz);
  const onWall = (ms: number) => {
    const w = wallClock(ms, tz);
    return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi) === wall;
  };
  const exists = [wall - before, wall - after].filter(onWall);
  const ms = exists.length ? Math.min(...exists) : wall - before;
  return new Date(ms).toISOString();
}

const pad = (n: number) => String(n).padStart(2, "0");

/** An instant's local date and time in `tz`. */
export function deadlineParts(at: string, tz: string): { date: string; time: string } {
  const w = wallClock(Date.parse(at), tz);
  return { date: `${w.y}-${pad(w.mo)}-${pad(w.d)}`, time: `${pad(w.h)}:${pad(w.mi)}` };
}

const tripDate = (ms: number) => deadlineParts(new Date(ms).toISOString(), tripSettings().timeZone).date;

/**
 * The instant moved so that its trip date is the local preview's chosen day (src/shared/dev-clock.ts), keeping the trip-local time of day; the
 * instant itself everywhere else. What shows "now" on the page (the clock hooks) goes through this, so the chosen day reaches it with the time
 * of day kept. Built from the chosen date and the current wall time in the trip's zone, not by adding 24-hour days, so it is right across a
 * daylight-saving change (a day is 23 or 25 hours long there).
 */
export function shiftNow(ms: number = Date.now()): number {
  const chosen = devToday();
  if (!chosen) return ms;
  const tz = tripSettings().timeZone;
  const { time } = deadlineParts(new Date(ms).toISOString(), tz);
  return Date.parse(zonedTimeToUtc(chosen, time, tz)) + (((ms % 60_000) + 60_000) % 60_000);
}

/**
 * Today's calendar date on the trip (TRIP_TZ), e.g. "2027-02-01". With no instant it is the day the app thinks it is: the real one,
 * or on the local preview the day its developer panel chose. Given an instant (a post's time, a stored stamp) it is that instant's day, always.
 */
export const tripToday = (ms?: number) => tripDate(ms === undefined ? shiftNow() : ms);

/** The calendar date `n` days after a YYYY-MM-DD date (pure date arithmetic, no zone). */
export const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The instant a trip date starts (00:00 in TRIP_TZ), as epoch ms. Follows daylight saving. */
export const tripDayStart = (date: string) => Date.parse(zonedTimeToUtc(date, "00:00", tripSettings().timeZone));

/**
 * The instant a trip date ends (00:00 of the next day in TRIP_TZ), as epoch ms: a date-only deadline is open all
 * that day. Not start + 24 h: a day when the clocks change is 23 or 25 hours long.
 */
export const tripDayEnd = (date: string) => tripDayStart(addDays(date, 1));

/** Minutes since local midnight in TRIP_TZ at an instant (0–1439). */
export const tripMinutes = (ms: number) => {
  const { time } = deadlineParts(new Date(ms).toISOString(), tripSettings().timeZone);
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
};
const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

export interface CancelDeadline {
  /** true when the exact time is known; false = date only */
  exact: boolean;
  /** the cutoff's local date (in its zone when exact) */
  date: string;
  /** "18:00" in `tz`, when exact */
  time?: string;
  tz?: string;
  /** UTC instant when exact */
  at?: string;
  /** free cancellation is still possible now */
  open: boolean;
  /** the cutoff's date on the trip's clock (= `date` unless the zone is elsewhere): for "in 3 days" next to today there */
  tripDate: string;
  /** calendar days from today on the trip's clock to the cutoff's date there; 0 = today, negative = passed */
  daysLeft: number;
}

/**
 * The deadline as of `now` (ms). An exact cutoff closes at that instant (cancel *before* 18:00).
 * A date-only one counts the whole trip day (TRIP_TZ), as before, and is flagged `exact: false`.
 */
export function cancelDeadline(r: CancelFields | undefined, now: number): CancelDeadline | undefined {
  if (!r) return undefined;
  const today = tripDate(now);
  if (r.cancel_at && r.cancel_tz && !Number.isNaN(Date.parse(r.cancel_at))) {
    // The zone's own date and time are for display; counting days compares trip dates on both sides.
    const { date, time } = deadlineParts(r.cancel_at, r.cancel_tz);
    const cn = tripDate(Date.parse(r.cancel_at));
    return { exact: true, date, time, tz: r.cancel_tz, at: r.cancel_at, open: now < Date.parse(r.cancel_at), tripDate: cn, daysLeft: dayDiff(today, cn) };
  }
  if (r.cancel_by && DATE.test(r.cancel_by))
    return { exact: false, date: r.cancel_by, open: r.cancel_by >= today, tripDate: r.cancel_by, daysLeft: dayDiff(today, r.cancel_by) };
  return undefined;
}

/** When the deadline really ends, for ordering: the exact instant, else the end of that trip day. */
function endsAt(r: CancelFields): number | undefined {
  if (r.cancel_at && r.cancel_tz && !Number.isNaN(Date.parse(r.cancel_at))) return Date.parse(r.cancel_at);
  if (r.cancel_by && DATE.test(r.cancel_by)) return tripDayEnd(r.cancel_by);
  return undefined;
}

/** The one that ends first (either may be missing or have no deadline). */
export function earlierDeadline<T extends CancelFields>(a: T | undefined, b: T | undefined): T | undefined {
  const ea = a ? endsAt(a) : undefined;
  const eb = b ? endsAt(b) : undefined;
  if (eb === undefined) return ea === undefined ? undefined : a;
  if (ea === undefined) return b;
  return eb < ea ? b : a;
}
