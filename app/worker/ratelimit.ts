/** Fixed-window limits on changes (D1 api_rate_limits). */
import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "./env";
import { err } from "./http";
import { log } from "./log";

/**
 * Small D1-backed fixed-window limiter. Deliberately fails open: it only guards against runaway clients, so
 * a fault in its own table must not turn into refusing every change (the change itself still goes to D1 and
 * fails there if D1 is really down). The failure is logged.
 */
export async function withinRateLimit(db: D1Database, key: string, limit: number, t = Date.now(), windowMs = 60_000): Promise<boolean> {
  const cutoff = t - windowMs;
  try {
    const row = await db
      .prepare(
        `INSERT INTO api_rate_limits (key,window_start,count) VALUES (?,?,1)
         ON CONFLICT(key) DO UPDATE SET
           count=CASE WHEN api_rate_limits.window_start<=? THEN 1 ELSE api_rate_limits.count+1 END,
           window_start=CASE WHEN api_rate_limits.window_start<=? THEN excluded.window_start ELSE api_rate_limits.window_start END
         RETURNING count`,
      )
      .bind(key, t, cutoff, cutoff)
      .first<{ count: number }>();
    const ok = (row?.count ?? limit + 1) <= limit;
    if (!ok) log.reject("rate_limited");
    return ok;
  } catch (e) {
    log.error("ratelimit.unavailable", e);
    return true;
  }
}

/** Every change (not GET/HEAD/OPTIONS) counts against the caller's limit: triage shares one. */
export const mutationLimit: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(c.req.method)) return next();
  if (c.req.path === "/api/events" || c.req.path === "/api/logs") return next(); // usage events and log lines have their own limits (worker/events.ts, worker/log-routes.ts)
  const actor = c.req.path.startsWith("/api/triage/") ? "triage" : c.get("email");
  if (!(await withinRateLimit(c.env.DB, `${actor}:mutations`, 120))) {
    c.header("Retry-After", "60");
    return err(c, 429, "Too many changes; try again in a minute");
  }
  await next();
};

/** Counters older than a day are of no use to any window in use; sign-in keys are one per address asked about, so they must not pile up. */
export async function purgeRateLimits(db: D1Database, t = Date.now()): Promise<number> {
  const r = await db.prepare("DELETE FROM api_rate_limits WHERE window_start<?").bind(t - 86_400_000).run();
  return r.meta.changes ?? 0;
}
