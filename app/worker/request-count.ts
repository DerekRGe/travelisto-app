/**
 * Requests per trip per day (roadmap U.5d), for the admin's capacity view: counted in the trip's OWN database, one row a day
 * (`request_days`, migration 0084), never per person and never one write per request.
 *
 * Each request to a trip's address adds one to a count this isolate keeps in memory (no I/O: a Map update, well inside the free
 * plan's processor budget). The counts reach the trip's database together, one statement per trip and day, when REQUEST_FLUSH_EVERY
 * requests have waited or REQUEST_FLUSH_MS has passed since the first of them, after the answer is sent (`ctx.waitUntil`), and at
 * every timer tick for the isolate that runs it. An isolate that stops loses at most that window's counts: the figure is a floor,
 * good for "how busy", not for billing.
 *
 * A trip deleted (or being deleted) since its requests were counted is left out: one read of the trips index for the whole batch,
 * made only when something is waiting, so counts never reopen a removed trip's database (roadmap U.5c).
 */
import type { Env } from "./env";
import { log } from "./log";
import { tripDb, type TripDbEnv } from "./trip-db/remote-d1";

export const REQUEST_FLUSH_EVERY = 200;
export const REQUEST_FLUSH_MS = 5 * 60_000;

const pending = new Map<string, Map<string, number>>();
let waiting = 0;
let since = 0;

/** One request to `tripId`'s address. */
export function countRequest(tripId: string, now = Date.now()): void {
  const day = new Date(now).toISOString().slice(0, 10);
  let days = pending.get(tripId);
  if (!days) pending.set(tripId, (days = new Map()));
  days.set(day, (days.get(day) ?? 0) + 1);
  if (!waiting) since = now;
  waiting++;
}

/** Write the waiting counts when enough have waited (or `force`). Never throws. Returns how many requests it wrote. */
export async function flushRequestCounts(env: TripDbEnv & Pick<Env, "DB">, force = false, now = Date.now()): Promise<number> {
  if (!waiting || (!force && waiting < REQUEST_FLUSH_EVERY && now - since < REQUEST_FLUSH_MS)) return 0;
  const all = [...pending.entries()];
  pending.clear();
  waiting = 0;
  let live: Set<string>;
  try {
    const ids = all.map(([id]) => id);
    const { results } = await env.DB.prepare(`SELECT id FROM trips WHERE life<>'deleting' AND id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all<{ id: string }>();
    live = new Set(results.map((r) => r.id));
  } catch (e) {
    log.error("db.write_failed", e, { part: "request_counts", count: all.reduce((a, [, d]) => a + [...d.values()].reduce((x, y) => x + y, 0), 0) });
    return 0;
  }
  const batch = all.filter(([id]) => live.has(id));
  const n = batch.reduce((a, [, d]) => a + [...d.values()].reduce((x, y) => x + y, 0), 0);
  await Promise.all(
    batch.map(async ([tripId, days]) => {
      try {
        const db = tripDb(env, tripId);
        await db.batch([...days.entries()].map(([day, count]) => db.prepare("INSERT INTO request_days (day,n) VALUES (?1,?2) ON CONFLICT(day) DO UPDATE SET n=n+excluded.n").bind(day, count)));
      } catch (e) {
        log.error("db.write_failed", e, { part: "request_counts", count: [...days.values()].reduce((a, b) => a + b, 0) });
      }
    }),
  );
  return n;
}
