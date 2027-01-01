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
/** A call starts no more copies past this many bytes. */
const BYTES_PER_TICK = 60 * 1024 * 1024;
/** Each file is held in memory while it is copied (a Worker has 128 MB): at most this many at once, and this many bytes unless one is larger alone. */
const AT_ONCE = 3;
const BYTES_AT_ONCE = 40 * 1024 * 1024;
/** Names in one statement: D1 takes 2 MB in a value, and a name can be 1 KB. */
const KEYS_PER_STATEMENT = 1000;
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
/** What `copyKey` makes. Anything else in the copy bucket was not put there by this module, and is never removed by its clean-up. */
const IS_COPY = /@[0-9a-f]{32}(-\d+)?$/;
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

/** The first of them that one call can copy. */
function firstOf<T>(env: Env, items: readonly T[], size: (item: T) => number): T[] {
  const out: T[] = [];
  let bytes = 0;
  for (const it of items) {
    if (out.length >= perCall(env) || (out.length && bytes + size(it) > BYTES_PER_TICK)) break;
    out.push(it);
    bytes += size(it);
  }
  return out;
}

/**
 * Run `work` over the items, a few at a time, by number and by size. When one fails, the others begun with it end first: the caller then
 * asks whether the trip is being deleted, and a write still on its way would land after that.
 */
async function inGroups<T>(items: readonly T[], size: (item: T) => number, work: (item: T) => Promise<unknown>): Promise<void> {
  const run = async (some: T[]) => {
    const failed = (await Promise.allSettled(some.map(work))).find((r) => r.status === "rejected");
    if (failed) throw failed.reason;
  };
  let group: T[] = [];
  let bytes = 0;
  for (const it of items) {
    if (group.length && (group.length >= AT_ONCE || bytes + size(it) > BYTES_AT_ONCE)) {
      await run(group);
      group = [];
      bytes = 0;
    }
    group.push(it);
    bytes += size(it);
  }
  await run(group);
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
  // A copy's name always differs from its file's. A file listed on both sides means FILES_COPY names the files' own bucket: then every
  // file would look like an old copy, and be removed in the end.
  if (files.some((f) => held.has(f.key))) throw new Error("FILES_COPY is the same bucket as FILES");
  return {
    missing: files.filter((f) => !held.has(copyKey(f.key, f.etag))),
    current: copies.filter((c) => wanted.has(c.key)),
    old: copies.filter((c) => !wanted.has(c.key) && IS_COPY.test(c.key)),
    live: new Set(files.map((f) => f.key)),
  };
}

/** More than half of the files are gone, and at least five. Database backups do not count: the oldest goes every day. */
export function tooManyGone(old: readonly { key: string }[], live: ReadonlySet<string>): boolean {
  const counts = (key: string) => !key.startsWith("backups/");
  const gone = new Set(old.map((c) => sourceKey(c.key)).filter((k) => counts(k) && !live.has(k))).size;
  return gone >= 5 && gone > [...live].filter(counts).length;
}

/** Every old copy's first day gone, by its key. One whose file is back is forgotten; one not seen gone before is noted from `now`.
 * Null: there were too many for this many statements, and the next call goes on from here. */
async function noteGone(env: Bound, owner: string, old: readonly R2Object[], now: Date, statements = Number.POSITIVE_INFINITY): Promise<Map<string, string> | null> {
  const known = new Map((await env.DB.prepare("SELECT copy_key, gone_at FROM file_copy_gone WHERE owner=?").bind(owner).all<{ copy_key: string; gone_at: string }>()).results.map((r) => [r.copy_key, r.gone_at]));
  const keys = new Set(old.map((c) => c.key));
  const back = chunks([...known.keys()].filter((k) => !keys.has(k)));
  const fresh = chunks([...keys].filter((k) => !known.has(k)));
  const at = now.toISOString();
  for (const some of back.slice(0, statements)) await forget(env, some);
  for (const some of fresh.slice(0, Math.max(0, statements - back.length))) await env.DB.prepare("INSERT OR IGNORE INTO file_copy_gone (copy_key, owner, gone_at) SELECT value, ?, ? FROM json_each(?)").bind(owner, at, JSON.stringify(some)).run();
  return back.length + fresh.length > statements ? null : new Map([...keys].map((k) => [k, known.get(k) ?? at]));
}
const chunks = (keys: readonly string[]): string[][] => Array.from({ length: Math.ceil(keys.length / KEYS_PER_STATEMENT) }, (_, i) => keys.slice(i * KEYS_PER_STATEMENT, (i + 1) * KEYS_PER_STATEMENT));
async function forget(env: Bound, keys: readonly string[]): Promise<void> {
  for (const some of chunks(keys)) await env.DB.prepare("DELETE FROM file_copy_gone WHERE copy_key IN (SELECT value FROM json_each(?))").bind(JSON.stringify(some)).run();
}

/** Remove the old copies that were first seen gone before `before`, at most `most`. */
async function removeOld(env: Bound, gone: ReadonlyMap<string, string>, before: string, most = Number.POSITIVE_INFINITY): Promise<number> {
  const keys = [...gone]
    .filter(([, at]) => at < before)
    .map(([k]) => k)
    .slice(0, most);
  for (const some of chunks(keys)) await env.FILES_COPY.delete(some);
  await forget(env, keys);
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
  if (!d1Room(env, 12)) {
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
    const batch = firstOf(env, seen.missing, (f) => f.size);
    const bytes = batch.reduce((n, f) => n + f.size, 0);
    let copied = 0;
    await inGroups(
      batch,
      (f) => f.size,
      async (f) => {
        if (await copyObject(env.FILES, f.key, env.FILES_COPY, (o) => copyKey(o.key, o.etag))) copied++;
      },
    );
    if (await overtaken(env, owner)) return 0;
    if (copied < seen.missing.length) return copied; // more to do, or one was deleted before it was read: the next tick compares again
    // Everything there now has its copy.
    const released = (await env.DB.prepare("SELECT released_at FROM file_copy_runs WHERE owner=?").bind(owner).first<{ released_at: string | null }>())?.released_at ?? "";
    const gone = await noteGone(env, owner, seen.old, now, 4);
    if (!gone) return copied; // nothing is removed before all of it is noted
    const held = tooManyGone(
      seen.old.filter((c) => (gone.get(c.key) ?? "") > released),
      seen.live,
    );
    const removed = held ? 0 : await removeOld(env, gone, keepFrom(now), KEYS_PER_STATEMENT);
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
    if (await overtaken(env, owner)) return 0; // some were copied before it failed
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

export interface Restored {
  /** Files that went missing, and their size. */
  missing: number;
  bytes: number;
  /** Put back by this call. */
  restored: number;
  /** Could not be put back: the copy itself was gone by the time it was read. */
  lost: number;
  /** Still to do: call again. */
  left: number;
}
/**
 * Put back the files of a trip (and the shared ones) that went missing on or after `since`, each as it last was. Never over a file that
 * is there: a file replaced by another version keeps the new one. Database backups past their own 30 days are left out, but never the newest one there is. `dry`: only
 * count. A few a call. The caller fences it against the trip's delete (worker/admin-trip-db.ts).
 */
export async function restoreCopies(env: Env, tripId: string, since: string, dry: boolean, now = new Date()): Promise<Restored> {
  if (!copiesOn(env)) throw new Error("No second copy of the files is set up");
  const pruned = backupPrefix(tripId) + utcDate(new Date(now.getTime() - RETENTION_DAYS * 86_400_000));
  // The copy to use is the one seen gone last: one not seen gone yet was there at the last check. By when it was copied only between equals,
  // since a file that went back to what it held before has its newest version in its older copy.
  const best = new Map<string, { copy: R2Object; gone: string }>();
  for (const owner of [tripId, SHARED_OWNER]) {
    const { old, live } = await compare(env, owner);
    const goneAt = new Map((await env.DB.prepare("SELECT copy_key, gone_at FROM file_copy_gone WHERE owner=?").bind(owner).all<{ copy_key: string; gone_at: string }>()).results.map((r) => [r.copy_key, r.gone_at]));
    const newest = [...live, ...old.map((c) => sourceKey(c.key))].filter((k) => k.startsWith("backups/")).sort().pop();
    for (const copy of old) {
      const key = sourceKey(copy.key);
      const gone = goneAt.get(copy.key) ?? "9999";
      if (live.has(key) || gone < since || (key.startsWith("backups/") && key < pruned && key !== newest)) continue;
      const other = best.get(key);
      if (!other || gone > other.gone || (gone === other.gone && copy.uploaded > other.copy.uploaded)) best.set(key, { copy, gone });
    }
  }
  const all = [...best].map(([key, b]) => ({ key, copy: b.copy }));
  const out: Restored = { missing: all.length, bytes: all.reduce((n, f) => n + f.copy.size, 0), restored: 0, lost: 0, left: all.length };
  if (dry) return out;
  const some = firstOf(env, all, (f) => f.copy.size);
  await inGroups(
    some,
    (f) => f.copy.size,
    async (f) => {
      if (await copyObject(env.FILES_COPY, f.copy.key, env.FILES, () => f.key, true)) out.restored++;
      else if (!(await env.FILES.head(f.key))) out.lost++; // otherwise someone put the file there meanwhile, and theirs stays
    },
  );
  out.left = all.length - some.length;
  return out;
}

/** The files missing now, the trip's and the shared ones, were meant to go: remove the old copies past their time, and let the rest go at theirs. */
export async function releaseCopies(env: Env, tripId: string, now = new Date()): Promise<number> {
  if (!copiesOn(env)) throw new Error("No second copy of the files is set up");
  // Both are listed before anything is released: a list that fails leaves the hold as it was.
  const owners = [];
  for (const owner of [tripId, SHARED_OWNER]) owners.push({ owner, old: (await compare(env, owner)).old });
  let removed = 0;
  for (const { owner, old } of owners) {
    const gone = await noteGone(env, owner, old, now);
    // The release is written last: when removing fails the hold is as it was, and the same call can be made again.
    removed += await removeOld(env, gone ?? new Map(), keepFrom(now));
    await env.DB.prepare("INSERT INTO file_copy_runs (owner, released_at) VALUES (?,?) ON CONFLICT(owner) DO UPDATE SET released_at=excluded.released_at, held=0").bind(owner, now.toISOString()).run();
  }
  return removed;
}
