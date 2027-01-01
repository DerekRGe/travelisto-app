/**
 * A second copy of every file, in a bucket of its own (`FILES_COPY`, decided 2027-01-01). The daily backup (worker/backup.ts) holds a
 * trip's database, not its tickets, journal photos and published plans, and it is written to the same bucket as they are: one mistake
 * there would take both. So once a day each trip's files and its database backups are compared with the copy bucket, and what is new
 * is copied. R2 keeps no old versions, and its durability says nothing about a file deleted by mistake.
 *
 * A copy is named `<the file's key>@<its etag>`: a file replaced under the same key gets a second copy, never one written over the
 * first. A copy whose file is gone, or has another etag now, is kept COPY_KEEP_DAYS from the day that was first seen (`file_copy_gone`),
 * then removed.
 *
 * Too many gone at once (`tooManyGone`): more than half of a trip's files missing looks like an accident, not like people deleting. No
 * old copy is removed then, and each day's check says so in the log (`backup.files_held`), until they are restored or an operator says
 * the files were meant to go (`releaseCopies`).
 *
 * Budget: one trip a tick, at most FILES_PER_TICK files (each a get and a put), fewer on Workers Free. A trip with more goes on next
 * tick: what is already copied is seen in the list, so nothing else is kept about where it stopped.
 *
 * With no FILES_COPY bound nothing here runs, and nothing else changes. `BACKUPS=off` stops it too. A trip's delete removes its
 * copies (worker/trip-life.ts); the delete's own export is not copied, since it is meant to go after 30 days.
 */
import { backupPrefix, RETENTION_DAYS, utcDate } from "./backup";
import { D1_QUERY_LIMIT_FREE, d1Defer, d1Room } from "./d1-budget";
import type { Env } from "./env";
import { SHARED_PREFIX, tripPrefix } from "./files";
import { log } from "./log";
import { tripWriteRefusal } from "./trip-life-guard";

export const COPY_KEEP_DAYS = RETENTION_DAYS;
export const FILES_PER_TICK = 30;
const FILES_PER_TICK_FREE = 5;
/** Stop starting new copies in a tick past this many bytes: each file is held in memory while it is copied. */
const BYTES_PER_TICK = 60 * 1024 * 1024;
const AT_ONCE = 3;
const RETRY_AFTER_MS = 60 * 60_000;
/** From this hour (UTC) a trip's files are copied even if today's database backup has not been written. */
const LATEST_HOUR = 3;
const MAX_PAGES = 50;
/** Files that belong to no trip (shared/). A trip's id never holds a colon. */
export const SHARED_OWNER = ":shared";

/** A get, a put and a check each: what one call of the Worker can do on its plan. */
const perCall = (env: Env) => ((Number(env.D1_QUERY_LIMIT) || D1_QUERY_LIMIT_FREE) > D1_QUERY_LIMIT_FREE ? FILES_PER_TICK : FILES_PER_TICK_FREE);

type Bound = Env & { FILES: R2Bucket; FILES_COPY: R2Bucket };
export const copiesOn = (env: Env): env is Bound => !!env.FILES && !!env.FILES_COPY;

const prefixesOf = (owner: string) => (owner === SHARED_OWNER ? [SHARED_PREFIX] : [tripPrefix(owner), backupPrefix(owner)]);
const copyKey = (key: string, etag: string) => `${key}@${etag}`;
const sourceKey = (copy: string) => copy.slice(0, copy.lastIndexOf("@"));

/** Every object under the owner's prefixes. Throws rather than give part of a list: a file missing from it would count as gone. */
async function listAll(bucket: R2Bucket, owner: string): Promise<R2Object[]> {
  const out: R2Object[] = [];
  for (const prefix of prefixesOf(owner)) {
    let cursor: string | undefined;
    for (let pages = 0; ; pages++) {
      if (pages >= MAX_PAGES) throw new Error("too many files to list");
      const page = await bucket.list({ prefix, cursor });
      out.push(...page.objects);
      if (!page.truncated) break;
      cursor = page.cursor;
    }
  }
  return out;
}

/** Copy one object between the buckets and check what was written. False: it was gone by the time it was read. */
async function copyObject(from: R2Bucket, key: string, to: R2Bucket, name: (o: R2Object) => string, onlyNew = false): Promise<boolean> {
  const src = await from.get(key);
  if (!src) return false;
  const body = await src.arrayBuffer();
  const dest = name(src);
  const put = await to.put(dest, body, { httpMetadata: src.httpMetadata, customMetadata: src.customMetadata, ...(onlyNew ? { onlyIf: { etagDoesNotMatch: "*" } } : {}) });
  if (!put && onlyNew) return false; // someone put it back meanwhile
  const written = await to.head(dest);
  if (!written || written.size !== body.byteLength) throw new Error("a copy does not match its file");
  return true;
}

/** Run `work` over the items, a few at a time. */
async function inGroups<T>(items: readonly T[], work: (item: T) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < items.length; i += AT_ONCE) await Promise.all(items.slice(i, i + AT_ONCE).map(work));
}

interface Compared {
  /** Files with no copy of what they hold now. */
  missing: R2Object[];
  /** Copies of what is there now. */
  current: R2Object[];
  /** Copies whose file is gone or holds something else now. */
  old: R2Object[];
  /** The keys that have a file now. */
  live: Set<string>;
}
async function compare(env: Bound, owner: string): Promise<Compared> {
  // The files first: one added between the two lists is then simply copied tomorrow, never taken for gone.
  const files = await listAll(env.FILES, owner);
  const copies = await listAll(env.FILES_COPY, owner);
  const wanted = new Set(files.map((f) => copyKey(f.key, f.etag)));
  const held = new Set(copies.map((c) => c.key));
  return {
    missing: files.filter((f) => !held.has(copyKey(f.key, f.etag))),
    current: copies.filter((c) => wanted.has(c.key)),
    old: copies.filter((c) => !wanted.has(c.key)),
    live: new Set(files.map((f) => f.key)),
  };
}

/** More than half of the files are gone, and at least five. Database backups do not count: the oldest goes every day. */
export function tooManyGone(old: readonly { key: string }[], live: ReadonlySet<string>): boolean {
  const counts = (key: string) => !key.startsWith("backups/");
  const gone = new Set(old.map((c) => sourceKey(c.key)).filter((k) => counts(k) && !live.has(k))).size;
  return gone >= 5 && gone > [...live].filter(counts).length;
}

/** Remove the owner's old copies that were first seen gone before `before`. Only those in `old`: one whose file is back stays. */
async function removeOld(env: Bound, owner: string, old: readonly R2Object[], before: string): Promise<number> {
  const due = new Set((await env.DB.prepare("SELECT copy_key FROM file_copy_gone WHERE owner=? AND gone_at<?").bind(owner, before).all<{ copy_key: string }>()).results.map((r) => r.copy_key));
  const keys = old.map((c) => c.key).filter((k) => due.has(k));
  for (let i = 0; i < keys.length; i += 1000) await env.FILES_COPY.delete(keys.slice(i, i + 1000));
  if (keys.length) await env.DB.prepare("DELETE FROM file_copy_gone WHERE copy_key IN (SELECT value FROM json_each(?))").bind(JSON.stringify(keys)).run();
  return keys.length;
}
const keepFrom = (now: Date) => new Date(now.getTime() - COPY_KEEP_DAYS * 86_400_000).toISOString();

/** A trip's delete may have begun while its files were being copied: then nothing of it may be left here. */
async function overtaken(env: Bound, owner: string): Promise<boolean> {
  if (owner === SHARED_OWNER) return false;
  const why = await tripWriteRefusal(env, owner);
  if (!why || why === "trip_archived") return false;
  if (why !== "trip_deleting") await removeCopies(env, owner);
  return true;
}

/** Remove every copy of a trip that is being deleted, and what is known of them. */
export async function removeCopies(env: Env, tripId: string): Promise<void> {
  if (env.FILES_COPY)
    for (const prefix of prefixesOf(tripId))
      for (;;) {
        const page = await env.FILES_COPY.list({ prefix, limit: 1000 });
        if (!page.objects.length) break;
        await env.FILES_COPY.delete(page.objects.map((o) => o.key));
      }
  await env.DB.batch(["file_copy_runs", "file_copy_gone"].map((t) => env.DB.prepare(`DELETE FROM ${t} WHERE owner=?`).bind(tripId)));
}

/** The cron step: one trip's files, or some of them. Returns how many files it copied. */
export async function fileCopyTick(env: Env, now = new Date()): Promise<number> {
  if (!copiesOn(env) || String(env.BACKUPS ?? "").toLowerCase() === "off") return 0;
  if (!d1Room(env, 10)) {
    d1Defer(env);
    return 0;
  }
  const today = utcDate(now);
  // After the day's database backup, so that is copied the same day; but not never, when a backup cannot be written.
  const due = await env.DB.prepare(
    `SELECT o.id FROM (
       SELECT id, last_backup_at FROM trips WHERE life<>'deleting' AND NOT EXISTS (SELECT 1 FROM trip_deletions d WHERE d.trip_id=trips.id AND d.stage NOT IN ('done','purged'))
       UNION ALL SELECT '${SHARED_OWNER}', ?1) o
     LEFT JOIN file_copy_runs r ON r.owner=o.id
     WHERE (r.checked_on IS NULL OR r.checked_on<?1) AND (r.failed_at IS NULL OR r.failed_at<?2) AND (?3 OR substr(o.last_backup_at,1,10)=?1)
     ORDER BY COALESCE(r.checked_on,''), o.id LIMIT 1`,
  )
    .bind(today, new Date(now.getTime() - RETRY_AFTER_MS).toISOString(), now.getUTCHours() >= LATEST_HOUR ? 1 : 0)
    .first<{ id: string }>();
  if (!due) return 0;
  const owner = due.id;
  const trip = owner === SHARED_OWNER ? "shared" : owner;
  try {
    const seen = await compare(env, owner);
    const room = perCall(env);
    const batch: R2Object[] = [];
    let bytes = 0;
    for (const f of seen.missing) {
      if (batch.length >= room || (batch.length && bytes + f.size > BYTES_PER_TICK)) break;
      batch.push(f);
      bytes += f.size;
    }
    await inGroups(batch, (f) => copyObject(env.FILES, f.key, env.FILES_COPY, (o) => copyKey(o.key, o.etag)));
    if (await overtaken(env, owner)) return 0;
    if (batch.length < seen.missing.length) return batch.length; // the rest next tick
    // Everything there now has its copy. What no longer has a file is noted from today; what came back is forgotten.
    const old = JSON.stringify(seen.old.map((c) => c.key));
    await env.DB.batch([
      env.DB.prepare("DELETE FROM file_copy_gone WHERE owner=? AND copy_key NOT IN (SELECT value FROM json_each(?))").bind(owner, old),
      env.DB.prepare("INSERT OR IGNORE INTO file_copy_gone (copy_key, owner, gone_at) SELECT value, ?, ? FROM json_each(?)").bind(owner, now.toISOString(), old),
    ]);
    const fresh = (await env.DB.prepare("SELECT copy_key AS key FROM file_copy_gone WHERE owner=?1 AND gone_at>COALESCE((SELECT released_at FROM file_copy_runs WHERE owner=?1),'')").bind(owner).all<{ key: string }>()).results;
    const held = tooManyGone(fresh, seen.live);
    const removed = held ? 0 : await removeOld(env, owner, seen.old, keepFrom(now));
    const total = seen.current.reduce((n, c) => n + c.size, bytes);
    await env.DB.prepare(
      `INSERT INTO file_copy_runs (owner, checked_on, failed_at, files, bytes, held) VALUES (?1,?2,NULL,?3,?4,?5)
       ON CONFLICT(owner) DO UPDATE SET checked_on=excluded.checked_on, failed_at=NULL, files=excluded.files, bytes=excluded.bytes, held=excluded.held`,
    )
      .bind(owner, today, seen.current.length + batch.length, total, held ? 1 : 0)
      .run();
    if (held) log.error("backup.files_held", undefined, { trip, count: seen.old.length });
    if (batch.length || removed) log.info("backup.files_copied", { trip, count: batch.length, bytes, pruned: removed });
    return batch.length;
  } catch (e) {
    log.error("backup.files_failed", e, { trip });
    await env.DB.prepare("INSERT INTO file_copy_runs (owner, failed_at) VALUES (?,?) ON CONFLICT(owner) DO UPDATE SET failed_at=excluded.failed_at").bind(owner, now.toISOString()).run();
    return 0;
  }
}

// ---------- the operator's side (worker/admin-trip-db.ts, `npm run trip-db -- files-...`) ----------

export interface CopyStatus {
  checked_on: string | null;
  files: number;
  bytes: number;
  /** Copies kept of files that are gone or were replaced. */
  old: number;
  held: boolean;
}
const NEVER: CopyStatus = { checked_on: null, files: 0, bytes: 0, old: 0, held: false };
/** What is held of the trip's own files, and of the shared ones (a restore and a release cover both). */
export async function copyStatus(env: Env, tripId: string): Promise<CopyStatus & { shared: CopyStatus }> {
  const { results } = await env.DB.prepare("SELECT owner, checked_on, files, bytes, held, (SELECT COUNT(*) FROM file_copy_gone g WHERE g.owner=r.owner) AS old FROM file_copy_runs r WHERE owner IN (?,?)")
    .bind(tripId, SHARED_OWNER)
    .all<Omit<CopyStatus, "held"> & { owner: string; held: number }>();
  const of = (id: string): CopyStatus => {
    const r = results.find((x) => x.owner === id);
    return r ? { checked_on: r.checked_on, files: r.files, bytes: r.bytes, old: r.old, held: !!r.held } : NEVER;
  };
  return { ...of(tripId), shared: of(SHARED_OWNER) };
}

/**
 * Put back the files of a trip (and the shared ones) that went missing on or after `since`, each from its newest copy. Never over a file
 * that is there: a file replaced by another version keeps the new one. `dry`: only count. A few a call; `left` says how
 * many are still to do.
 */
export async function restoreCopies(env: Env, tripId: string, since: string, dry: boolean): Promise<{ missing: number; bytes: number; restored: number; left: number }> {
  if (!copiesOn(env)) throw new Error("No second copy of the files is set up");
  const best = new Map<string, R2Object>();
  for (const owner of [tripId, SHARED_OWNER]) {
    const { old, live } = await compare(env, owner);
    const before = new Set((await env.DB.prepare("SELECT copy_key FROM file_copy_gone WHERE owner=? AND gone_at<?").bind(owner, since).all<{ copy_key: string }>()).results.map((r) => r.copy_key));
    for (const c of old) {
      const key = sourceKey(c.key);
      if (live.has(key) || before.has(c.key)) continue;
      const other = best.get(key);
      if (!other || other.uploaded < c.uploaded) best.set(key, c);
    }
  }
  const all = [...best];
  const bytes = all.reduce((n, [, c]) => n + c.size, 0);
  if (dry) return { missing: all.length, bytes, restored: 0, left: all.length };
  const some = all.slice(0, perCall(env));
  await inGroups(some, ([key, c]) => copyObject(env.FILES_COPY, c.key, env.FILES, () => key, true));
  return { missing: all.length, bytes, restored: some.length, left: all.length - some.length };
}

/** The files missing now, the trip's and the shared ones, were meant to go: remove the old copies past their time, and let the rest go at theirs. */
export async function releaseCopies(env: Env, tripId: string, now = new Date()): Promise<number> {
  if (!copiesOn(env)) throw new Error("No second copy of the files is set up");
  let removed = 0;
  for (const owner of [tripId, SHARED_OWNER]) {
    await env.DB.prepare("INSERT INTO file_copy_runs (owner, released_at) VALUES (?,?) ON CONFLICT(owner) DO UPDATE SET released_at=excluded.released_at, held=0").bind(owner, now.toISOString()).run();
    removed += await removeOld(env, owner, (await compare(env, owner)).old, keepFrom(now));
  }
  return removed;
}
