/**
 * A trip's life after it ends (roadmap U.5c): active, then archived, then deleted. docs/hosting/trip-database.md is the runbook.
 *
 * ARCHIVED. A trip becomes archived `archive_after_days` days after its last date (null: the platform default,
 * ARCHIVE_AFTER_DAYS_DEFAULT) by the timer (`archiveDueTrips`), or at once by a platform admin. An archived trip is read-only:
 * its members still read the plan, journal and photos, and every write is refused in one place, the archive guard
 * (worker/trip-life-guard.ts) at the front of the trip's `/api`, and the same check on the booking email's way in; the timer skips
 * its tick (no routine runs, no reminders, no translations). Restoring makes it active again, and the clock then counts from the
 * restore: it is archived again `archive_after_days` days after the later of its last date and the restore.
 *
 * DELETED. Only an archived trip (archived at least ARCHIVE_SETTLE_MS ago), only by a platform admin, only with the trip's name typed
 * and checked here. The delete is a row in `trip_deletions` that moves through stages, each idempotent and each logged
 * (`trip.delete_stage`). Its export goes under archive/<id>/g<generation>/ (`export_prefix`):
 *
 *   export_db        the trip's database, exported (worker/trip-db/export-stream.ts) and gzipped to database-<lease owner>.sql.gz,
 *                    read back and checked against its own footer (`-- end: rows=N`); the commit names it the delete's `db_key`
 *   export_files     every object under trips/<id>/ copied to files/<rest of key>, each checked by size once written;
 *                    a page at a time, the list cursor kept in the row
 *   export_manifest  manifest-<lease owner>.json: the trip's index row (settings, theme, hostname), counts, sizes and `db_key`; checked
 *                    -- only now, with a complete export, is anything removed: one transaction names it the `manifest_key` and the
 *                    trip leaves service (`life='deleting'`) --
 *   remove_files     the trip's files and its daily backups go
 *   remove_db        its database is destroyed (the Durable Object's own `destroy`)
 *   remove_index     its memberships, invitations and index row go (so its hostname answers nothing); `done`
 *   done -> purged   the timer removes the export EXPORT_KEEP_DAYS after the delete
 *
 * A failure at any stage leaves the row where it was (with `last_error`, a code) and the next call, the admin's again or the timer's,
 * carries on from there. Before `export_manifest` finishes nothing has been removed; after it, a complete, checked export exists. So a
 * failure midway leaves either the trip or a complete export, never neither.
 *
 * THE FENCE (roadmap Q.2, docs/evidence/Q.2/protocol.md). While a delete is open the trip cannot be restored (`setTripLife` checks it
 * in the same statement), so nothing can be written to it after its export is taken. The row is made insert-only, with the trip's
 * life checked in the same statement; a second request carries on with the first's row and never resets it. A worker takes a lease
 * with a random owner id; every progress write, the export's selection and the release name the trip, the generation and that owner,
 * and a worker whose write changes no row stops. The lease is taken only while the trip may be worked on (archived and not restored
 * since the delete began, or already out of service), which is what keeps the timer from carrying on a delete that a Worker from
 * before 0088 let a restore overtake; such a delete is closed as cancelled. Everything here uses the engine's own bindings (`env.DB`,
 * `env.FILES`, `env.TRIP_DB`) on the engine's own resources.
 */
import type { TripSettings } from "../src/shared/trip-settings";
import { exportRoster } from "./accounts";
import { backupPrefix, gzipToBytes } from "./backup";
import { clearBookingAddressCache } from "./booking-address";
import type { Ctx, Env } from "./env";
import { removeCopies } from "./file-copies";
import { log } from "./log";
import { currentTrip, type TripContext } from "./trip-context";
import { refuseTripWrite, tripWriteRefusal, type WriteRefusal } from "./trip-life-guard";
import { exportSqlStream } from "./trip-db/export-stream";
import { tripAdmin } from "./trip-db/remote-d1";
import { clearTripCache, TRIP_TTL_MS } from "./trips";

export const ARCHIVE_AFTER_DAYS_DEFAULT = 90;
export const EXPORT_KEEP_DAYS = 30;
export const ARCHIVE_PREFIX = "archive/";
/** How many files one step copies or removes before the row is saved; a call carries on while it has time. */
const FILES_PER_STEP = 25;
/** A call works on a delete for at most this long, then leaves the rest for the next call. */
const STEP_BUDGET_MS = 20_000;
const LEASE_MS = 60_000;
/**
 * A trip can be deleted only this long after it was archived: by then every server's trip cache (TRIP_TTL_MS) knows it is archived,
 * so the archive guard refuses every write before the database export is taken.
 */
export const ARCHIVE_SETTLE_MS = 2 * TRIP_TTL_MS;
/** The export of a database, compressed, is held in memory: refused above this. */
const MAX_EXPORT_BYTES = 64 * 1024 * 1024;
const DAY = 86_400_000;

export type TripLife = "active" | "archived" | "deleting";
export const DELETE_STAGES = ["export_db", "export_files", "export_manifest", "remove_files", "remove_db", "remove_index", "done", "purged"] as const;
export type DeleteStage = (typeof DELETE_STAGES)[number];

export const archivePrefix = (tripId: string) => `${ARCHIVE_PREFIX}${tripId}/`;
const tripPrefix = (tripId: string) => `trips/${tripId}/`;
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

// ---------- archiving ----------

/** The day a trip becomes archived: `afterDays` after the later of its last date and its last restore. */
export function archiveDue(lastDate: string, afterDays: number | null, restoredAt: string | null): string {
  const from = restoredAt && restoredAt.slice(0, 10) > lastDate ? restoredAt.slice(0, 10) : lastDate;
  return isoDay(Date.parse(`${from}T00:00:00Z`) + (afterDays ?? ARCHIVE_AFTER_DAYS_DEFAULT) * DAY);
}

/**
 * The timer's step: archive every active trip whose day has come. `trips` is the tick's own list (worker/index.ts), so this reads
 * nothing more from the shared database unless a trip is due. Returns the ids it archived.
 */
export async function archiveDueTrips(env: Pick<Env, "DB">, trips: readonly TripContext[], now = new Date()): Promise<string[]> {
  const today = isoDay(now.getTime());
  const done: string[] = [];
  for (const t of trips) {
    if ((t.life ?? "active") !== "active") continue;
    if (archiveDue(t.settings.dates.end, t.archiveAfterDays ?? null, t.restoredAt ?? null) > today) continue;
    const r = await env.DB.prepare("UPDATE trips SET life='archived', archived_at=?1 WHERE id=?2 AND life='active'").bind(now.toISOString(), t.id).run();
    if (r.meta.changes) {
      done.push(t.id);
      log.info("trip.life_changed", { trip: t.id, life: "archived", by_timer: true });
    }
  }
  if (done.length) clearTripCache();
  return done;
}

/**
 * Archive or restore at once (a platform admin). A restore is refused while a delete of the trip is open (N2): checked in the same
 * statement, so a delete begun at the same moment and a restore cannot both win. `deleting`: refused for that reason.
 */
export async function setTripLife(env: Pick<Env, "DB">, tripId: string, to: "archived" | "active", now = new Date()): Promise<"ok" | "unchanged" | "not_found" | "deleting"> {
  const at = now.toISOString();
  const r =
    to === "archived"
      ? await env.DB.prepare("UPDATE trips SET life='archived', archived_at=?1 WHERE id=?2 AND life='active'").bind(at, tripId).run()
      : await env.DB.prepare(
          "UPDATE trips SET life='active', archived_at=NULL, restored_at=?1 WHERE id=?2 AND life='archived' AND NOT EXISTS (SELECT 1 FROM trip_deletions WHERE trip_id=?2 AND stage NOT IN ('done','purged'))",
        )
          .bind(at, tripId)
          .run();
  clearTripCache();
  if (r.meta.changes) {
    log.info("trip.life_changed", { trip: tripId, life: to, by_timer: false });
    return "ok";
  }
  const row = await env.DB.prepare("SELECT life, EXISTS (SELECT 1 FROM trip_deletions WHERE trip_id=?1 AND stage NOT IN ('done','purged')) AS deleting FROM trips WHERE id=?1")
    .bind(tripId)
    .first<{ life: TripLife; deleting: number }>();
  if (!row) return "not_found";
  if (row.life === "deleting" || (to === "active" && row.deleting)) return "deleting";
  return "unchanged";
}

/** How many days after its last date a trip is archived: a number of days, or null for the platform default. */
export async function setArchiveAfter(env: Pick<Env, "DB">, tripId: string, days: number | null): Promise<boolean> {
  const r = await env.DB.prepare("UPDATE trips SET archive_after_days=?1 WHERE id=?2 AND life<>'deleting'").bind(days, tripId).run();
  clearTripCache();
  return (r.meta.changes ?? 0) > 0;
}

// ---------- deleting ----------

interface DeletionRow {
  trip_id: string;
  name: string;
  stage: DeleteStage;
  cursor: string | null;
  files: number;
  bytes: number;
  db_rows: number | null;
  db_bytes: number | null;
  requested_at: string;
  exported_at: string | null;
  deleted_at: string | null;
  export_expires_at: string | null;
  purged_at: string | null;
  attempts: number;
  last_error: string | null;
  lease_until: string | null;
  generation: number;
  lease_owner: string | null;
  export_prefix: string | null;
  db_key: string | null;
  manifest_key: string | null;
  cancelled_at: string | null;
}

const iso = (t: number) => new Date(t).toISOString();
/** A delete that is still under way (not finished, not cancelled: a cancelled one is closed as `done`). */
const OPEN = "stage NOT IN ('done','purged')";
/**
 * The trip may be exported for this delete: archived, and not restored since the delete was asked for. Restore refuses while a delete
 * is open (`setTripLife`), so this is false only for a delete a Worker from before 0088 left open across a restore.
 */
const EXPORTABLE = "EXISTS (SELECT 1 FROM trips t WHERE t.id=trip_deletions.trip_id AND t.life='archived' AND (t.restored_at IS NULL OR t.restored_at < trip_deletions.requested_at))";
/** A worker may take the lease: the removal stages (the trip has left service), or an export stage whose trip is still exportable. */
const MAY_WORK = `(stage IN ('remove_files','remove_db','remove_index') OR ${EXPORTABLE})`;
/** Where a delete's export goes: its generation's folder, or (begun before 0088) archive/<id>/ itself. */
const exportPrefixOf = (row: Pick<DeletionRow, "trip_id" | "export_prefix">) => row.export_prefix ?? archivePrefix(row.trip_id);
/** The database export a delete selected; a delete begun before 0088 wrote it at one fixed key. */
const dbKeyOf = (row: Pick<DeletionRow, "trip_id" | "db_key">) => row.db_key ?? `${archivePrefix(row.trip_id)}database.sql.gz`;

export type StartDeletion =
  | { ok: true; row: DeletionRow; started: boolean }
  | { ok: false; status: 400 | 404 | 409 | 503; code: "not_found" | "not_archived" | "name_mismatch" | "no_files" | "export_kept" | "archive_settling" };

/**
 * Close, as cancelled, an export-stage delete whose trip is no longer exportable (restored, by a Worker from before 0088, after the
 * delete began). Nothing was removed before the export finished, so the trip stays as it is; the partial export is removed by the next
 * tick (`export_expires_at` now). Only when no lease is live; the fence (`lease_owner` cleared, stage changed) stops any late worker.
 */
async function cancelVoidDeletion(env: Pick<Env, "DB">, tripId: string, now: number): Promise<boolean> {
  const at = iso(now);
  const r = await env.DB.prepare(
    `UPDATE trip_deletions SET stage='done', cancelled_at=?1, export_expires_at=?1, lease_until=NULL, lease_owner=NULL, last_error='trip_restored', updated_at=?1
     WHERE trip_id=?2 AND stage IN ('export_db','export_files','export_manifest') AND (lease_until IS NULL OR lease_until < ?1) AND NOT ${EXPORTABLE}`,
  )
    .bind(at, tripId)
    .run();
  if (!r.meta.changes) return false;
  log.info("trip.delete_stage", { trip: tripId, stage: "cancelled" });
  return true;
}

const nameOf = (s: string) => {
  try {
    return String((JSON.parse(s) as { name?: unknown }).name ?? "");
  } catch {
    return "";
  }
};

/**
 * Begin deleting a trip (or carry on with one already begun). The trip must be archived, since at least ARCHIVE_SETTLE_MS (so no
 * server still holds it as active in its trip cache, worker/trips.ts), and `confirmName` must be its name exactly (spaces at the ends
 * aside). Nothing is removed here: the stages do that, export first.
 *
 * Insert-only (N6): the row is created by one INSERT ... SELECT that checks the trip's life in the same statement and does nothing on
 * conflict, then read again. Two requests at once make one row; the second carries on with the first's (`started: false`) and never
 * rewinds its stage, cursor or lease. A purged row (the trip id used again after its export went) is begun again by its own conditional
 * UPDATE, one generation up; a `done` row whose export is still kept refuses (`export_kept`).
 */
export async function startDeletion(env: Env, tripId: string, confirmName: unknown, by: string, now = new Date()): Promise<StartDeletion> {
  if (!env.FILES) return { ok: false, status: 503, code: "no_files" };
  const t = now.getTime();
  await cancelVoidDeletion(env, tripId, t);
  const trip = await env.DB.prepare("SELECT settings, life, archived_at FROM trips WHERE id=?").bind(tripId).first<{ settings: string; life: TripLife; archived_at: string | null }>();
  const existing = await env.DB.prepare("SELECT * FROM trip_deletions WHERE trip_id=?").bind(tripId).first<DeletionRow>();
  const typed = (name: string) => typeof confirmName === "string" && !!name.trim() && confirmName.trim() === name.trim();
  if (existing && existing.stage !== "purged" && existing.stage !== "done") {
    if (!typed(existing.name)) return { ok: false, status: 400, code: "name_mismatch" };
    return { ok: true, row: existing, started: false };
  }
  if (!trip) return { ok: false, status: 404, code: "not_found" };
  if (trip.life !== "archived") return { ok: false, status: 409, code: "not_archived" };
  const name = nameOf(trip.settings);
  if (!typed(name)) return { ok: false, status: 400, code: "name_mismatch" };
  // An earlier delete of this id is done and its export is still kept (or a cancelled one waits for its partial export to go): it would be overwritten.
  if (existing && existing.stage === "done") return { ok: false, status: 409, code: "export_kept" };
  const settled = iso(t - ARCHIVE_SETTLE_MS);
  if (trip.archived_at && trip.archived_at > settled) return { ok: false, status: 409, code: "archive_settling" };
  const at = iso(t);
  const archivedNow = "life='archived' AND (archived_at IS NULL OR archived_at <= ?)";
  const r = existing
    ? await env.DB.prepare(
        `UPDATE trip_deletions SET generation=generation+1, export_prefix='${ARCHIVE_PREFIX}' || trip_id || '/g' || (generation+1) || '/', name=?, hostname=(SELECT hostname FROM trips WHERE id=?), stage='export_db', requested_by=?, requested_at=?, updated_at=?,
           cursor=NULL, files=0, bytes=0, db_rows=NULL, db_bytes=NULL, db_key=NULL, manifest_key=NULL, exported_at=NULL, deleted_at=NULL, export_expires_at=NULL, purged_at=NULL, cancelled_at=NULL, attempts=0, last_error=NULL, lease_until=NULL, lease_owner=NULL
         WHERE trip_id=? AND stage='purged' AND generation=? AND EXISTS (SELECT 1 FROM trips WHERE id=? AND ${archivedNow})`,
      )
        .bind(name, tripId, by, at, at, tripId, existing.generation ?? 1, tripId, settled)
        .run()
    : await env.DB.prepare(
        `INSERT INTO trip_deletions (trip_id,name,hostname,stage,requested_by,requested_at,updated_at,generation,export_prefix)
         SELECT id, ?, hostname, 'export_db', ?, ?, ?, 1, '${ARCHIVE_PREFIX}' || id || '/g1/' FROM trips WHERE id=? AND ${archivedNow}
         ON CONFLICT(trip_id) DO NOTHING`,
      )
        .bind(name, by, at, at, tripId, settled)
        .run();
  const started = (r.meta.changes ?? 0) > 0;
  if (started) log.info("trip.delete_stage", { trip: tripId, stage: "export_db" });
  const row = await env.DB.prepare("SELECT * FROM trip_deletions WHERE trip_id=?").bind(tripId).first<DeletionRow>();
  if (row && row.stage !== "done" && row.stage !== "purged") return { ok: true, row, started };
  // Nothing was begun: the trip changed under this request (restored, or begun and finished by another request).
  return { ok: false, status: 409, code: row?.stage === "done" ? "export_kept" : "not_archived" };
}

class StageError extends Error {
  constructor(readonly code: "export_failed" | "verify_failed" | "copy_failed" | "remove_failed" | "too_large") {
    super(code);
  }
}
/** This worker no longer holds the lease of this generation (it expired and another took it, or the delete was closed): it stops. */
class Fenced extends Error {}

/** One lease held: the delete's generation and this attempt's own random owner id. */
interface Held {
  tripId: string;
  generation: number;
  owner: string;
}

/**
 * Take the delete's lease (N7): a random owner id per attempt, written with the lease's end, only when no live lease is held and the
 * trip may be worked on (MAY_WORK, N2). Null: someone else holds it, or the delete is closed or void.
 */
async function lease(env: Pick<Env, "DB">, tripId: string): Promise<Held | null> {
  const now = Date.now();
  const owner = crypto.randomUUID();
  const r = await env.DB.prepare(`UPDATE trip_deletions SET lease_until=?, lease_owner=? WHERE trip_id=? AND ${OPEN} AND (lease_until IS NULL OR lease_until < ?) AND ${MAY_WORK} RETURNING generation`)
    .bind(iso(now + LEASE_MS), owner, tripId, iso(now))
    .first<{ generation: number }>();
  return r ? { tripId, generation: r.generation, owner } : null;
}

/** The fence every write of a worker carries: this trip, this generation, this worker's lease. */
const FENCE = "trip_id=? AND generation=? AND lease_owner=?";
const fenceBinds = (l: Held) => [l.tripId, l.generation, l.owner];
/** `UPDATE trip_deletions SET <set> WHERE <fence><and>`: binds are the SET's, then the fence's, then `and`'s. */
const fenced = (env: Pick<Env, "DB">, l: Held, set: string, binds: unknown[] = [], and = "", andBinds: unknown[] = []) =>
  env.DB.prepare(`UPDATE trip_deletions SET ${set} WHERE ${FENCE}${and}`).bind(...binds, ...fenceBinds(l), ...andBinds);
/** Move from one stage to the next, renewing the lease: only the lease holder, only from `from`. */
const moveTo = (env: Pick<Env, "DB">, l: Held, from: DeleteStage, to: DeleteStage, extra = "", binds: unknown[] = [], and = "", andBinds: unknown[] = []) =>
  fenced(env, l, `stage=?, cursor=NULL, updated_at=?, lease_until=?${extra}`, [to, iso(Date.now()), iso(Date.now() + LEASE_MS), ...binds], ` AND stage=?${and}`, [from, ...andBinds]);
/** Run a fenced statement; 0 rows changed: this worker has been fenced off. */
async function must(stmt: D1PreparedStatement): Promise<void> {
  if (!(await stmt.run()).meta.changes) throw new Fenced();
}
/** A condition that holds only while this worker holds the lease at `stage` (for the batches that write other tables). */
const whileHeld = (l: Held, stage: DeleteStage) => ({ sql: `EXISTS (SELECT 1 FROM trip_deletions WHERE ${FENCE} AND stage='${stage}')`, binds: fenceBinds(l) });

/** One stage's work, or part of it. Returns once the row is saved; the caller loops while there is time. */
async function step(env: Env, l: Held, row: DeletionRow, now: Date): Promise<void> {
  const files = env.FILES!;
  const id = row.trip_id;
  const prefix = exportPrefixOf(row);
  switch (row.stage) {
    case "export_db": {
      let rows = 0;
      let body: Uint8Array;
      try {
        body = await gzipToBytes(exportSqlStream(tripAdmin(env, id), { pageBytes: 4_000_000, roster: await exportRoster(env, id), onDone: (s) => (rows = s.rows) }), MAX_EXPORT_BYTES);
      } catch (e) {
        throw new StageError(/larger than/.test(String(e)) ? "too_large" : "export_failed");
      }
      // This attempt's own object: a worker that lost its lease writes beside the selected export, never over it.
      const key = `${prefix}database-${l.owner}.sql.gz`;
      await files.put(key, body, { httpMetadata: { contentType: "application/gzip" }, customMetadata: { rows: String(rows) } });
      // Read it back: the whole file must be there and end with its own footer.
      const back = await files.get(key);
      if (!back || back.size !== body.byteLength) throw new StageError("verify_failed");
      const text = await new Response(back.body.pipeThrough(new DecompressionStream("gzip"))).text();
      if (!text.trimEnd().endsWith(`-- end: rows=${rows}`)) throw new StageError("verify_failed");
      // The selection: only the lease holder names its object as the export.
      await must(moveTo(env, l, "export_db", "export_files", ", db_key=?, db_rows=?, db_bytes=?, files=0, bytes=0", [key, rows, body.byteLength]));
      return;
    }
    case "export_files": {
      const page = await files.list({ prefix: tripPrefix(id), cursor: row.cursor ?? undefined, limit: FILES_PER_STEP });
      let n = 0;
      let bytes = 0;
      for (const o of page.objects) {
        const src = await files.get(o.key);
        if (!src) continue; // gone since the list: nothing to keep
        const buf = await src.arrayBuffer();
        const dest = `${prefix}files/${o.key.slice(tripPrefix(id).length)}`;
        try {
          await files.put(dest, buf, { httpMetadata: src.httpMetadata, customMetadata: src.customMetadata });
        } catch {
          throw new StageError("copy_failed");
        }
        const written = await files.head(dest);
        if (!written || written.size !== buf.byteLength) throw new StageError("verify_failed");
        n++;
        bytes += buf.byteLength;
      }
      // The page's counts and the cursor after it are saved together: a failure inside a page redoes that page only.
      if (page.truncated) await must(fenced(env, l, "cursor=?, files=files+?, bytes=bytes+?, updated_at=?, lease_until=?", [page.cursor, n, bytes, now.toISOString(), iso(Date.now() + LEASE_MS)], " AND stage='export_files'"));
      else await must(moveTo(env, l, "export_files", "export_manifest", ", files=files+?, bytes=bytes+?", [n, bytes]));
      return;
    }
    case "export_manifest": {
      const trip = await env.DB.prepare("SELECT id, hostname, settings, theme, theme_id, created_at, created_by, archived_at, archive_after_days FROM trips WHERE id=?").bind(id).first<Record<string, unknown>>();
      if (!trip) throw new StageError("export_failed");
      const manifest = {
        format: "trip-export/1",
        trip,
        settings: JSON.parse(String(trip.settings)) as TripSettings,
        exported_at: now.toISOString(),
        generation: l.generation,
        database: { key: dbKeyOf(row), rows: row.db_rows, bytes: row.db_bytes },
        files: { prefix: `${prefix}files/`, from: tripPrefix(id), count: row.files, bytes: row.bytes },
        roster_in: "the database export's header (-- roster: lines)",
      };
      const body = new TextEncoder().encode(JSON.stringify(manifest, null, 2));
      const key = `${prefix}manifest-${l.owner}.json`;
      await files.put(key, body, { httpMetadata: { contentType: "application/json" } });
      const written = await files.head(key);
      if (!written || written.size !== body.byteLength) throw new StageError("verify_failed");
      // The export is complete and checked. In one transaction, and only while this worker holds the lease and the trip is still the
      // archived, unrestored one: the manifest is selected and the trip leaves service. Only then is anything removed.
      const held = whileHeld(l, "export_manifest");
      const [left, moved] = await env.DB.batch([
        env.DB.prepare(`UPDATE trips SET life='deleting' WHERE id=? AND life='archived' AND ${held.sql} AND (restored_at IS NULL OR restored_at < (SELECT requested_at FROM trip_deletions WHERE trip_id=?))`).bind(id, ...held.binds, id),
        moveTo(env, l, "export_manifest", "remove_files", ", exported_at=?, manifest_key=?", [now.toISOString(), key], " AND EXISTS (SELECT 1 FROM trips WHERE id=? AND life='deleting')", [id]),
      ]);
      clearTripCache();
      if (!left.meta.changes || !moved.meta.changes) throw new Fenced();
      return;
    }
    case "remove_files": {
      for (const prefix of [tripPrefix(id), backupPrefix(id)]) {
        const page = await files.list({ prefix, limit: FILES_PER_STEP });
        if (page.objects.length) {
          try {
            await files.delete(page.objects.map((o) => o.key));
          } catch {
            throw new StageError("remove_failed");
          }
          return; // the next step lists again (after the lease is renewed)
        }
      }
      // Their second copies too (worker/file-copies.ts): what is left of a deleted trip is its export, for 30 days.
      await removeCopies(env, id).catch(() => {
        throw new StageError("remove_failed");
      });
      await must(moveTo(env, l, "remove_files", "remove_db"));
      return;
    }
    case "remove_db": {
      try {
        await tripAdmin(env, id).destroy(id);
      } catch {
        throw new StageError("remove_failed");
      }
      await must(moveTo(env, l, "remove_db", "remove_index"));
      return;
    }
    case "remove_index": {
      const at = now.toISOString();
      const held = whileHeld(l, "remove_index");
      // Each removal runs only while this worker holds the lease; the stage moves last, so the checks above it still see `remove_index`.
      const results = await env.DB.batch([
        env.DB.prepare(`DELETE FROM trip_members WHERE trip_id=? AND ${held.sql}`).bind(id, ...held.binds),
        env.DB.prepare(`DELETE FROM invitations WHERE trip_id=? AND ${held.sql}`).bind(id, ...held.binds),
        // Its early feature switches (roadmap O.11): a new trip given the same id later starts with none.
        env.DB.prepare(`DELETE FROM trip_switches WHERE trip_id=? AND ${held.sql}`).bind(id, ...held.binds),
        // The links its people looked up (each row is named by the trip, then a space: worker/link-preview.ts), for the same reason.
        env.DB.prepare(`DELETE FROM link_previews WHERE substr(url,1,?)=? AND ${held.sql}`).bind(id.length + 1, `${id} `, ...held.binds),
        env.DB.prepare(`DELETE FROM trips WHERE id=? AND life='deleting' AND ${held.sql}`).bind(id, ...held.binds),
        moveTo(env, l, "remove_index", "done", ", deleted_at=?, export_expires_at=?", [at, iso(now.getTime() + EXPORT_KEEP_DAYS * DAY)]),
      ]);
      clearTripCache();
      clearBookingAddressCache();
      if (!results.at(-1)?.meta.changes) throw new Fenced();
      return;
    }
    default:
      return;
  }
}

/**
 * Work on one delete until it is done, out of time, fenced off, or a stage fails. Never throws: a failure is kept on the row and
 * logged, and the next call carries on. Returns the row as it is afterwards.
 *
 * Every write this worker makes carries its lease (generation and owner id) and changes nothing once the lease is someone else's
 * (N7). The lease is renewed before each step and by each step's commit; the time budget only decides when to stop, it is not what
 * keeps two workers apart.
 */
export async function advanceDeletion(env: Env, tripId: string, now = new Date(), budgetMs = STEP_BUDGET_MS): Promise<DeletionRow | null> {
  if (!env.FILES) return null;
  const read = () => env.DB.prepare("SELECT * FROM trip_deletions WHERE trip_id=?").bind(tripId).first<DeletionRow>();
  const t0 = Date.now();
  const l = await lease(env, tripId);
  if (!l) return read();
  let stage: DeleteStage | undefined;
  try {
    for (;;) {
      const row = await env.DB.prepare(`SELECT * FROM trip_deletions WHERE ${FENCE}`).bind(...fenceBinds(l)).first<DeletionRow>();
      if (!row) throw new Fenced();
      stage = row.stage;
      if (row.stage === "done" || row.stage === "purged") return row;
      await must(fenced(env, l, "lease_until=?", [iso(Date.now() + LEASE_MS)]));
      try {
        await step(env, l, row, now);
      } catch (e) {
        if (e instanceof Fenced) throw e;
        const code = e instanceof StageError ? e.code : "export_failed";
        await fenced(env, l, "attempts=attempts+1, last_error=?, updated_at=?", [code, iso(Date.now())]).run();
        log.error("trip.delete_failed", e, { trip: tripId, stage: row.stage, reason: code });
        return read();
      }
      const after = await read();
      if (after && after.stage !== row.stage) log.info("trip.delete_stage", { trip: tripId, stage: after.stage });
      if (Date.now() - t0 > budgetMs) return after;
    }
  } catch (e) {
    if (!(e instanceof Fenced)) throw e;
    log.info("trip.delete_fenced", { trip: tripId, ...(stage ? { stage } : {}) });
    return read();
  } finally {
    // Let go of the lease only if it is still this worker's: never a successor's.
    await fenced(env, l, "lease_until=NULL, lease_owner=NULL")
      .run()
      .catch(() => undefined);
  }
}

/**
 * The timer's step for deletes: carry on with one unfinished delete (a failure midway is resumed here; a void one, its trip restored
 * before 0088, is closed as cancelled), then remove the exports kept longer than EXPORT_KEEP_DAYS. Returns how many deletes it worked
 * on and exports it removed.
 */
export async function deletionTick(env: Env, now = new Date()): Promise<number> {
  if (!env.FILES) return 0;
  let n = 0;
  // One read for both kinds of work (the tick's shared-database budget, worker/d1-load.test.ts).
  const { results } = await env.DB.prepare(
    "SELECT trip_id, stage FROM trip_deletions WHERE stage NOT IN ('done','purged') OR (stage='done' AND export_expires_at <= ?1) ORDER BY stage='done', updated_at LIMIT 2",
  )
    .bind(now.toISOString())
    .all<{ trip_id: string; stage: DeleteStage }>();
  const open = results.find((r) => r.stage !== "done");
  if (open) {
    // The lease checks the trip's life too (MAY_WORK), so a void delete is never carried on; closing it stops it coming back each tick.
    if (!(await cancelVoidDeletion(env, open.trip_id, now.getTime()))) await advanceDeletion(env, open.trip_id, now, 10_000);
    n++;
  }
  const expired = results.find((r) => r.stage === "done");
  if (expired) {
    const prefix = archivePrefix(expired.trip_id);
    for (let i = 0; i < 20; i++) {
      const page = await env.FILES.list({ prefix, limit: 100 });
      if (!page.objects.length) {
        await env.DB.prepare("UPDATE trip_deletions SET stage='purged', purged_at=?1, updated_at=?1 WHERE trip_id=?2 AND stage='done'").bind(now.toISOString(), expired.trip_id).run();
        log.info("trip.delete_stage", { trip: expired.trip_id, stage: "purged" });
        break;
      }
      await env.FILES.delete(page.objects.map((o) => o.key));
    }
    n++;
  }
  return n;
}

// ---------- writes that a delete may overtake (Q.2 N3, Q.17) ----------

/**
 * Remove again what a late write left of a trip whose data the delete has removed or is removing (`life='deleting'`, or no row): every
 * object under trips/<id>/ and backups/<id>/, and the trip's database, which a late write re-creates by addressing it (a Durable Object
 * runs its migrations when first called). Only called after the fence said `trip_removing` or `not_found`: the delete's export is
 * complete and selected by then, so nothing here is the only copy of anything.
 */
export async function clearRemovedTrip(env: Env, tripId: string): Promise<void> {
  try {
    if (env.FILES)
      for (const prefix of [tripPrefix(tripId), backupPrefix(tripId)])
        for (let i = 0; i < 20; i++) {
          const page = await env.FILES.list({ prefix, limit: 1000 });
          if (!page.objects.length) break;
          await env.FILES.delete(page.objects.map((o) => o.key));
        }
    await removeCopies(env, tripId);
    await tripAdmin(env, tripId).destroy(tripId);
  } catch (e) {
    log.error("trip.delete_failed", e, { trip: tripId, stage: "remove_files", reason: "remove_failed" });
  }
}

export type FencedResult<T> = { ok: true; value: T } | { ok: false; why: WriteRefusal; wrote: boolean };

/**
 * THE FENCED WRITE (Q.2 N3; Q.17 R-a): ask the target-trip fence (`tripWriteRefusal`, fresh from the shared database) just before a write,
 * then again after it. The rule, in one place for every write that can outlast the archive guard's settle time (an upload's body, a
 * portal write naming its trip by id):
 *
 *   before: any refusal (archived, delete open, removing, gone) -> nothing is written. An operator putting lost files back may do so for an
 *           archived trip (`archivedBefore: "allow"`).
 *   after, open             -> the write was durable before this read; any later archive, and so any delete's export, comes after it.
 *   after, archived, no delete (`archivedAfter: "keep"`) -> the same: no delete has begun, so its export will hold the write. A trip-host
 *                              write keeps it; the portal's upload refuses (`"undo"`) as it always has.
 *   after, delete open      -> refused; `undo` runs if given (the database export may be taken already). What it left is removed with the
 *                              trip: the trip leaves service only after this read, so the delete's removal lists the files after the write.
 *   after, removing or gone -> refused; the delete may have listed the files and destroyed the database before the write landed, so
 *                              `clearRemovedTrip` removes them again. Nothing is written to the trip's database (`undo` is not run).
 */
export async function fencedWrite<T>(env: Env, tripId: string, write: () => Promise<T>, opts: { archivedAfter: "keep" | "undo"; archivedBefore?: "allow"; undo?: (value: T) => Promise<void> }): Promise<FencedResult<T>> {
  const before = await tripWriteRefusal(env, tripId);
  if (before && !(before === "trip_archived" && opts.archivedBefore === "allow")) return { ok: false, why: before, wrote: false };
  const value = await write();
  const after = await tripWriteRefusal(env, tripId);
  if (!after || (after === "trip_archived" && opts.archivedAfter === "keep")) return { ok: true, value };
  const cleared = after === "trip_removing" || after === "not_found";
  if (cleared) await clearRemovedTrip(env, tripId);
  else await opts.undo?.(value).catch((e) => log.warn("r2.delete_failed", { count: 1, queued: false }, { err: e }));
  log.info("trip.late_write_refused", { trip: tripId, reason: after, cleared });
  return { ok: false, why: after, wrote: true };
}

/**
 * A trip-host upload, fenced (Q.17 R-a): `write` is everything the route does after it has read its body, and returns the route's answer.
 * Refused before or after (above): 409 `trip_archived` or `trip_deleting`, whatever `write` answered.
 */
export async function fencedTripWrite(c: Ctx, write: () => Promise<Response>): Promise<Response> {
  const trip = currentTrip();
  if (!trip) return write();
  const r = await fencedWrite(c.env, trip.id, write, { archivedAfter: "keep" });
  return r.ok ? r.value : refuseTripWrite(c, r.why);
}

/** The deletes the admin page lists: in progress, done (with when the export goes), cancelled, and purged. */
export async function listDeletions(env: Pick<Env, "DB">): Promise<DeletionRow[]> {
  return (await env.DB.prepare("SELECT * FROM trip_deletions ORDER BY requested_at DESC LIMIT 100").all<DeletionRow>()).results;
}
