/**
 * The timer's second fixed-rule job (roadmap O.10b, docs/development/architecture.md section 9, row 7): line the plan up with a booking the app
 * already holds, as `.claude/skills/trip-triage/references/bookings.md` ("Bookings") says for the case with no judgment in it.
 *
 * A booking in the app names its item and holds no schedule of its own (no flight number or hotel dates: those are the plan row's), so
 * what maps one to one is:
 *  - the item still `suggested` or `shortlisted`: chosen, decided today (`plan choose`);
 *  - a hotel: its nights each sleep there (`overnight` on each night's day that has none), which the booked stay's own `check_in` and
 *    `check_out` say.
 *
 * What stays with the routine, because it takes judgment (row 8): a booking with notes (they may carry times or details that differ from the
 * plan: only the agent reads free text), one that covers only part of the party, an item that is rejected or missing, a hotel with no stay
 * dates, a night another hotel already holds, and any change that would leave the draft failing its checks (a chosen place with no
 * Prepare task listing it, for one). Cancelled bookings (row 9) are the agent's too.
 */
import { EVERYONE, storedPeople, travelerIds } from "./people";
import { addDays } from "../src/shared/deadline";
import { findItem, dayData, type OpenDraft, passes, type PlanEdit, withEdits } from "./timer-plan";
import type { Env } from "./env";

/**
 * The bookings made or corrected in the app that the plan has not been lined up with: the timer's one read of them (worker/timer.ts
 * `readWork`). One with notes, and one the timer already left for the routine (`leftKey`: the meta key that lists `bookingKey`s), are
 * filtered out before the limit, so they never take the places of ones the timer can do.
 */
export const bookingsSql = (leftKey: string) =>
  `SELECT id, version, target_id, traveler_ids, notes FROM booking_reports WHERE synced_at IS NULL AND COALESCE(status,'active')='active'
   AND trim(COALESCE(notes, ''), ' ' || char(9, 10, 13)) = ''
   AND (id || '@' || version) NOT IN (SELECT value FROM json_each(COALESCE((SELECT CASE WHEN json_valid(value) THEN value END FROM meta WHERE key='${leftKey}'), '[]')))
   ORDER BY created_at ASC LIMIT 25`;

/** The fence condition (SQL, one bind: `bookingsHeld`'s JSON) that every booking is still the one the timer read: active, not marked done, at the same version. */
export const BOOKINGS_HELD =
  "NOT EXISTS (SELECT 1 FROM json_each(?) j WHERE NOT EXISTS (SELECT 1 FROM booking_reports b WHERE b.id = json_extract(j.value, '$[0]') AND b.version = json_extract(j.value, '$[1]') AND b.synced_at IS NULL AND COALESCE(b.status, 'active') = 'active'))";
export const bookingsHeld = (rows: readonly Pick<BookingRow, "id" | "version">[]): string => JSON.stringify(rows.map((b) => [b.id, b.version]));

export interface BookingRow {
  id: string;
  version: number;
  target_id: string;
  traveler_ids: string | null;
  notes: string | null;
}

/** Whether the booking covers everyone the item is for: it names nobody, says "all", or names every traveler. */
function coversAll(row: BookingRow): boolean {
  const ids = storedPeople(row.traveler_ids);
  return ids.length === 0 || ids.includes(EVERYONE) || travelerIds().every((t) => ids.includes(t));
}

/** A booking's place in the timer's list of ones it left for the agent: a later edit (a new version) is looked at again. */
export const bookingKey = (b: Pick<BookingRow, "id" | "version">): string => `${b.id}@${b.version}`;

/** Whether the timer could line this booking up at all: no notes to read, and it covers everyone the item is for. */
export const plausible = (row: BookingRow): boolean => !row.notes?.trim() && coversAll(row);

/** The nights of a stay: the dates from check-in up to, not including, check-out. */
function nights(checkIn: string, checkOut: string): string[] {
  const out: string[] = [];
  for (let d = checkIn; d < checkOut && out.length < 60; d = addDays(d, 1)) out.push(d);
  return out;
}

/**
 * The plan changes that line it up with the booking: none (already lined up), or null when it is not for the timer.
 * `today`: the trip's own date, the day the choice is decided.
 */
export function bookingEdits(source: OpenDraft["source"], itemId: string, today: string): PlanEdit[] | null {
  const found = findItem(source, itemId);
  if (!found) return null;
  const { coll, row } = found;
  const edits: PlanEdit[] = [];
  if (row.status === "suggested" || row.status === "shortlisted") edits.push({ type: "item", id: itemId, set: { status: "chosen", decided_on: today, reason: "" } });
  else if (row.status !== "chosen") return null;
  if (coll === "hotels") {
    if (!row.check_in || !row.check_out || row.check_out <= row.check_in) return null;
    for (const date of nights(row.check_in, row.check_out)) {
      const day = dayData(source, date);
      if (!day) continue; // no file for that night: nothing to write
      const slept = typeof day.overnight === "string" ? day.overnight : "";
      if (slept === itemId) continue;
      if (slept) return null; // another hotel (or the flight) holds the night: a clash for the agent
      edits.push({ type: "day", date, set: { overnight: itemId } });
    }
  }
  return edits;
}

export interface BookingPlan {
  /** The bookings the plan is lined up with once `edits` are written. */
  rows: BookingRow[];
  edits: PlanEdit[];
  /** The `bookingKey`s it looked at and cannot line up (a clash, a missing item, a draft that would fail its checks): left for the routine. */
  examined: Set<string>;
}

/** Which of the waiting bookings the timer lines up, and the plan changes for them: at most `maxChanging` that change the plan. */
export async function planBookings(env: Env, open: OpenDraft, rows: readonly BookingRow[], today: string, maxChanging: number): Promise<BookingPlan> {
  let source = open.source;
  const out: BookingPlan = { rows: [], edits: [], examined: new Set() };
  let changing = 0;
  for (const row of rows) {
    const edits = bookingEdits(source, row.target_id, today);
    if (!edits) {
      out.examined.add(bookingKey(row));
      continue;
    }
    if (edits.length) {
      if (changing >= maxChanging) continue; // a later tick
      const next = withEdits(source, edits);
      if (!next || !(await passes(env, next))) {
        out.examined.add(bookingKey(row));
        continue;
      }
      source = next;
      changing++;
      out.edits.push(...edits);
    }
    out.rows.push(row);
  }
  return out;
}
