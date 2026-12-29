/**
 * Waits that end by themselves when no routine has run for a week (roadmap O.10g, docs/development/architecture.md §9 rows 16 and 21).
 *
 * Two things wait for the routine and cost a person something while they do, so the Worker's timer ends them:
 *   - a request for a different photo, which says "a different photo is looked for the next time the plan is updated" for as long as it
 *     is open: it closes as `kept`, with the reserved note `PHOTO_REQUEST_TIMED_OUT_NOTE`, which the app turns into its own sentence in the
 *     reader's language (src/i18n, `photoRequest.keptTimedOut`);
 *   - an option a person added by hand, which says "New · details coming" until the routine fills it in: the mark goes, and the option
 *     reads as a plain one (`details_at` is set, as when the routine says it is filled in; worker/plan/explore-added.ts).
 *
 * The rule, in trip days on the trip's own clock (src/shared/waits.ts): nothing here runs while a routine run holds the trip's lock or
 * has taken, or let go of, the trip in the last 7 days; and only a request or an option itself older than 7 days is touched. Each tick
 * touches a bounded number (WAITS_BATCH), oldest first, and reads the trip's own database only, so it spends none of the shared D1's
 * budget; a trip with nothing that old costs one query.
 * Closing a request that the routine answered in the meantime changes nothing: each update names `status='open'`.
 */
import { PHOTO_REQUEST_TIMED_OUT_NOTE } from "../src/shared/photo-requests";
import { ROUTINE_TIMEOUT_DAYS, waitedOver } from "../src/shared/waits";
import { all } from "./db";
import { QUICK_ADD_LINE } from "./plan/explore-added";
import { tripData } from "./trip-context";
import { currentLock } from "./triage";

/** The most requests, and the most options, one tick ends. */
export const WAITS_BATCH = 50;
const DAY_MS = 86_400_000;

/** When a routine run last took or let go of this trip, or null when none ever has. */
async function lastRunAt(): Promise<string | null> {
  const rows = await all<{ value: string }>(tripData(), "SELECT value FROM meta WHERE key IN ('triage_started_at','triage_finished_at')");
  return rows.map((r) => r.value).sort().at(-1) ?? null;
}

export interface WaitsEnded {
  n: number;
  result?: string;
  photo_requests: number;
  options: number;
}

interface Found {
  what: "request" | "option";
  id: string | number;
  row_id: string | null;
  at: string;
}

export async function endRoutineWaits(t = Date.now()): Promise<WaitsEnded> {
  const none: WaitsEnded = { n: 0, photo_requests: 0, options: 0 };
  const db = tripData();
  // One read finds what is old enough to matter, so a quiet trip costs this one query a tick. Only rows at least 6 whole days old can be
  // 7 trip days old, whatever the zone's clock changes, so the rest are not read at all.
  const before = new Date(t - (ROUTINE_TIMEOUT_DAYS - 1) * DAY_MS).toISOString();
  const found = await db
    .prepare(
      `SELECT * FROM (
         SELECT 'request' AS what, id AS id, NULL AS row_id, created_at AS at FROM photo_requests WHERE status='open' AND created_at < ?1 ORDER BY created_at ASC LIMIT ?2
       )
       UNION ALL
       SELECT * FROM (
         SELECT 'option' AS what, c.id AS id, c.row_id AS row_id, c.at AS at FROM plan_changes c WHERE ${QUICK_ADD_LINE} AND c.details_at IS NULL AND c.at < ?1 ORDER BY c.at ASC LIMIT ?2
       )`,
    )
    .bind(before, WAITS_BATCH)
    .all<Found>();
  const old = (found.results ?? []).filter((r) => waitedOver(r.at, ROUTINE_TIMEOUT_DAYS, t));
  if (!old.length) return none;
  // A run that holds the trip is answering these very things; one that ran lately has had its chance.
  if (await currentLock(t)) return { ...none, result: "locked" };
  const last = await lastRunAt();
  if (last && !waitedOver(last, ROUTINE_TIMEOUT_DAYS, t)) return { ...none, result: "routine_ran" };

  const at = new Date(t).toISOString();
  const requests = old.filter((r) => r.what === "request");
  const options = old.filter((r) => r.what === "option");
  const stmts = [
    ...requests.map((r) => db.prepare("UPDATE photo_requests SET status='kept', closed_at=?, note=? WHERE id=? AND status='open'").bind(at, PHOTO_REQUEST_TIMED_OUT_NOTE, r.id)),
    ...options.map((r) =>
      db
        .prepare(
          `UPDATE plan_changes AS c SET details_at = ?, details_change = (SELECT MAX(e.id) FROM plan_changes e WHERE e.tbl = 'plan_items' AND e.row_id = c.row_id)
            WHERE c.id = ? AND c.row_id = ? AND c.details_at IS NULL AND ${QUICK_ADD_LINE}`,
        )
        .bind(at, r.id, r.row_id),
    ),
  ];
  const results = await db.batch(stmts);
  const changed = (from: number, to: number) => results.slice(from, to).filter((r) => (r.meta.changes ?? 0) > 0).length;
  const closedRequests = changed(0, requests.length);
  const clearedOptions = changed(requests.length, stmts.length);
  return { n: closedRequests + clearedOptions, photo_requests: closedRequests, options: clearedOptions };
}
