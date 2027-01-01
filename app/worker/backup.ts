/**
 * Daily backups of every trip's database to R2 (roadmap 1.7): `backups/<tripId>/<YYYY-MM-DD>.sql.gz`, the export of
 * worker/trip-db/export-stream.ts (a snapshot, `sqlite3`-loadable) compressed with CompressionStream.
 *
 * Budget. The platform step runs inside the 5-minute tick, after every trip's own step, and takes at most
 * MAX_TRIPS_PER_TICK trips: 1. A day has 288 ticks, so up to 288 trips get their daily backup. One backup costs about
 * 4 + (size in MB / 1) Durable Object calls (begin, one per ~1 MB page, end, bookmark) plus 2 R2 calls (put, list for pruning)
 * and 4-6 D1 queries (two are the delete fence's reads, before and after the put: `backupTrip`); a 5 MB trip is ~12 subrequests, a 20 MB one ~27. The Free plan allows 50 subrequests per invocation and
 * a busy tick already makes ~58 (docs/roadmap.md, 1.6), so `backupTick` leaves a trip for a later tick when `d1Room` says the
 * shared database's budget is short, and the cost is unmeasured on a real deploy.
 *
 * Which trip: the one whose last backup is oldest, among those not backed up today (UTC) and not tried within the hour.
 * Unchanged since the last backup (same point-in-time bookmark, and the same people: the file's header names them, and they live in
 * the shared database, which the bookmark says nothing of): no new file, just today's check recorded. The bookmark
 * exists only on a deployed Durable Object; locally there is none and every trip is backed up daily.
 *
 * Retention: RETENTION_DAYS. Pruning never deletes a trip's newest backup, so a trip nobody has touched keeps its last one.
 * `backups/` is reachable only from here and from worker/admin-trip-db.ts: tripFiles()/sharedFiles() (worker/files.ts) are
 * confined to `trips/<id>/` and `shared/`, and a test fails if any other module reaches the bucket.
 */
import { d1Defer, d1Room, d1Usage } from "./d1-budget";
import type { Env } from "./env";
import { log } from "./log";
import { exportRoster } from "./accounts";
import { exportSqlStream } from "./trip-db/export-stream";
import { tripAdmin } from "./trip-db/remote-d1";
import { tripWriteRefusal, type WriteRefusal } from "./trip-life-guard";

export const BACKUP_PREFIX = "backups/";
export const RETENTION_DAYS = 30;
export const MAX_TRIPS_PER_TICK = 1;
/** A trip that failed is not retried for this long. */
export const RETRY_AFTER_MS = 60 * 60 * 1000;
/** A backup larger than this, compressed, is refused (it is held in memory to be written with a known length). */
export const MAX_BACKUP_BYTES = 64 * 1024 * 1024;

export const backupPrefix = (tripId: string) => `${BACKUP_PREFIX}${tripId}/`;
export const backupKey = (tripId: string, date: string) => `${backupPrefix(tripId)}${date}.sql.gz`;
export const utcDate = (t: Date) => t.toISOString().slice(0, 10);
export const isBackupDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

/** Gzip a stream into one buffer, refusing to grow past `max`. */
export async function gzipToBytes(source: ReadableStream<Uint8Array>, max = MAX_BACKUP_BYTES): Promise<Uint8Array> {
  const reader = source.pipeThrough(new CompressionStream("gzip")).getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new Error(`backup is larger than ${max} bytes compressed`);
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

export interface BackupInfo {
  date: string;
  key: string;
  size: number;
  uploaded: string;
}

/** The backups held for a trip, newest first. */
export async function listBackups(env: Pick<Env, "FILES">, tripId: string): Promise<BackupInfo[]> {
  if (!env.FILES) throw new Error("File storage isn't set up");
  const out: BackupInfo[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.FILES.list({ prefix: backupPrefix(tripId), cursor });
    for (const o of page.objects) {
      const date = o.key.slice(backupPrefix(tripId).length).replace(/\.sql\.gz$/, "");
      if (isBackupDate(date)) out.push({ date, key: o.key, size: o.size, uploaded: o.uploaded.toISOString() });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out.sort((a, b) => (a.date < b.date ? 1 : -1));
}

/** Delete backups older than the retention, except the newest one. Returns how many. */
export async function pruneBackups(env: Pick<Env, "FILES">, tripId: string, now = new Date()): Promise<number> {
  const all = await listBackups(env, tripId);
  const cutoff = utcDate(new Date(now.getTime() - RETENTION_DAYS * 86_400_000));
  const old = all.slice(1).filter((b) => b.date < cutoff);
  if (old.length) await env.FILES!.delete(old.map((b) => b.key));
  return old.length;
}

/** A backup refused because the trip's delete is open or done (Q.17 R-c): nothing is left of it. */
export class BackupRefused extends Error {
  constructor(readonly why: Exclude<WriteRefusal, "trip_archived">) {
    super(`backup refused: ${why}`);
  }
}

/**
 * Export one trip, compress it and write today's file. Overwrites a file from earlier today.
 *
 * Fenced against a delete (Q.17 R-c). A delete exports the trip itself, so no backup is begun once one is open (`BackupRefused`). One
 * begun before may end after the delete's removal listed `backups/<id>/` (a large export takes a while), which would leave a deleted
 * trip's whole database in the bucket outside its export, kept by nothing. So the fence is asked again once the file is written: if a
 * delete opened meanwhile, the file just written is removed here, whatever stage the delete is at, and if the trip's data is already
 * being removed, so is the database this backup's export re-created by opening it. An archived trip is still backed up.
 * `people`: the members to name in the file, when the caller has read them (the tick, whose mark must speak for what was written).
 */
export async function backupTrip(env: Env, tripId: string, now = new Date(), people?: Roster): Promise<{ key: string; rows: number; bytes: number }> {
  if (!env.FILES) throw new Error("File storage isn't set up");
  const before = await tripWriteRefusal(env, tripId);
  if (before && before !== "trip_archived") throw new BackupRefused(before);
  let rows = 0;
  const body = await gzipToBytes(exportSqlStream(tripAdmin(env, tripId), { pageBytes: 4_000_000, roster: people ?? (await exportRoster(env, tripId)), onDone: (s) => (rows = s.rows) }));
  const key = backupKey(tripId, utcDate(now));
  await env.FILES.put(key, body, { httpMetadata: { contentType: "application/gzip" }, customMetadata: { rows: String(rows), exportedAt: now.toISOString() } });
  const after = await tripWriteRefusal(env, tripId);
  if (after && after !== "trip_archived") {
    await env.FILES.delete(key);
    if (after !== "trip_deleting") await tripAdmin(env, tripId).destroy(tripId);
    log.info("trip.late_write_refused", { trip: tripId, reason: after, cleared: after !== "trip_deleting" });
    throw new BackupRefused(after);
  }
  return { key, rows, bytes: body.byteLength };
}

interface Due {
  id: string;
  last_backup_mark: string | null;
}

/** A backup put off for lack of D1 queries: counted in the tick's summary line (cron.deferred) and logged here. */
function deferBackup(env: Env): number {
  d1Defer(env);
  const use = d1Usage(env);
  log.warn("backup.deferred", { queries: use?.used ?? 0, limit: use?.limit ?? 0 });
  return 0;
}

type Roster = Awaited<ReturnType<typeof exportRoster>>;
/** What `last_backup_mark` holds: the database's bookmark and a short hash of the trip's people. */
export async function backupMark(bookmark: string, roster: Roster): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(roster))));
  return `${bookmark}|${[...hash.slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** The cron step: back up the trips that are due, at most MAX_TRIPS_PER_TICK. Returns how many files it wrote. */
export async function backupTick(env: Env, now = new Date()): Promise<number> {
  if (!env.FILES || String(env.BACKUPS ?? "").toLowerCase() === "off") return 0;
  // Room for the one query that asks which trips are due; with none, whether anything waits is unknown, so say so.
  if (!d1Room(env, 1)) return deferBackup(env);
  const today = utcDate(now);
  const retryBefore = new Date(now.getTime() - RETRY_AFTER_MS).toISOString();
  const due = (
    await env.DB.prepare(
      `SELECT id, last_backup_mark FROM trips
       WHERE life<>'deleting' AND NOT EXISTS (SELECT 1 FROM trip_deletions d WHERE d.trip_id=trips.id AND d.stage NOT IN ('done','purged')) AND (last_backup_at IS NULL OR substr(last_backup_at,1,10) < ?1) AND (backup_attempt_at IS NULL OR backup_attempt_at < ?2)
       ORDER BY COALESCE(last_backup_at,''), id LIMIT ?3`,
    )
      .bind(today, retryBefore, MAX_TRIPS_PER_TICK)
      .all<Due>()
  ).results;
  // The backup itself needs about 8 more shared-database queries; a trip that is due and cannot be covered waits for a later tick.
  if (due.length && !d1Room(env, 8)) return deferBackup(env);
  let written = 0;
  for (const t of due) {
    const stamp = now.toISOString();
    await env.DB.prepare("UPDATE trips SET backup_attempt_at=? WHERE id=?").bind(stamp, t.id).run();
    try {
      const admin = tripAdmin(env, t.id);
      const at = await admin.bookmark();
      const people = await exportRoster(env, t.id);
      const mark = at.available ? await backupMark(at.bookmark, people) : null;
      if (mark !== null && mark === t.last_backup_mark) {
        await env.DB.prepare("UPDATE trips SET last_backup_at=? WHERE id=?").bind(stamp, t.id).run(); // unchanged since the last backup: checked today, nothing to write
        continue;
      }
      const done = await backupTrip(env, t.id, now, people);
      const pruned = await pruneBackups(env, t.id, now).catch(() => 0);
      await env.DB.prepare("UPDATE trips SET last_backup_at=?, last_backup_mark=? WHERE id=?").bind(stamp, mark, t.id).run();
      log.info("backup.written", { trip: t.id, rows: done.rows, bytes: done.bytes, pruned });
      written++;
    } catch (e) {
      if (!(e instanceof BackupRefused)) log.error("backup.failed", e, { trip: t.id });
    }
  }
  return written;
}
