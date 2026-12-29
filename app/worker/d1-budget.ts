/**
 * A cron tick's D1 query budget. Cloudflare counts every run/first/all, and every batch() as one, against a
 * per-invocation limit: 50 on Workers Free, 1,000 on Paid (docs/hosting/configuration.md: D1_QUERY_LIMIT). Past it the tick fails
 * part-way, so work that can wait (a notification) asks for room first and is left for the next tick when there is none.
 *
 * Only the SHARED D1 (`env.DB`: the trips index, the logs, the rate limits) is metered. A trip's own database is a
 * Durable Object (worker/trip-db/), whose calls are not D1 queries and are not counted here: the tick makes the
 * same trip-data calls per trip as before, but they no longer eat this budget.
 *
 *   const m = metered(env);          // once per tick: the same env, with a DB that counts
 *   if (!d1Room(m, 1)) return;       // not enough left for a send: the next tick picks it up
 *
 * Outside a metered tick (a request, a test that calls a function directly) there is always room.
 */
import type { Env } from "./env";

/** Queries per invocation when D1_QUERY_LIMIT isn't set: the Workers Free limit. */
export const D1_QUERY_LIMIT_FREE = 50;
/** Kept back for the end of the tick: its own log lines and roll-up (worker/log.ts), and a step that isn't done yet. */
export const D1_RESERVE = 8;

interface Meter {
  used: number;
  limit: number;
  deferred: number;
}
const meters = new WeakMap<D1Database, Meter>();

/**
 * `env` with a DB that counts queries. A prepared statement counts one when it's made (so one never run is still
 * counted: the count errs high, never low) and a batch counts one for all of its statements.
 */
export function metered(env: Env): Env {
  const db = env.DB;
  const limit = Number(env.D1_QUERY_LIMIT);
  const meter: Meter = { used: 0, limit: Number.isFinite(limit) && limit > 0 ? limit : D1_QUERY_LIMIT_FREE, deferred: 0 };
  const counted = new Proxy(db, {
    get(target, prop) {
      if (prop === "prepare")
        return (sql: string) => {
          meter.used++;
          return target.prepare(sql);
        };
      if (prop === "batch")
        return (stmts: D1PreparedStatement[]) => {
          meter.used -= Math.max(0, stmts.length - 1);
          return target.batch(stmts);
        };
      const v = Reflect.get(target, prop, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  meters.set(counted, meter);
  return Object.assign(Object.create(Object.getPrototypeOf(env)), env, { DB: counted }) as Env;
}

/** Is there room for `need` more queries in this tick? Always true when the tick isn't metered. */
export function d1Room(env: Env, need: number): boolean {
  const m = meters.get(env.DB);
  return !m || m.used + need <= m.limit - D1_RESERVE;
}

/** The trip databases a cron tick is running against (`markTickData`), one per trip per tick. */
const tickData = new WeakSet<D1Database>();
/** The tick marks each trip's database handle, so what is read once per tick stays read for that trip's part of it. */
export const markTickData = (db: D1Database): void => void tickData.add(db);

/** Is this a database of a cron tick: the metered shared one, or a trip's own as the tick marked it? (A value read once per tick can be kept for the rest of it, e.g. worker/group-rules.ts.) */
export const isTickDb = (db: D1Database): boolean => meters.has(db) || tickData.has(db);

/** Record work left for the next tick because there was no room. */
export function d1Defer(env: Env, n = 1): void {
  const m = meters.get(env.DB);
  if (m) m.deferred += n;
}

/** Queries counted so far, the limit, and how much work was put off; null when the tick isn't metered. */
export const d1Usage = (env: Env): Readonly<Meter> | null => meters.get(env.DB) ?? null;
