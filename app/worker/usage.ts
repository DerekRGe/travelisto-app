/**
 * The admin's usage dashboard (roadmap U.5d): the operator's capacity view, per trip and in total, beside the free plan's limits.
 * Counted per trip only, never per person: this is not the analytics that were left out (architecture §12).
 *
 *  - Storage: each trip's database size and the bytes under `trips/<id>/` in the bucket, from a DAILY count by the timer
 *    (`countStorageTick`, one trip per tick, stored in `trip_storage`). A page view reads that table; it never lists the bucket.
 *  - Requests per day, last 30 days: the trip's own `request_days` (worker/request-count.ts), one read per trip per page view.
 *  - The routine's time, last 30 days: its runs for the trip in `agent_runs`, how many and how many minutes (a run's minutes run from
 *    its claim to its release, or to its expiry when it was never released).
 */
import { FREE_PLAN, type AdminUsage } from "../src/shared/portal";
import { d1Room } from "./d1-budget";
import type { Env } from "./env";
import { log } from "./log";
import type { TripContext } from "./trip-context";
import { tripWriteRefusal } from "./trip-life-guard";
import { tripAdmin, tripDb } from "./trip-db/remote-d1";

const DAY = 86_400_000;
/** At most this many pages of a trip's bucket listing (1,000 keys each) in one count: a larger trip is counted as "at least". */
const MAX_LIST_PAGES = 20;
export const USAGE_DAYS = 30;

const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/**
 * The timer's step: count one trip whose storage was not counted today (UTC), the one counted longest ago. `trips` is the tick's own
 * list, read with each trip's last count, so a tick with nothing due reads nothing. Returns 1 when it counted one.
 */
export async function countStorageTick(env: Env, trips: readonly Pick<TripContext, "id" | "storageCountedOn">[], now = new Date()): Promise<number> {
  if (!env.FILES || !d1Room(env, 3)) return 0;
  const today = isoDay(now.getTime());
  const due = trips.filter((t) => !t.storageCountedOn || t.storageCountedOn < today).sort((a, b) => (a.storageCountedOn ?? "").localeCompare(b.storageCountedOn ?? "") || a.id.localeCompare(b.id))[0];
  if (!due) return 0;
  // The list may be minutes old (Q.17 R-b): a trip whose delete has begun since is not counted, so its database, perhaps destroyed by
  // now, is not opened again (opening it re-creates it). One still in the index is marked counted for today, so it does not hold up the others.
  const why = await tripWriteRefusal(env, due.id);
  if (why && why !== "trip_archived") {
    if (why !== "not_found") await env.DB.prepare("INSERT INTO trip_storage (trip_id, counted_on, counted_at) VALUES (?1,?2,?3) ON CONFLICT(trip_id) DO UPDATE SET counted_on=excluded.counted_on").bind(due.id, today, now.toISOString()).run().catch(() => undefined);
    return 0;
  }
  try {
    const stats = await tripAdmin(env, due.id).stats();
    let bytes = 0;
    let count = 0;
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await env.FILES.list({ prefix: `trips/${due.id}/`, cursor });
      for (const o of page.objects) {
        bytes += o.size;
        count++;
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor && ++pages < MAX_LIST_PAGES);
    await env.DB.prepare(
      `INSERT INTO trip_storage (trip_id, db_bytes, file_bytes, file_count, partial, counted_on, counted_at) VALUES (?1,?2,?3,?4,?5,?6,?7)
       ON CONFLICT(trip_id) DO UPDATE SET db_bytes=excluded.db_bytes, file_bytes=excluded.file_bytes, file_count=excluded.file_count, partial=excluded.partial, counted_on=excluded.counted_on, counted_at=excluded.counted_at`,
    )
      .bind(due.id, stats.databaseSizeBytes, bytes, count, cursor ? 1 : 0, today, now.toISOString())
      .run();
    log.debug("usage.storage_counted", { trip: due.id, bytes: stats.databaseSizeBytes + bytes, count });
    return 1;
  } catch (e) {
    // Counted as done for today, so a trip that cannot be counted does not hold up the others; tomorrow tries again.
    await env.DB.prepare("INSERT INTO trip_storage (trip_id, counted_on, counted_at) VALUES (?1,?2,?3) ON CONFLICT(trip_id) DO UPDATE SET counted_on=excluded.counted_on").bind(due.id, today, now.toISOString()).run().catch(() => undefined);
    log.error("usage.storage_failed", e, { trip: due.id });
    return 0;
  }
}

/** The dashboard's numbers: every trip in the index, and the totals. One read per trip's database (its request counts). */
export async function usageReport(env: Env, now = new Date()): Promise<AdminUsage> {
  const from = isoDay(now.getTime() - (USAGE_DAYS - 1) * DAY);
  const days = Array.from({ length: USAGE_DAYS }, (_, i) => isoDay(now.getTime() - (USAGE_DAYS - 1 - i) * DAY));
  const [trips, storage, runs] = await Promise.all([
    env.DB.prepare("SELECT id, settings, life FROM trips WHERE life<>'deleting' ORDER BY created_at, id").all<{ id: string; settings: string; life: "active" | "archived" }>(),
    env.DB.prepare("SELECT trip_id, db_bytes, file_bytes, file_count, partial, counted_on FROM trip_storage").all<{ trip_id: string; db_bytes: number | null; file_bytes: number | null; file_count: number | null; partial: number; counted_on: string }>(),
    env.DB.prepare(
      `SELECT trip_id, substr(created_at, 1, 10) AS day, COUNT(*) AS n,
              COALESCE(SUM(MAX(0, (julianday(COALESCE(released_at, CASE WHEN expires_at < ?2 THEN expires_at ELSE ?2 END)) - julianday(created_at)) * 1440)), 0) AS minutes
         FROM agent_runs WHERE created_at >= ?1 GROUP BY trip_id, day`,
    )
      .bind(`${from}T00:00:00.000Z`, now.toISOString())
      .all<{ trip_id: string; day: string; n: number; minutes: number }>(),
  ]);
  const storageOf = new Map(storage.results.map((s) => [s.trip_id, s]));
  /** Each trip's runs by the day they started: how many, and their minutes. */
  const runsOf = new Map<string, { n: number; minutes: number; byDay: Record<string, number> }>();
  for (const r of runs.results) {
    const of = runsOf.get(r.trip_id) ?? { n: 0, minutes: 0, byDay: {} };
    of.n += r.n;
    of.minutes += r.minutes;
    of.byDay[r.day] = r.minutes;
    runsOf.set(r.trip_id, of);
  }
  const rows = await Promise.all(
    trips.results.map(async (t) => {
      let requests: Record<string, number> = {};
      try {
        const { results } = await tripDb(env, t.id).prepare("SELECT day, n FROM request_days WHERE day >= ?").bind(from).all<{ day: string; n: number }>();
        requests = Object.fromEntries(results.map((r) => [r.day, r.n]));
      } catch (e) {
        log.warn("db.read_degraded", { part: "trips" }, { err: e });
      }
      const s = storageOf.get(t.id);
      const r = runsOf.get(t.id);
      let name = t.id;
      try {
        name = String((JSON.parse(t.settings) as { name?: unknown }).name ?? t.id);
      } catch {
        // the id stands in
      }
      return {
        id: t.id,
        name,
        life: t.life,
        storage: s && s.db_bytes !== null ? { db_bytes: s.db_bytes, file_bytes: s.file_bytes ?? 0, file_count: s.file_count ?? 0, partial: s.partial === 1, counted_on: s.counted_on } : null,
        requests: days.map((d) => requests[d] ?? 0),
        runs: { count: r?.n ?? 0, minutes: Math.round(r?.minutes ?? 0), by_day: days.map((d) => Math.round(r?.byDay[d] ?? 0)) },
      };
    }),
  );
  const sum = (f: (r: (typeof rows)[number]) => number) => rows.reduce((a, r) => a + f(r), 0);
  return {
    days,
    limits: FREE_PLAN,
    trips: rows,
    total: {
      db_bytes: sum((r) => r.storage?.db_bytes ?? 0),
      file_bytes: sum((r) => r.storage?.file_bytes ?? 0),
      requests: days.map((_, i) => sum((r) => r.requests[i])),
      runs: { count: sum((r) => r.runs.count), minutes: sum((r) => r.runs.minutes), by_day: days.map((_, i) => sum((r) => r.runs.by_day[i])) },
    },
  };
}
