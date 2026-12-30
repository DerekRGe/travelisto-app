/**
 * The admin section's routes about one trip (roadmap U.5), under /api/admin/, behind the platform-admin gate (worker/admin-trip-db.ts
 * `requirePlatformAdmin`). Registered on the portal host, where the admin pages are, and on every trip host like the other operator
 * routes; the trip is named by id, never by the request's hostname.
 *
 *   GET   /admin/trips/:tripId            one trip as its admin page shows it: settings, address and its state, look, members
 *   PATCH /admin/trips/:tripId/settings   name, short name, dates, time zone, currency, languages
 *   PUT   /admin/trips/:tripId/theme      a look of the gallery, by id
 *   POST  /admin/trips/:tripId/archive    archive at once; /restore makes it active again (roadmap U.5c, worker/trip-life.ts)
 *   PUT   /admin/trips/:tripId/archive-after   {days}: days after its last date it is archived (null: the platform default)
 *   POST  /admin/trips/:tripId/delete     {confirm_name}: delete an archived trip, export first; 200 when done, 202 while it carries on
 *   PUT   /admin/trips/:tripId/switches/:name   {on}: a feature switch on for this trip before its release, or back off (roadmap O.11, worker/switches.ts)
 *   GET   /admin/trips/:tripId/switches  every declared feature switch and its state on this trip
 *   GET   /admin/deletions                the trips being deleted or deleted, and when each export goes
 *   GET   /admin/usage                    the usage dashboard: storage, requests a day and the routine's time, per trip (roadmap U.5d)
 *
 * The isolation rule (architecture §5): a platform admin manages a trip's settings, people and life, never its content. Nothing here
 * reads the trip's own database (plan, bookings, journal, files); a platform admin who is not a member still gets 403 from those
 * routes (worker/admin-trips.test.ts tries each kind).
 *
 * One write path: a change goes through worker/trip-settings-change.ts, the same checked functions the owner's routes call. Every
 * change is recorded with who made it: a row in `admin_changes` (the admin's account id and the NAMES of what changed) and an
 * `admin.change` log line.
 */
import { z } from "zod";
import type { AdminChange } from "../src/shared/log-events";
import type { AdminTripDetail } from "../src/shared/portal";
import { parseTripSettings } from "../src/shared/trip-settings";
import { tripUrl } from "./account-routes";
import { knownTrip } from "./admin-trip-db";
import type { App, Ctx, Env } from "./env";
import { err, parse } from "./http";
import { log } from "./log";
import { adminTripSwitches } from "./switches";
import { SWITCH_NAME, SWITCHES } from "../src/shared/switches";
import { lookOf } from "./portal";
import { changeTripSettings, changeTripTheme, moneyHeld, settingsConflict } from "./trip-settings-change";
import { usageReport } from "./usage";
import { advanceDeletion, ARCHIVE_AFTER_DAYS_DEFAULT, archiveDue, listDeletions, setArchiveAfter, setTripLife, startDeletion } from "./trip-life";

const noStore = { "cache-control": "no-store" } as const;

/** Who made a change: the signed-in admin's account id, or the operator's token. */
export const actorOf = (c: Ctx): string => c.get("userId") || "admin-token";

/** Record one admin change: a row in `admin_changes` and an `admin.change` line. `fields`: the NAMES of what changed, never values. */
export async function recordAdminChange(env: Pick<Env, "DB">, actor: string, action: AdminChange, about: { trip?: string; target?: string; fields?: readonly string[] } = {}): Promise<void> {
  await env.DB.prepare("INSERT INTO admin_changes (id,at,actor,action,trip_id,target_id,fields) VALUES (?,?,?,?,?,?,?)").bind(...adminChangeBinds(actor, action, about)).run();
  logAdminChange(actor, action, about);
}

type ChangeAbout = { trip?: string; target?: string; fields?: readonly string[] };
const adminChangeBinds = (actor: string, action: AdminChange, about: ChangeAbout) =>
  [`chg-${crypto.randomUUID()}`, new Date().toISOString(), actor, action, about.trip ?? null, about.target ?? null, about.fields?.length ? JSON.stringify(about.fields) : null] as const;
function logAdminChange(actor: string, action: AdminChange, about: ChangeAbout): void {
  log.info("admin.change", { action, by: actor, ...(about.trip ? { trip: about.trip } : {}), ...(about.target ? { target: about.target } : {}), ...(about.fields ? { count: about.fields.length } : {}) });
}

interface TripRow {
  id: string;
  hostname: string;
  settings: string;
  theme: string | null;
  theme_id: string | null;
  status: "live" | "pending_address";
  address_note: string | null;
  life: "active" | "archived" | "deleting";
  archive_after_days: number | null;
  archived_at: string | null;
  restored_at: string | null;
}

/** One trip as its admin page shows it. Null when it is not in the index. Reads the shared database only. */
export async function adminTripDetail(env: Pick<Env, "DB">, req: Request, tripId: string): Promise<AdminTripDetail | null> {
  const row = await env.DB.prepare("SELECT id, hostname, settings, theme, theme_id, status, address_note, life, archive_after_days, archived_at, restored_at FROM trips WHERE id=?").bind(tripId).first<TripRow>();
  if (!row || row.life === "deleting") return null;
  const [members, changes, deletion, switches] = await Promise.all([
    env.DB.prepare("SELECT user_id, display_name AS name, role FROM trip_members WHERE trip_id=? AND left_at IS NULL ORDER BY created_at, display_name").bind(tripId).all<AdminTripDetail["members"][number]>(),
    env.DB.prepare("SELECT at, action, fields FROM admin_changes WHERE trip_id=? ORDER BY at DESC LIMIT 10").bind(tripId).all<{ at: string; action: string; fields: string | null }>(),
    env.DB.prepare("SELECT stage, last_error, export_expires_at FROM trip_deletions WHERE trip_id=? AND stage NOT IN ('done','purged')").bind(tripId).first<NonNullable<AdminTripDetail["deletion"]>>(),
    adminTripSwitches(env, tripId),
  ]);
  const s = parseTripSettings(JSON.parse(row.settings));
  return {
    id: row.id,
    hostname: row.hostname,
    url: tripUrl(req, row.hostname),
    status: row.status,
    address_note: row.address_note,
    settings: { name: s.name, shortName: s.shortName, dates: { start: s.dates.start, end: s.dates.end }, timeZone: s.timeZone, currency: { code: s.money.localCurrency, symbol: s.money.localSymbol }, languages: s.languages },
    look: lookOf(row.theme),
    theme_id: row.theme_id,
    members: members.results,
    changes: changes.results.map((r) => ({ at: r.at, action: r.action, fields: r.fields ? (JSON.parse(r.fields) as string[]) : [] })),
    life: row.life === "archived" ? "archived" : "active",
    archived_at: row.archived_at,
    archive_after_days: row.archive_after_days,
    archive_default_days: ARCHIVE_AFTER_DAYS_DEFAULT,
    archive_due: row.life === "active" ? archiveDue(s.dates.end, row.archive_after_days, row.restored_at) : null,
    deletion: deletion ?? null,
    switches,
  };
}

export function registerAdminTripRoutes(app: App) {
  app.get("/admin/deletions", async (c) => c.json({ deletions: await listDeletions(c.env) }, 200, noStore));
  app.get("/admin/usage", async (c) => c.json(await usageReport(c.env), 200, noStore));

  app.get("/admin/trips/:tripId", async (c) => {
    const t = await knownTrip(c);
    if (t instanceof Response) return t;
    try {
      const detail = await adminTripDetail(c.env, c.req.raw, t.id);
      return detail ? c.json(detail, 200, noStore) : c.json({ error: "Not found" }, 404, noStore);
    } catch {
      return c.json({ error: "The trip's stored settings do not pass the schema" }, 500, noStore);
    }
  });

  // Feature switches (roadmap O.11): one turned on for this trip before its release, or back off. Recorded with the switch's name.
  app.get("/admin/trips/:tripId/switches", async (c) => {
    const t = await knownTrip(c);
    if (t instanceof Response) return t;
    return c.json({ switches: await adminTripSwitches(c.env, t.id) }, 200, noStore);
  });
  app.put("/admin/trips/:tripId/switches/:name", async (c) => {
    const t = await knownTrip(c);
    if (t instanceof Response) return t;
    const name = c.req.param("name");
    if (!SWITCH_NAME.test(name) || !Object.hasOwn(SWITCHES, name)) return c.json({ error: "There is no switch by that name" }, 404, noStore);
    const [body, bad] = await parse(c, z.object({ on: z.boolean() }).strict());
    if (bad) return bad;
    const actor = actorOf(c);
    // One batch (one transaction): the change and its audit row stand or fall together. The audit row is written only when the change
    // changed something (`changes()` is the first statement's count), and the insert only while the trip is still in the index.
    const action = body.on ? "switch_on" : "switch_off";
    const about = { trip: t.id, fields: [name] };
    const change = body.on
      ? c.env.DB.prepare("INSERT OR IGNORE INTO trip_switches (trip_id,name,turned_on_at,turned_on_by) SELECT ?1,?2,?3,?4 WHERE EXISTS (SELECT 1 FROM trips WHERE id=?1 AND life<>'deleting')").bind(t.id, name, new Date().toISOString(), actor)
      : c.env.DB.prepare("DELETE FROM trip_switches WHERE trip_id=? AND name=?").bind(t.id, name);
    const audit = c.env.DB.prepare("INSERT INTO admin_changes (id,at,actor,action,trip_id,target_id,fields) SELECT ?,?,?,?,?,?,? WHERE changes() > 0").bind(...adminChangeBinds(actor, action, about));
    const [done] = await c.env.DB.batch([change, audit]);
    if (done.meta.changes) logAdminChange(actor, action, about);
    return c.json({ switches: await adminTripSwitches(c.env, t.id) }, 200, noStore);
  });

  app.patch("/admin/trips/:tripId/settings", async (c) => {
    const t = await knownTrip(c);
    if (t instanceof Response) return t;
    const body: unknown = await c.req.json().catch(() => null);
    // Only the trip's owner says whether it uses the assistant (decided 2026-12-30): an admin who owns it does so on the trip itself.
    if (body && typeof body === "object" && "assistantOff" in body) {
      log.info("trip.settings_refused", { reason: "owner_only" }, { outcome: "rejected" });
      return c.json({ error: "Only the trip's owner can turn its assistant on or off, in the trip's own settings", code: "owner_only" }, 403, noStore);
    }
    const r = await changeTripSettings(c.env, t.id, body);
    if (!r.ok) {
      if (r.status === 404) return c.json({ error: "Not found" }, 404, noStore);
      // The same refusal as the owner's route (Q.3): the trip's own currency is fixed once it holds money.
      if (r.status === 409) return c.json(settingsConflict(r), 409, noStore);
      return c.json({ error: "Those settings are not valid", code: r.code, fields: r.fields }, 400, noStore);
    }
    await recordAdminChange(c.env, actorOf(c), "trip_settings", { trip: t.id, fields: r.changed });
    return c.json((await adminTripDetail(c.env, c.req.raw, t.id))!, 200, noStore);
  });

  // Whether the trip's own currency may still change (Q.3, N5): asked by the admin page only when someone picks another currency, so
  // the page explains a fixed currency before anyone saves. The trip's own database is read for whether money exists (the kinds, never
  // a row); the detail above never opens it.
  app.get("/admin/trips/:tripId/currency-lock", async (c) => {
    const t = await knownTrip(c);
    if (t instanceof Response) return t;
    const held = await moneyHeld(c.env, t.id);
    return c.json({ locked: held.length > 0, held }, 200, noStore);
  });

  app.put("/admin/trips/:tripId/theme", async (c) => {
    const t = await knownTrip(c);
    if (t instanceof Response) return t;
    const [body, bad] = await parse(c, z.object({ themeId: z.string().min(1).max(100) }).strict());
    if (bad) return bad;
    const r = await changeTripTheme(c.env, t.id, { themeId: body.themeId });
    if (!r.ok) return r.status === 404 ? err(c, 404, "No look in the gallery has that id") : c.json({ error: "That look is not valid", code: r.code }, 400, noStore);
    await recordAdminChange(c.env, actorOf(c), "trip_theme", { trip: t.id });
    return c.json((await adminTripDetail(c.env, c.req.raw, t.id))!, 200, noStore);
  });

  // ---------- a trip's life after it ends (roadmap U.5c) ----------
  for (const [path, to, action] of [
    ["archive", "archived", "trip_archived"],
    ["restore", "active", "trip_restored"],
  ] as const)
    app.post(`/admin/trips/:tripId/${path}`, async (c) => {
      const t = await knownTrip(c);
      if (t instanceof Response) return t;
      const r = await setTripLife(c.env, t.id, to);
      if (r === "not_found") return err(c, 404, "Not found");
      // A delete is under way (Q.2, N2): the trip cannot come back while its export is being taken or its data removed.
      if (r === "deleting") return c.json({ error: "This trip is being deleted, so it can't be restored or archived", code: "trip_deleting" }, 409, noStore);
      if (r === "ok") await recordAdminChange(c.env, actorOf(c), action, { trip: t.id });
      return c.json((await adminTripDetail(c.env, c.req.raw, t.id))!, 200, noStore);
    });

  app.put("/admin/trips/:tripId/archive-after", async (c) => {
    const t = await knownTrip(c);
    if (t instanceof Response) return t;
    const [body, bad] = await parse(c, z.object({ days: z.number().int().min(0).max(3650).nullable() }).strict());
    if (bad) return bad;
    if (!(await setArchiveAfter(c.env, t.id, body.days))) return err(c, 404, "Not found");
    await recordAdminChange(c.env, actorOf(c), "archive_after", { trip: t.id });
    return c.json((await adminTripDetail(c.env, c.req.raw, t.id))!, 200, noStore);
  });

  // Deleting: an archived trip, its name typed. The export comes first; the rest carries on in later calls or the timer if it runs long or fails.
  app.post("/admin/trips/:tripId/delete", async (c) => {
    const id = c.req.param("tripId") ?? "";
    const [body, bad] = await parse(c, z.object({ confirm_name: z.unknown() }).strict());
    if (bad) return bad;
    const started = await startDeletion(c.env, id, body.confirm_name, actorOf(c));
    if (!started.ok) {
      const error = {
        not_found: "Not found",
        not_archived: "Only an archived trip can be deleted: archive it first",
        name_mismatch: "Type the trip's name exactly to delete it",
        no_files: "File storage isn't set up, so no export can be written",
        export_kept: "An earlier delete of this trip id is finished or was stopped, and its export is still kept",
        archive_settling: "The trip was archived less than a minute ago. Wait a minute, so nothing can still be written to it, then delete it",
      }[started.code];
      return c.json({ error, code: started.code }, started.status, noStore);
    }
    // Recorded once, by the request that began this delete (not by one that carries it on).
    if (started.started) await recordAdminChange(c.env, actorOf(c), "trip_delete", { trip: id });
    const row = await advanceDeletion(c.env, id);
    const view = row && { trip_id: row.trip_id, name: row.name, stage: row.stage, last_error: row.last_error, files: row.files, bytes: row.bytes, deleted_at: row.deleted_at, export_expires_at: row.export_expires_at };
    return c.json(view, row?.stage === "done" ? 200 : 202, noStore);
  });
}
