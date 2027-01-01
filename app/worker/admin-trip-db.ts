/**
 * The operator's routes on one trip's database (roadmap 1.7), under /api/admin/. `wrangler d1` cannot reach a trip's
 * Durable Object, so inspecting, exporting, restoring and backing one up goes through here, and the command line
 * (scripts/trip-db.ts) is a thin client of these routes. docs/hosting/trip-database.md is the runbook.
 *
 * Who may call: ONE function, `platformAdmin`. It accepts a signed-in account holding the `platform.admin` grant (worker/accounts.ts),
 * or the bearer ADMIN_TOKEN secret (constant-time compare; unset = closed). The gate is registered in worker/index.ts BEFORE the traveler gate, which skips /api/admin/:
 * an operator is not a member of the trip they ask about, and the trip of the hostname they call from is irrelevant.
 * The routes name the trip by id (and never use `tripData()`); an id that is not in the `trips` index is a 404 that
 * touches no Durable Object (addressing one creates it).
 *
 * No destroy route: deleting a trip is phase 4 and needs its own confirmation flow.
 */
import type { MiddlewareHandler } from "hono";
import { z } from "zod";
import { ADMIN_ACTIONS } from "../src/shared/log-events";
import { exportRoster, hasGrant, restoreRoster } from "./accounts";
import { identityOf, timingSafeEqual } from "./auth";
import { BackupRefused, backupKey, backupTrip, isBackupDate, listBackups, pruneBackups, utcDate } from "./backup";
import type { App, AppEnv, Ctx } from "./env";
import { copiesOn, copyStatus, releaseCopies, restoreCopies } from "./file-copies";
import { err, parse } from "./http";
import { identify, log } from "./log";
import { asPersonId } from "./people";
import { withinRateLimit } from "./ratelimit";
import { exportSqlStream, ImportRefused, importSqlStream } from "./trip-db/export-stream";
import { tripAdmin } from "./trip-db/remote-d1";
import { fencedWrite } from "./trip-life";

type Action = (typeof ADMIN_ACTIONS)[number];

export const QUERY_PER_MINUTE = 30;
const MAX_SQL_CHARS = 20_000;

// ---------- who may call ----------

/**
 * THE operator check: the bearer ADMIN_TOKEN, or a signed-in account with the `platform.admin` grant (roadmap 2.4). `subject` is what the rate limit and the request's actor are keyed on: never logged raw.
 */
export async function platformAdmin(c: Ctx): Promise<{ ok: true; subject: string; userId?: string } | { ok: false; status: 401 | 403; reason: "no_identity" | "bad_token" | "not_admin" }> {
  const auth = c.req.header("Authorization") ?? "";
  if (/^bearer\b/i.test(auth)) {
    const expected = c.env.ADMIN_TOKEN;
    // A bearer token is never a way past a closed door: unset secret, or a wrong one, is refused here, not retried as Access.
    if (!expected || !timingSafeEqual(auth.replace(/^bearer\s*/i, ""), expected)) return { ok: false, status: 401, reason: "bad_token" };
    return { ok: true, subject: "admin-token" };
  }
  const id = await identityOf(c.env, c.req.raw);
  if (!id) return { ok: false, status: 401, reason: "no_identity" };
  if (!(await hasGrant(c.env, id.user.id, "platform.admin"))) return { ok: false, status: 403, reason: "not_admin" };
  return { ok: true, subject: id.user.email, userId: id.user.id };
}

/** The gate for everything under /api/admin/. */
export const requirePlatformAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const a = await platformAdmin(c);
  if (!a.ok) {
    log.reject(a.reason);
    return c.json({ error: a.status === 401 ? "Unauthorized" : "Forbidden" }, a.status);
  }
  await identify(c.env, "system", a.subject);
  c.set("email", a.subject); // the change rate limit counts per caller
  c.set("user", "operator");
  c.set("userId", asPersonId(a.userId ?? ""));
  await next();
};

// ---------- helpers ----------
const noStore = { "cache-control": "no-store" };
const TRIP_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** The trip's id from the path, if it is in the index; else the answer to give. Never addresses a Durable Object. */
export async function knownTrip(c: Ctx): Promise<{ id: string } | Response> {
  const id = c.req.param("tripId") ?? "";
  if (!TRIP_ID.test(id)) return c.json({ error: "Not found" }, 404, noStore);
  const row = await c.env.DB.prepare("SELECT id FROM trips WHERE id=?").bind(id).first<{ id: string }>();
  return row ? { id } : c.json({ error: "Not found" }, 404, noStore);
}
const logCall = (trip: string, action: Action, counts: { rows?: number; bytes?: number; count?: number } = {}) => log.info("admin.db_call", { trip, action, ...counts }, { outcome: "ok" });
const NO_COPIES = "No second copy of the files is set up (FILES_COPY, docs/hosting/configuration.md)";
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function registerAdminTripDbRoutes(app: App) {
  app.get("/admin/trips/:tripId/db/version", async (c) => {
    const t = await knownTrip(c);
    if (t instanceof Response) return t;
    try {
      const v = await tripAdmin(c.env, t.id).schemaVersion();
      logCall(t.id, "version", { count: v.applied.length });
      return c.json(v, 200, noStore);
    } catch (e) {
      return c.json({ error: message(e) }, 503, noStore);
    }
  });

  app.get("/admin/trips/:tripId/db/stats", async (c) => {
    const t = await knownTrip(c);
    if (t instanceof Response) return t;
    try {
      const s = await tripAdmin(c.env, t.id).stats();
      logCall(t.id, "stats", { rows: s.rows, bytes: s.databaseSizeBytes, count: Object.keys(s.tables).length });
      return c.json(s, 200, noStore);
    } catch (e) {
      return c.json({ error: message(e) }, 503, noStore);
    }
  });

  // The whole database as one .sql file (worker/trip-db/sql-dump.ts), streamed page by page; a snapshot of one moment.
  app.get("/admin/trips/:tripId/db/export", async (c) => {
    const t = await knownTrip(c);
    if (t instanceof Response) return t;
    const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
    logCall(t.id, "export");
    const stream = exportSqlStream(tripAdmin(c.env, t.id), {
      roster: await exportRoster(c.env, t.id),
      onDone: (s) => logCall(t.id, "export", { rows: s.rows, bytes: s.bytes, count: s.pages }),
      onFail: (e) => log.error("admin.db_call", e, { trip: t.id, action: "export" }),
    });
    return new Response(stream, { headers: { ...noStore, "content-type": "text/plain; charset=utf-8", "content-disposition": `attachment; filename="${t.id}-${stamp}.sql"` } });
  });

  // Into an EMPTY trip database only; all or nothing.
  app.post("/admin/trips/:tripId/db/import", async (c) => {
    const t = await knownTrip(c);
    if (t instanceof Response) return t;
    if (!c.req.raw.body) return c.json({ error: "Send the export file as the request body" }, 400, noStore);
    try {
      const done = await importSqlStream(tripAdmin(c.env, t.id), c.req.raw.body);
      // The people the file names get their membership of THIS trip back where their account exists; the rest must be invited again.
      const people = await restoreRoster(c.env, t.id, done.header.roster);
      logCall(t.id, "import", { rows: done.rows, count: done.tables });
      return c.json({ imported: true, rows: done.rows, tables: done.tables, people, from: { trip: done.header.tripId, exportedAt: done.header.exportedAt, schemaVersion: done.header.migrations.at(-1) } }, 200, noStore);
    } catch (e) {
      const status = e instanceof ImportRefused ? e.status : /^import refused/.test(message(e)) ? 409 : 400;
      log.info("admin.db_call", { trip: t.id, action: "import" }, { outcome: "rejected" });
      return c.json({ error: message(e) }, status, noStore);
    }
  });

  // Read-only SQL for inspection: one SELECT / EXPLAIN / read-only PRAGMA (the Durable Object also rolls everything back).
  app.post("/admin/trips/:tripId/db/query", async (c) => {
    const t = await knownTrip(c);
    if (t instanceof Response) return t;
    if (!(await withinRateLimit(c.env.DB, "admin-query", QUERY_PER_MINUTE))) {
      log.reject("rate_limited");
      c.header("Retry-After", "60");
      return err(c, 429, "Too many queries; try again in a minute");
    }
    const body = (await c.req.json().catch(() => null)) as { sql?: unknown } | null;
    if (!body || typeof body.sql !== "string" || !body.sql.trim() || body.sql.length > MAX_SQL_CHARS) return c.json({ error: `Send {"sql": "<one statement, at most ${MAX_SQL_CHARS} characters>"}` }, 400, noStore);
    try {
      const r = await tripAdmin(c.env, t.id).query(body.sql);
      logCall(t.id, "query", { rows: r.rows.length, count: r.columns.length });
      return c.json(r, 200, noStore);
    } catch (e) {
      log.info("admin.db_call", { trip: t.id, action: "query" }, { outcome: "rejected" });
      return c.json({ error: message(e) }, /^query refused/.test(message(e)) ? 400 : 500, noStore);
    }
  });

  // Point-in-time recovery of the platform (30 days). Not available in local development.
  app.get("/admin/trips/:tripId/db/bookmark", async (c) => {
    const t = await knownTrip(c);
    if (t instanceof Response) return t;
    const at = c.req.query("at");
    const ms = at === undefined ? undefined : Date.parse(at);
    if (ms !== undefined && Number.isNaN(ms)) return c.json({ error: "at must be an ISO time (YYYY-MM-DDThh:mm:ssZ)" }, 400, noStore);
    try {
      const b = await tripAdmin(c.env, t.id).bookmark(ms);
      logCall(t.id, "bookmark");
      return c.json(b, b.available ? 200 : 501, noStore);
    } catch (e) {
      return c.json({ error: message(e) }, 500, noStore);
    }
  });

  app.post("/admin/trips/:tripId/db/restore-to-bookmark", async (c) => {
    const t = await knownTrip(c);
    if (t instanceof Response) return t;
    const body = (await c.req.json().catch(() => null)) as { bookmark?: unknown; time?: unknown; confirm?: unknown } | null;
    if (!body || body.confirm !== t.id) return c.json({ error: `Restoring replaces this trip's whole database. Send {"confirm": "${t.id}"} and either "bookmark" or "time"` }, 400, noStore);
    const admin = tripAdmin(c.env, t.id);
    try {
      let bookmark = typeof body.bookmark === "string" ? body.bookmark : "";
      if (!bookmark && typeof body.time === "string") {
        const ms = Date.parse(body.time);
        if (Number.isNaN(ms)) return c.json({ error: "time must be an ISO time" }, 400, noStore);
        const b = await admin.bookmark(ms);
        if (!b.available) return c.json(b, 501, noStore);
        bookmark = b.bookmark;
      }
      if (!bookmark) return c.json({ error: 'Send "bookmark" (from GET .../bookmark) or "time"' }, 400, noStore);
      if ((await admin.bookmark()).available === false) return c.json({ available: false, reason: "point-in-time recovery is not available here (it exists only on a deployed Durable Object)" }, 501, noStore);
      const r = await admin.restore(bookmark, t.id);
      logCall(t.id, "restore");
      return c.json({ restoring: true, undoBookmark: r.undoBookmark, note: "The trip's database restarts into the restored state within a second. To undo, restore to undoBookmark." }, 200, noStore);
    } catch (e) {
      return c.json({ error: message(e) }, 400, noStore);
    }
  });

  // ---------- the daily backups in R2 ----------
  app.get("/admin/trips/:tripId/backups", async (c) => {
    const t = await knownTrip(c);
    if (t instanceof Response) return t;
    if (!c.env.FILES) return c.json({ error: "File storage isn't set up" }, 503, noStore);
    const list = await listBackups(c.env, t.id);
    logCall(t.id, "backups", { count: list.length });
    return c.json({ backups: list.map(({ date, size, uploaded }) => ({ date, size, uploaded })) }, 200, noStore);
  });

  app.get("/admin/trips/:tripId/backups/:date", async (c) => {
    const t = await knownTrip(c);
    if (t instanceof Response) return t;
    const date = c.req.param("date");
    if (!c.env.FILES) return c.json({ error: "File storage isn't set up" }, 503, noStore);
    if (!isBackupDate(date)) return c.json({ error: "Not found" }, 404, noStore);
    const obj = await c.env.FILES.get(backupKey(t.id, date));
    if (!obj) return c.json({ error: "Not found" }, 404, noStore);
    logCall(t.id, "backup_get", { bytes: obj.size });
    return new Response(obj.body, { headers: { ...noStore, "content-type": "application/gzip", "content-disposition": `attachment; filename="${t.id}-${date}.sql.gz"` } });
  });

  // Write today's backup now (the same code the daily step runs), e.g. just before a risky change.
  app.post("/admin/trips/:tripId/backups", async (c) => {
    const t = await knownTrip(c);
    if (t instanceof Response) return t;
    if (!c.env.FILES) return c.json({ error: "File storage isn't set up" }, 503, noStore);
    try {
      const now = new Date();
      const done = await backupTrip(c.env, t.id, now);
      const pruned = await pruneBackups(c.env, t.id, now).catch(() => 0);
      logCall(t.id, "backup_now", { rows: done.rows, bytes: done.bytes, count: pruned });
      return c.json({ date: utcDate(now), rows: done.rows, bytes: done.bytes, pruned }, 200, noStore);
    } catch (e) {
      // A delete of the trip is open or done (Q.17 R-c): its export is the copy to keep, and no backup file is left behind.
      if (e instanceof BackupRefused) return c.json({ error: "This trip is being deleted: its delete's export is its copy, so no backup is taken.", code: "trip_deleting" }, 409, noStore);
      return c.json({ error: message(e) }, 500, noStore);
    }
  });

  // The second copy of the trip's files (worker/file-copies.ts): what is held, putting back what went missing, letting old copies go.
  app.get("/admin/trips/:tripId/file-copies", async (c) => {
    const t = await knownTrip(c);
    if (t instanceof Response) return t;
    if (!copiesOn(c.env)) return c.json({ error: NO_COPIES }, 503, noStore);
    const s = await copyStatus(c.env, t.id);
    logCall(t.id, "file_copies", { count: s.files, bytes: s.bytes });
    return c.json(s, 200, noStore);
  });

  app.post("/admin/trips/:tripId/file-copies/restore", async (c) => {
    const t = await knownTrip(c);
    if (t instanceof Response) return t;
    if (!copiesOn(c.env)) return c.json({ error: NO_COPIES }, 503, noStore);
    const [d, bad] = await parse(c, z.object({ since: z.string().refine(isBackupDate, "since: a date, YYYY-MM-DD"), confirm: z.string().optional() }).strict());
    if (bad) return bad;
    if (d.confirm !== undefined && d.confirm !== t.id) return c.json({ error: "confirm must repeat the trip's id" }, 400, noStore);
    // Fenced: a delete that overtakes the restore must not find the trip's files back afterwards. A failure part way is fenced too.
    const r = await fencedWrite(c.env, t.id, () => restoreCopies(c.env, t.id, `${d.since}T00:00:00.000Z`, d.confirm === undefined).catch((e: unknown) => message(e)), { archivedBefore: "allow", archivedAfter: "keep" });
    if (!r.ok) return c.json({ error: "This trip is being deleted.", code: "trip_deleting" }, 409, noStore);
    if (typeof r.value === "string") return c.json({ error: r.value }, 500, noStore);
    logCall(t.id, "files_restore", { count: r.value.restored, bytes: r.value.bytes });
    return c.json(r.value, 200, noStore);
  });

  app.post("/admin/trips/:tripId/file-copies/release", async (c) => {
    const t = await knownTrip(c);
    if (t instanceof Response) return t;
    if (!copiesOn(c.env)) return c.json({ error: NO_COPIES }, 503, noStore);
    const [d, bad] = await parse(c, z.object({ confirm: z.string() }).strict());
    if (bad) return bad;
    if (d.confirm !== t.id) return c.json({ error: "confirm must repeat the trip's id" }, 400, noStore);
    try {
      const removed = await releaseCopies(c.env, t.id);
      logCall(t.id, "files_release", { count: removed });
      return c.json({ removed }, 200, noStore);
    } catch (e) {
      return c.json({ error: message(e) }, 500, noStore);
    }
  });
}
