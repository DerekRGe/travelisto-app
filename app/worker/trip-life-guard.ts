/**
 * The archive guard (roadmap U.5c): THE one place an archived trip's writes are refused. It runs at the front of a trip's `/api`
 * (worker/api-apps.ts), right after the preview guard and before any token, membership or route, so no route needs its own check
 * and a new route is covered without anyone remembering to. Reads (GET, HEAD, OPTIONS) pass: the trip's people still read its plan,
 * journal and photos. The booking email's way in asks the same question (`isReadOnlyTrip`, worker/index.ts), and the timer skips an
 * archived trip's tick, so no routine runs and no reminder goes out (worker/index.ts).
 *
 * Still open on an archived trip: signing in and out (`/api/auth/`), the person's own account language (`/api/portal/`) and their own
 * settings on this trip (`/api/me/prefs`: language, the family welcome; the Settings page's "You" rows), a phone's error report
 * (`/api/logs`), feedback about the app (`/api/feedback`, roadmap U.7: it is stored in the shared database and is about the app, not
 * the trip), and the operator's routes (`/api/admin/`), which have their own gate and name the trip by id. Of those, only a person's
 * own settings write to the trip's database: once a delete of the trip is open they are refused too (`trip_deleting`), since its
 * export may already be taken.
 *
 * THE TARGET-TRIP FENCE (roadmap Q.2, N3): a route that names its trip by id rather than by hostname (the portal's file upload for a
 * trip still waiting for its address) asks `tripWriteRefusal` instead, which reads the trip's life and any open delete fresh from the
 * shared database, not the 30-second trip cache. Such a route asks before it writes and again after: a write that a delete overtook
 * in between is undone and refused (docs/evidence/Q.2/protocol.md).
 *
 * The same fence also covers (roadmap Q.17): a trip-host upload whose body took long (asked before and after its write: `fencedTripWrite`,
 * worker/trip-life.ts), a JSON body that took longer than BODY_FENCE_AFTER_MS (`bodyFence`, below), the timer's tick of each trip
 * (worker/index.ts), the storage count (worker/usage.ts), backups (worker/backup.ts) and accepting an invitation (worker/account-routes.ts).
 */
import type { MiddlewareHandler } from "hono";
import type { AppEnv, Ctx, Env } from "./env";
import { log } from "./log";
import { currentTrip, type TripContext } from "./trip-context";

const SAFE_METHODS = ["GET", "HEAD", "OPTIONS"];
const OPEN_WHEN_ARCHIVED = (path: string) =>
  path.startsWith("/api/auth/") || path.startsWith("/api/portal/") || path.startsWith("/api/admin/") || path === "/api/logs" || path === "/api/me/prefs" || path === "/api/feedback";

/** Is this trip read-only now (archived)? */
export const isReadOnlyTrip = (trip: Pick<TripContext, "life"> | undefined): boolean => trip?.life === "archived";

const ARCHIVED_ERROR = "This trip is archived: it can be read, but nothing in it can be changed.";
export const DELETING_ERROR = "This trip is being deleted: nothing in it can be changed.";

/**
 * Why this trip's data may not be written now, read fresh from the shared database: `trip_archived`, `trip_deleting` (a delete is
 * open: its export may be taken already), `trip_removing` (its data is being removed: it has left service) or `not_found`. Null: it may.
 */
export async function tripWriteRefusal(env: Pick<Env, "DB">, tripId: string): Promise<"not_found" | "trip_archived" | "trip_deleting" | "trip_removing" | null> {
  const row = await env.DB.prepare("SELECT life, EXISTS (SELECT 1 FROM trip_deletions WHERE trip_id=?1 AND stage NOT IN ('done','purged')) AS deleting FROM trips WHERE id=?1")
    .bind(tripId)
    .first<{ life: string; deleting: number }>();
  if (!row) return "not_found";
  if (row.life === "deleting") return "trip_removing";
  if (row.deleting) return "trip_deleting";
  return row.life === "archived" ? "trip_archived" : null;
}

export type WriteRefusal = NonNullable<Awaited<ReturnType<typeof tripWriteRefusal>>>;

/** The answer to a trip-host write the fence refused: 409 `trip_archived`, or 409 `trip_deleting` (a delete is open, or it is done). */
export function refuseTripWrite(c: Ctx, why: WriteRefusal) {
  if (why === "trip_archived") {
    log.reject("trip_archived");
    return c.json({ error: ARCHIVED_ERROR, code: "trip_archived" }, 409);
  }
  log.reject("trip_deleting");
  return c.json({ error: DELETING_ERROR, code: "trip_deleting" }, 409);
}

/**
 * THE BODY FENCE (Q.17, R-a). The guard above answers from a trip cache up to TRIP_TTL_MS old, at the start of the request: the trip was
 * active at most TRIP_TTL_MS before then, and a delete may begin only ARCHIVE_SETTLE_MS (two cache lifetimes) after an archive, so a
 * write that reaches the trip's database within TRIP_TTL_MS of the guard is before any delete's export. A request whose body takes
 * longer than that (a 3 MB JSON body on a poor connection) could land after it. So once the body is read, if more than
 * BODY_FENCE_AFTER_MS has passed since the trip was last known open, the fence is asked again, fresh; its "open" holds for
 * ARCHIVE_SETTLE_MS more. BODY_FENCE_AFTER_MS leaves the rest of TRIP_TTL_MS (20 s) for the route's own work before its write.
 * `parse` and the idempotency step call it for JSON bodies; the upload routes ask before and after their write (`fencedTripWrite`).
 */
export const BODY_FENCE_AFTER_MS = 10_000;
/** When this request's trip was last known open: the guard's time, then each fresh answer's. */
const knownOpenAt = new WeakMap<object, number>();

export async function bodyFence(c: Ctx): Promise<Response | null> {
  const at = knownOpenAt.get(c);
  if (at === undefined || Date.now() - at < BODY_FENCE_AFTER_MS) return null;
  const trip = currentTrip();
  if (!trip) return null;
  const why = await tripWriteRefusal(c.env, trip.id);
  // The same rule as the guard's: the routes open on an archived trip stay open, and a person's own settings close with a delete.
  const refused = !why ? null : !OPEN_WHEN_ARCHIVED(c.req.path) ? why : c.req.path === "/api/me/prefs" && why !== "trip_archived" ? why : null;
  if (refused) return refuseTripWrite(c, refused);
  knownOpenAt.set(c, Date.now());
  return null;
}

export const archiveGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  const trip = currentTrip();
  if (!SAFE_METHODS.includes(c.req.method) && isReadOnlyTrip(trip)) {
    if (!OPEN_WHEN_ARCHIVED(c.req.path)) {
      log.reject("trip_archived");
      return c.json({ error: ARCHIVED_ERROR, code: "trip_archived" }, 409);
    }
    // A person's own settings are in the trip's database: not once a delete is open (the export may be taken already).
    const why = c.req.path === "/api/me/prefs" && trip ? await tripWriteRefusal(c.env, trip.id) : null;
    if (why === "trip_deleting" || why === "trip_removing") {
      log.reject("trip_deleting");
      return c.json({ error: DELETING_ERROR, code: "trip_deleting" }, 409);
    }
  }
  if (trip && !SAFE_METHODS.includes(c.req.method)) knownOpenAt.set(c, Date.now());
  await next();
};
