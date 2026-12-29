/**
 * What a publish leaves behind in the trip's `meta` table (roadmap 3.13), so no migration is needed:
 *
 *  - `plan:publish_lease`: who is publishing right now. `running:<id>` while a publish writes its files, `failed:<id>` once it gave up, and
 *    its `updated_at` is when it began. A publish takes the lease before it writes anything and holds it until its version row is recorded
 *    (the success batch deletes it) or it fails (it marks the lease `failed`). A lease still `running` and younger than `LEASE_MS` means
 *    another publish is in flight: the newcomer is refused. A `failed` one, or one older than `LEASE_MS` (an isolate that died and could
 *    not say so), is free to take: the files left under that version number are the leftovers of a publish that is over, and the new
 *    publish may go at once. Each attempt writes its files under keys of its own (`plan/v<N>/a-<id>/`, roadmap H.8) and records its version
 *    only in a batch fenced by `LEASE_HELD`, so an attempt whose lease ran out and was taken over can neither overwrite its successor's files
 *    nor record a version: the lease is a fencing token, not only a timer.
 *  - `plan:publish_failure`: the last publish that did not go through (when, by whom as an account id or `triage`, and why), for the History
 *    page. The next successful publish clears it. Check messages may quote plan text (an item's name): that is trip data for trip members,
 *    kept here and shown in the app, and never put in a log line.
 */
import { nameOfOrSentinel } from "../people";

const LEASE = "plan:publish_lease";
const FAILURE = "plan:publish_failure";
/** A running publish writes five small files and one row: if it has not finished in this long, it is not coming back. */
export const LEASE_MS = 2 * 60_000;
/** How many check messages are kept, and how long each may be. */
export const KEPT_MESSAGES = 10;
const MESSAGE_CHARS = 300;

export type PublishFailure =
  | { at: string; by_id: string; kind: "errors"; count: number; messages: string[] }
  | { at: string; by_id: string; kind: "failed"; step: "build" | "files" | "record" };

const upsert = (db: D1Database, key: string, value: string, now: string) =>
  db.prepare("INSERT INTO meta (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at").bind(key, value, now);

/**
 * Takes the lease for attempt `id`, unless another publish holds it. False when it is not ours; else whether it was free (`free`) or taken
 * over from an attempt that failed or ran out of time (`after_failure`, read in the same batch).
 */
export async function acquireLease(db: D1Database, id: string, now: string): Promise<false | "free" | "after_failure"> {
  const cutoff = new Date(Date.parse(now) - LEASE_MS).toISOString();
  const [before, taken] = await db.batch([
    db.prepare("SELECT value FROM meta WHERE key=?").bind(LEASE),
    db
      .prepare("INSERT INTO meta (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at WHERE meta.value LIKE 'failed:%' OR meta.updated_at < ?")
      .bind(LEASE, `running:${id}`, now, cutoff),
  ]);
  if ((taken.meta.changes ?? 0) !== 1) return false;
  return before.results?.length ? "after_failure" : "free";
}

/**
 * The condition a publish's record batch is fenced by (worker/plan/store.ts `fenced`): this attempt still holds the lease. Time is not part of
 * it: a lease that ran out but that nobody took over is still this attempt's; one taken over is not, whatever the clock says (roadmap H.8).
 */
export const LEASE_HELD = "EXISTS (SELECT 1 FROM meta WHERE key=? AND value=?)";
export const leaseHeldBinds = (id: string) => [LEASE, `running:${id}`];

/** The attempt is over without a version: its files are leftovers a retry may overwrite at once. */
export const markLeaseFailed = (db: D1Database, id: string) => db.prepare("UPDATE meta SET value=? WHERE key=? AND value=?").bind(`failed:${id}`, LEASE, `running:${id}`).run();
/** The attempt stopped before it wrote anything, or lost the number to another publish: nothing of its is left. */
export const releaseLease = (db: D1Database, id: string) => db.prepare("DELETE FROM meta WHERE key=? AND value=?").bind(LEASE, `running:${id}`).run();

/** The statements the successful publish adds to its batch: the lease is released and the last failure is forgotten. */
export const successStatements = (db: D1Database, id: string) => [
  db.prepare("DELETE FROM meta WHERE key=? AND value=?").bind(LEASE, `running:${id}`),
  db.prepare("DELETE FROM meta WHERE key=?").bind(FAILURE),
];

export async function recordFailure(db: D1Database, failure: PublishFailure): Promise<void> {
  const stored = failure.kind === "errors" ? { ...failure, messages: failure.messages.slice(0, KEPT_MESSAGES).map((m) => m.slice(0, MESSAGE_CHARS)) } : failure;
  await upsert(db, FAILURE, JSON.stringify(stored), failure.at).run();
}

/** The errors of a refused publish, as the record keeps them. */
export const errorsFailure = (by_id: string, at: string, errors: string[]): PublishFailure => ({ at, by_id, kind: "errors", count: errors.length, messages: errors.slice(0, KEPT_MESSAGES) });

/** The last failed publish as the screens get it: the person named from the roster (the id beside it). Null when the last publish went through. */
export async function readFailure(db: D1Database) {
  const row = await db.prepare("SELECT value FROM meta WHERE key=?").bind(FAILURE).first<{ value: string }>();
  if (!row) return null;
  try {
    const f = JSON.parse(row.value) as PublishFailure;
    return { ...f, by: nameOfOrSentinel(f.by_id) };
  } catch {
    return null;
  }
}
