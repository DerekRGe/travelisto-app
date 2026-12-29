/**
 * Prepare tasks changed in the app (migration 0026): "Not needed" / "No deadline" for the group or one
 * person, and tasks added by a traveler. Both are reversible, so any traveler may change them (no vote).
 *
 * Who a task is for (2026-12-09, migration 0098): a task added here is everyone's, the creator's own, or for named travelers
 * (`audience_ids`, account ids). Whoever added it, or an owner, changes that: the rule that already governs removing it. A task of the
 * plan keeps who it is for in its own row (`who`, src/shared/plan/people.ts) and is changed through the plan's write routes.
 */
import { z } from "zod";
import { CHANGED_MEANWHILE, PREP_AUDIENCE_MAX, PREP_CUSTOM_TITLE_MAX, PREP_OVERRIDE_SCOPES, PREP_OVERRIDE_STATES, type PrepCustom, type PrepOverride } from "../src/shared/api";
import { ID_TOKEN } from "../src/shared/plan/people";
import { PrepTopic } from "../src/shared/schema";
import { ensureRoster } from "./accounts";
import { isAdmin } from "./auth";
import { requireKnownTarget } from "./catalog";
import { all, now, type Row } from "./db";
import type { App, Ctx } from "./env";
import { err, isoDate, parse, targetId } from "./http";
import { commit, commitIfChanged, entityId, operation } from "./idempotency";
import { log } from "./log";
import { named } from "./people";
import { tripData } from "./trip-context";

const overrideBody = z
  .object({
    task_id: targetId,
    scope: z.enum(PREP_OVERRIDE_SCOPES),
    /** null clears it. */
    state: z.enum(PREP_OVERRIDE_STATES).nullable(),
  })
  .strict();

/** The travelers a task is for, by account id: at least one, none twice. Null (or left out) is everyone. */
const audienceIds = z
  .array(z.string().regex(ID_TOKEN))
  .min(1)
  .max(PREP_AUDIENCE_MAX)
  .refine((ids) => new Set(ids).size === ids.length, "an id is listed twice");

const customBody = z
  .object({
    topic: PrepTopic,
    title: z.string().trim().min(1).max(PREP_CUSTOM_TITLE_MAX),
    due: isoDate.nullish(),
    who: z.enum(["group", "me"]),
    audience_ids: audienceIds.nullish(),
  })
  .strict()
  .refine((d) => d.who === "group" || !d.audience_ids, "a task for just me names nobody");

const audienceBody = z.object({ audience_ids: audienceIds.nullable() }).strict();

/** The ids a row names, as stored (a JSON array). Anything else reads as nobody named: the task is everyone's. */
function storedAudience(v: unknown): string[] | null {
  if (typeof v !== "string") return null;
  try {
    const ids = JSON.parse(v) as unknown;
    const list = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : [];
    return list.length ? list : null;
  } catch {
    return null;
  }
}

export const overrideOut = (r: Row): PrepOverride => named(r, { user_id: "user", set_by_id: "set_by" }) as unknown as PrepOverride;
export const customOut = (r: Row): PrepCustom => ({ ...(named(r, { created_by_id: "created_by" }) as unknown as PrepCustom), due: (r.due as string | null) ?? null, audience_ids: storedAudience(r.audience_ids) });

const NOT_TRAVELERS = "A task can be for travelers on this trip only";
/**
 * Named people must be owners or travelers of this trip now (never a follower). `kept`: the ids the task already names, so someone who
 * has left the trip does not stop the people still on it from being changed around them.
 */
async function notTravelers(c: Ctx, ids: readonly string[] | null | undefined, kept: readonly string[] = []): Promise<boolean> {
  if (!ids?.length) return false;
  const roster = await ensureRoster(c.env);
  return ids.some((id) => {
    if (kept.includes(id)) return false;
    const m = roster.byUser.get(id);
    return !m || m.role === "follower";
  });
}

/**
 * For /api/state: every override (travelers only), and the active custom tasks this person may see.
 * Fails soft: a preview running ahead of migration 0026 must not take the whole people layer down.
 */
export async function prepState(db: D1Database, userId: string): Promise<{ prep_overrides: PrepOverride[]; prep_custom: PrepCustom[] }> {
  try {
    const [overrides, custom] = await Promise.all([
      all<Row>(db, "SELECT * FROM prep_overrides ORDER BY set_at ASC"),
      all<Row>(db, "SELECT * FROM prep_custom WHERE status='active' AND (who='group' OR created_by_id=?) ORDER BY created_at ASC", userId),
    ]);
    return { prep_overrides: overrides.map(overrideOut), prep_custom: custom.map(customOut) };
  } catch (e) {
    log.warn("db.read_degraded", { part: "prep" }, { err: e });
    return { prep_overrides: [], prep_custom: [] };
  }
}

export function registerPrepRoutes(app: App) {
  app.put("/prep/override", async (c) => {
    const [d, bad] = await parse(c, overrideBody);
    if (bad) return bad;
    const unknown = await requireKnownTarget(c, d.task_id, "tasks");
    if (unknown) return unknown;
    const user = d.scope === "me" ? c.get("userId") : "";
    const db = tripData();
    if (d.state === null) {
      await db.prepare("DELETE FROM prep_overrides WHERE task_id=? AND scope=? AND user_id=?").bind(d.task_id, d.scope, user).run();
      return c.json({ ok: true });
    }
    const row: PrepOverride = { task_id: d.task_id, scope: d.scope, user: d.scope === "me" ? c.get("user") : "", user_id: d.scope === "me" ? c.get("userId") : "", state: d.state, set_by: c.get("user"), set_by_id: c.get("userId"), set_at: now() };
    await db
      .prepare(
        `INSERT INTO prep_overrides (task_id,scope,user_id,state,set_by_id,set_at) VALUES (?,?,?,?,?,?)
         ON CONFLICT(task_id,scope,user_id) DO UPDATE SET state=excluded.state, set_by_id=excluded.set_by_id, set_at=excluded.set_at`,
      )
      .bind(row.task_id, row.scope, user, row.state, c.get("userId"), row.set_at)
      .run();
    return c.json(row);
  });

  app.post("/prep/custom", operation(), async (c) => {
    const [d, bad] = await parse(c, customBody);
    if (bad) return bad;
    if (await notTravelers(c, d.audience_ids)) return err(c, 400, NOT_TRAVELERS);
    const row: PrepCustom = {
      id: entityId(c, "pc"),
      topic: d.topic,
      title: d.title,
      due: d.due ?? null,
      who: d.who,
      audience_ids: d.audience_ids ?? null,
      created_by: c.get("user"),
      created_by_id: c.get("userId"),
      created_at: now(),
      status: "active",
    };
    const insert = tripData().prepare("INSERT INTO prep_custom (id,topic,title,due,who,audience_ids,created_by_id,created_at,status) VALUES (?,?,?,?,?,?,?,?,'active')").bind(row.id, row.topic, row.title, row.due, row.who, row.audience_ids ? JSON.stringify(row.audience_ids) : null, c.get("userId"), row.created_at);
    return (await commit(c, [insert], { status: 201, body: row })).response;
  });

  /** Hide a custom task (kept in D1, so its ticks still make sense if it's ever restored). */
  app.delete("/prep/custom/:id", operation(), async (c) => {
    const id = c.req.param("id");
    const row = await tripData().prepare("SELECT created_by_id, status FROM prep_custom WHERE id=?").bind(id).first<{ created_by_id: string; status: string }>();
    if (!row || row.status !== "active") return err(c, 404, "Not found");
    if (row.created_by_id !== c.get("userId") && !isAdmin(c)) return err(c, 403, "Only whoever added it can remove it");
    return (await commit(c, [tripData().prepare("UPDATE prep_custom SET status='removed' WHERE id=?").bind(id)], { status: 200, body: { ok: true } })).response;
  });

  /** Who a group task is for: named travelers, or everyone (null). Whoever added it or an owner, as for removing it. */
  app.put("/prep/custom/:id/audience", operation(), async (c) => {
    const [d, bad] = await parse(c, audienceBody);
    if (bad) return bad;
    const id = c.req.param("id");
    const row = await tripData().prepare("SELECT * FROM prep_custom WHERE id=?").bind(id).first<Row>();
    if (!row || row.status !== "active") return err(c, 404, "Not found");
    if (row.created_by_id !== c.get("userId") && !isAdmin(c)) return err(c, 403, "Only whoever added it, or an owner, can change who it is for");
    if (row.who !== "group") return err(c, 400, "A task for just one person names nobody else");
    if (await notTravelers(c, d.audience_ids, storedAudience(row.audience_ids) ?? [])) return err(c, 400, NOT_TRAVELERS);
    const stored = d.audience_ids ? JSON.stringify(d.audience_ids) : null;
    const body = customOut({ ...row, audience_ids: stored });
    // The row checked above is part of the UPDATE: a task removed, or given other people, after it was read is not overwritten. The
    // receipt is stored only when the row changed (as for deleting an idea, worker/backlog.ts); a lost race answers 409.
    const update = tripData().prepare("UPDATE prep_custom SET audience_ids=? WHERE id=? AND status='active' AND who='group' AND audience_ids IS ?").bind(stored, id, row.audience_ids ?? null);
    const done = await commitIfChanged(c, [update], { status: 200, body });
    if (done.kind !== "unchanged") return done.response;
    return c.json({ error: "This task changed meanwhile; reload it and try again", code: CHANGED_MEANWHILE }, 409);
  });

  // Triage: the group's custom tasks and the overrides, to copy into data/prep-tasks.csv (skill: triage-backlog).
  app.get("/triage/prep", async (c) => {
    const [custom, overrides] = await Promise.all([
      all<Row>(tripData(), "SELECT * FROM prep_custom WHERE status='active' AND who='group' ORDER BY created_at ASC"),
      all<Row>(tripData(), "SELECT * FROM prep_overrides ORDER BY set_at ASC"),
    ]);
    return c.json({ custom: custom.map(customOut), overrides: overrides.map(overrideOut) });
  });
}
