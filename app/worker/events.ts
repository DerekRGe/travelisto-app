/**
 * First-party usage events (migration 0031, src/lib/track.ts) and the audit trail for changes.
 *
 * Events hold no IP, no user agent, no free text and no item ids: a route PATTERN and short slugs. Who did it
 * comes from the session, never from the body. Family members may post events (the one POST they're allowed,
 * worker/auth.ts) but only travelers read the totals. Events older than RETENTION_DAYS go in the daily cron.
 */
import { z } from "zod";
import { LANGS } from "../src/shared/api";
import { all, now, type Row } from "./db";
import type { App, Ctx, Env } from "./env";
import { err, isoDate, parse } from "./http";
import { namedRows } from "./people";
import { withinRateLimit } from "./ratelimit";
import { log } from "./log";
import { tripData } from "./trip-context";

export const RETENTION_DAYS = 400;
export const MAX_EVENTS_PER_POST = 50;
/** Posts a minute per person: a busy phone sends one every few seconds at most. */
const POSTS_PER_MINUTE = 30;
const MAX_AGE_MS = 7 * 86_400_000;

const slug = z.string().regex(/^[a-z][a-z0-9_.:-]{0,39}$/, "not a slug");
/** "/itinerary/:date", "/prepare/*": slashes, letters, digits and the route syntax, no query string. */
const pattern = z.string().regex(/^\/[A-Za-z0-9_:/*.-]{0,80}$/, "not a route pattern");

const event = z
  .object({
    kind: z.enum(["view", "action"]),
    name: slug,
    path: pattern.optional(),
    detail: slug.optional(),
    phase: z.enum(["before", "during", "after"]).optional(),
    day: z.number().int().min(1).max(60).nullable().optional(),
    session: z.string().regex(/^[a-z0-9]{6,32}$/).optional(),
    device: z.enum(["phone", "tablet", "desktop"]).optional(),
    lang: z.enum(LANGS).optional(),
    standalone: z.boolean().optional(),
    online: z.boolean().optional(),
    /** How long ago it happened, in ms: an event held while offline keeps its own time. */
    ago: z.number().int().min(0).max(MAX_AGE_MS).optional(),
  })
  .strict();
const batch = z.object({ events: z.array(event).min(1).max(MAX_EVENTS_PER_POST) }).strict();

const bit = (v: boolean | undefined) => (v === undefined ? null : v ? 1 : 0);

export interface UsageSummary {
  from: string;
  to: string;
  /** Per day, event name, person and role. */
  by_name: { day: string; name: string; user: string; role: string; n: number }[];
  /** Page views per day and route pattern. */
  by_path: { day: string; path: string; n: number; users: number }[];
}

export async function usageSummary(db: D1Database, from: string, to: string): Promise<UsageSummary> {
  const lo = `${from}T00:00:00.000Z`;
  const hi = `${to}T23:59:59.999Z`;
  const by_name = await all<Row>(db, "SELECT substr(at,1,10) day, name, user_id, role, COUNT(*) n FROM usage_events WHERE at>=? AND at<=? GROUP BY day,name,user_id,role ORDER BY day,name,user_id", lo, hi);
  const by_path = await all<Row>(db, "SELECT substr(at,1,10) day, path, COUNT(*) n, COUNT(DISTINCT user_id) users FROM usage_events WHERE kind='view' AND path IS NOT NULL AND at>=? AND at<=? GROUP BY day,path ORDER BY day,n DESC", lo, hi);
  return { from, to, by_name: namedRows(by_name, { user_id: "user" }) as unknown as UsageSummary["by_name"], by_path: by_path as unknown as UsageSummary["by_path"] };
}

const range = z.object({ from: isoDate.optional(), to: isoDate.optional() });
async function summaryFor(c: Ctx) {
  const q = range.safeParse({ from: c.req.query("from") || undefined, to: c.req.query("to") || undefined });
  if (!q.success) return err(c, 400, "from and to must be YYYY-MM-DD");
  const to = q.data.to ?? now().slice(0, 10);
  const from = q.data.from ?? new Date(Date.parse(`${to}T00:00:00Z`) - 30 * 86_400_000).toISOString().slice(0, 10);
  return c.json(await usageSummary(tripData(), from, to));
}

/** What an assistant's run wrote is kept this long: as the platform's own log lines. */
export const RUN_WRITES_DAYS = 90;
/** A sent notification's line is what stops it being sent twice, so it is kept far longer than any trigger looks back. */
export const NOTIFY_LOG_DAYS = 365;

/**
 * The cron: drop events, run writes and notification lines older than their retention. An approval's and a question's lines stay: both
 * may be open for as long as people leave them, and neither trigger has a look-back of its own (worker/notify-triggers.ts), so people
 * would be told again.
 */
export async function purgeOldEvents(env: Env, t = Date.now()): Promise<number> {
  const before = (days: number) => new Date(t - days * 86_400_000).toISOString();
  const db = tripData();
  try {
    const done = await db.batch([
      db.prepare("DELETE FROM usage_events WHERE at<?").bind(before(RETENTION_DAYS)),
      db.prepare("DELETE FROM change_events WHERE at<?").bind(before(RETENTION_DAYS)),
      db.prepare("DELETE FROM run_writes WHERE at<?").bind(before(RUN_WRITES_DAYS)),
      db.prepare("DELETE FROM notify_log WHERE created_at<? AND kind NOT IN ('approval','question')").bind(before(NOTIFY_LOG_DAYS)),
    ]);
    return done.reduce((n, r) => n + (r.meta.changes ?? 0), 0);
  } catch (e) {
    log.error("db.write_failed", e, { part: "event_purge" });
    return 0;
  }
}

/** The statement that keeps the row as it was before a delete or change, for the record: to go in the batch that makes the change. */
export const changeEventStmt = (c: Ctx, entity: "vote" | "comment" | "expense", entityId: string, action: "delete" | "change", before: unknown) =>
  tripData().prepare("INSERT INTO change_events (at,user_id,entity,entity_id,action,before) VALUES (?,?,?,?,?,?)").bind(now(), c.get("userId"), entity, entityId, action, JSON.stringify(before ?? null).slice(0, 2000));

/** The row as it was before a delete or change, kept for the record. Never throws: the change itself matters more. */
export async function recordChange(c: Ctx, entity: "vote" | "comment" | "expense", entityId: string, action: "delete" | "change", before: unknown): Promise<void> {
  try {
    await changeEventStmt(c, entity, entityId, action, before).run();
  } catch (e) {
    log.error("db.write_failed", e, { part: "change_event" });
  }
}

export function registerEventRoutes(app: App) {
  app.post("/events", async (c) => {
    const [d, bad] = await parse(c, batch);
    if (bad) return bad;
    if (!(await withinRateLimit(c.env.DB, `${c.get("email")}:events`, POSTS_PER_MINUTE))) {
      c.header("Retry-After", "60");
      return err(c, 429, "Too many events; try again in a minute");
    }
    const t = Date.now();
    const user = c.get("userId");
    const role = c.get("role");
    await tripData().batch(
      d.events.map((e) =>
        tripData().prepare("INSERT INTO usage_events (at,user_id,role,kind,name,path,detail,phase,day,session,device,lang,standalone,online) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(
          new Date(t - (e.ago ?? 0)).toISOString(), user, role, e.kind, e.name, e.path ?? null, e.detail ?? null, e.phase ?? null, e.day ?? null, e.session ?? null, e.device ?? null, e.lang ?? null, bit(e.standalone), bit(e.online),
        ),
      ),
    );
    return c.json({ ok: true, n: d.events.length }, 201);
  });
  // Travelers only (userAuth refuses family for everything but POST /events): totals, never single events.
  app.get("/events/summary", summaryFor);
  app.get("/triage/events/summary", summaryFor);
}
