/**
 * A traveler's unavailable hours (issue 73; D1-free: the trip's own `availability` table, migrations 0094 and 0097).
 *
 * A friend or relative who lives where the group is visiting may have to work, or have a concert, on some days. They put those
 * hours into the trip so the others can plan round them. A block is the person's own live state: it needs no approval, is not part
 * of the plan and never changes the published plan version. Blocks reach the signed-in travelers of the trip only (GET /api/state):
 * never a follower, never another trip. The reason is text the person typed, so it is never written to a log.
 *
 * Only a trip that turns them on has them (decided 2026-12-09): `TripSettings.unavailableHours`, asked when the trip is made and
 * changed by an owner in Settings. Off, the app offers no way in, the Worker refuses writes and the state carries none.
 *
 * Times are 24-hour "HH:MM" in the trip's own time zone, on one day (start before end). A traveler adds, changes and removes their
 * own; a trip owner may do the same for any traveler on the roster, and the block then records who entered it (`entered_by`).
 */
import { deadlineParts, zonedTimeToUtc } from "./deadline";
import { STOP_TIME } from "./stop-edits";
import { tripSettings, type TripSettings } from "./trip-settings";

export const AVAILABILITY_REASON_MAX = 80;
/** The most blocks one person may keep on one day (a day has no room for more). */
export const AVAILABILITY_PER_DAY_MAX = 12;
/** The quick picks offered beside the free text. The words are interface text (`t.availability.picks`); the reason stored is the typed text. */
export const AVAILABILITY_PICKS = ["work", "event", "commitment"] as const;

/** Whether this trip has unavailable hours at all (the trip's setting; off unless turned on). */
export const hoursOn = (s: TripSettings = tripSettings()): boolean => s.unavailableHours === true;

export interface Availability {
  id: string;
  /** Whose hours: an account id on the trip's roster. */
  user_id: string;
  /** Their display name now (the roster's), beside the id. */
  user: string;
  /** ISO trip date. */
  date: string;
  /** "HH:MM", 24-hour, trip time zone. */
  start: string;
  /** "HH:MM", after `start`, the same day. */
  end: string;
  /** What the person typed; may be empty. */
  reason: string;
  /** Who entered the block, when someone else did (a trip owner): their account id. Null or left out: the person did it themselves. */
  entered_by?: string | null;
  /** That person's display name now, beside the id. */
  entered_by_name?: string | null;
  created_at: string;
  updated_at: string;
}

/** What a person sends to add a block, or to change one (any of the four). `user_id`, on add only: whose hours; left out, the sender's. */
export interface NewAvailability {
  date: string;
  start: string;
  end: string;
  reason: string;
  user_id?: string;
}

/** Why a start and end cannot be a block, as a code the form turns into words; null when they can. */
export function intervalProblem(start: string, end: string): "start" | "end" | "order" | null {
  if (!STOP_TIME.test(start)) return "start";
  if (!STOP_TIME.test(end)) return "end";
  return start < end ? null : "order";
}

/** Control characters out, ends trimmed (the worker does the same before it stores a reason). */
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are stripped on purpose
export const cleanReason = (s: string): string => s.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();

/** Minutes after midnight for a valid "HH:MM". */
export const clockMinutes = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

const byTime = (a: Availability, b: Availability) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.end < b.end ? -1 : a.end > b.end ? 1 : a.user_id < b.user_id ? -1 : a.user_id > b.user_id ? 1 : 0);

/** Blocks on a day, earliest first (then by person, so the order never jumps). */
export const onDay = (list: readonly Availability[], date: string): Availability[] => list.filter((b) => b.date === date).sort(byTime);

/** Every block, grouped by day in date order, each day's earliest first: the list on the hours page. */
export function byDay(list: readonly Availability[]): { date: string; blocks: Availability[] }[] {
  const dates = [...new Set(list.map((b) => b.date))].sort();
  return dates.map((date) => ({ date, blocks: onDay(list, date) }));
}

/** Whether `who` may change or remove a block: their own, or anyone's for a trip owner. */
export const canManageBlock = (b: Pick<Availability, "user_id">, who: { id: string | null | undefined; owner: boolean }): boolean => who.owner || (!!who.id && b.user_id === who.id);

/** Whether a date can hold a block: inside the trip's own window (`dates.windowStart..windowEnd`), as the Worker checks. */
export const inTripWindow = (date: string, s: TripSettings = tripSettings()): boolean => date >= s.dates.windowStart && date <= s.dates.windowEnd;

/**
 * A trip-zone wall time on `date` ("09:00") as the clock in `zone` reads it, with a day shift when that is another date there
 * (-1, 0 or 1). For the form's "that is 17:00 where you are" line; null when it cannot be worked out.
 */
export function inZone(date: string, hhmm: string, tripZone: string, zone: string): { time: string; dayShift: number } | null {
  if (!STOP_TIME.test(hhmm)) return null;
  try {
    const there = deadlineParts(zonedTimeToUtc(date, hhmm, tripZone), zone);
    return { time: there.time, dayShift: there.date === date ? 0 : there.date > date ? 1 : -1 };
  } catch {
    return null;
  }
}

/** Whether two zones read the same clock on that day (then nothing needs converting). */
export function sameClock(date: string, a: string, b: string): boolean {
  if (a === b) return true;
  const x = inZone(date, "12:00", a, b);
  return !!x && x.time === "12:00" && x.dayShift === 0;
}
