/**
 * A traveler's unavailable hours (issue 73; src/shared/availability.ts, migrations 0094 and 0097).
 *
 *   POST   /api/availability       { date, start, end, reason, user_id? }   -> the block (201)
 *   PATCH  /api/availability/:id   any of date, start, end, reason          -> the block
 *   DELETE /api/availability/:id                                            -> { ok: true }
 *
 * Only on a trip that has them turned on (`TripSettings.unavailableHours`, decided 2026-12-09): off, every write is refused (403
 * `hours_off`) and the state carries none. The rows stay stored, and show again when the trip turns them back on.
 *
 * Travelers only (userAuth refuses followers every one of these, and GET /api/state is the only way to read them). Whose block it
 * is: the session's account, or with `user_id` another traveler on THIS trip's roster, which only a trip owner may name (the block
 * then records the owner in `entered_by_id`). A traveler changes and deletes their own blocks; an owner, anyone's. Each write is an
 * operation (worker/idempotency.ts): a retry with the same key is the same block, because its id is made from the sender and the key.
 * No proposal, no routine run and no plan publish is involved, so the published plan never changes.
 * The reason is typed personal text: it is stored and sent back, and never logged.
 */
import { z } from "zod";
import { AVAILABILITY_PER_DAY_MAX, AVAILABILITY_REASON_MAX, type Availability, cleanReason, hoursOn, inTripWindow, intervalProblem } from "../src/shared/availability";
import { STOP_TIME } from "../src/shared/stop-edits";
import { isAdmin } from "./auth";
import { all, now } from "./db";
import type { App, Ctx } from "./env";
import { err, isoDate, parse } from "./http";
import { commit, entityId, operation } from "./idempotency";
import { log } from "./log";
import { nameOf, travelerIds } from "./people";
import { tripData } from "./trip-context";

interface Raw {
  id: string;
  user_id: string;
  date: string;
  start_time: string;
  end_time: string;
  reason: string;
  entered_by_id: string | null;
  created_at: string;
  updated_at: string;
}
const COLS = "id,user_id,date,start_time,end_time,reason,entered_by_id,created_at,updated_at";
const out = (r: Raw): Availability => ({
  id: r.id,
  user_id: r.user_id,
  user: nameOf(r.user_id),
  date: r.date,
  start: r.start_time,
  end: r.end_time,
  reason: r.reason,
  ...(r.entered_by_id && r.entered_by_id !== r.user_id ? { entered_by: r.entered_by_id, entered_by_name: nameOf(r.entered_by_id) } : {}),
  created_at: r.created_at,
  updated_at: r.updated_at,
});

const time = z.string().regex(STOP_TIME, "a time like 09:30, 24-hour");
const reason = z
  .string()
  .transform(cleanReason)
  .pipe(z.string().max(AVAILABILITY_REASON_MAX, `reason: at most ${AVAILABILITY_REASON_MAX} characters`));
const create = z.object({ date: isoDate, start: time, end: time, reason: reason.default(""), user_id: z.string().min(1).max(200).optional() }).strict();
const change = z.object({ date: isoDate.optional(), start: time.optional(), end: time.optional(), reason: reason.optional() }).strict().refine((b) => Object.keys(b).length > 0, "nothing to change");

/** The refusal for a date or interval that cannot be a block, or null. The trip's own window is the days a plan may use. */
function refusal(c: Ctx, b: { date: string; start: string; end: string }) {
  if (!inTripWindow(b.date)) return err(c, 400, "date: not a day of this trip");
  const bad = intervalProblem(b.start, b.end);
  if (bad === "order") return err(c, 400, "start must be before end");
  return null;
}

/** The refusal when this trip has unavailable hours turned off. */
function off(c: Ctx) {
  log.info("availability.refused", { reason: "hours_off" }, { outcome: "rejected" });
  return c.json({ error: "Unavailable hours are turned off for this trip. An owner can turn them on in Settings, This trip.", code: "hours_off" }, 403);
}

/** For /api/state (travelers). Empty while the trip has them off. Fails soft, so a trip database ahead of migration 0097 still loads. */
export async function availabilityState(db: D1Database): Promise<{ availability: Availability[] }> {
  if (!hoursOn()) return { availability: [] };
  try {
    return { availability: (await all<Raw>(db, `SELECT ${COLS} FROM availability ORDER BY date ASC, start_time ASC, id ASC`)).map(out) };
  } catch (e) {
    log.warn("db.read_degraded", { part: "availability" }, { err: e });
    return { availability: [] };
  }
}

const find = (id: string) => tripData().prepare(`SELECT ${COLS} FROM availability WHERE id=?`).bind(id).first<Raw>();

export function registerAvailabilityRoutes(app: App) {
  app.post("/availability", operation(), async (c) => {
    if (!hoursOn()) return off(c);
    const [d, bad] = await parse(c, create);
    if (bad) return bad;
    const no = refusal(c, d);
    if (no) return no;
    const me = c.get("userId");
    // Whose hours: the sender's, or (an owner only) another traveler on this trip's roster, by account id.
    const user = d.user_id ?? me;
    if (user !== me) {
      if (!isAdmin(c)) {
        log.info("availability.refused", { reason: "not_owner" }, { outcome: "rejected" });
        return err(c, 403, "Only a trip owner can enter hours for someone else");
      }
      if (!travelerIds().includes(user as never)) {
        log.info("availability.refused", { reason: "not_on_trip" }, { outcome: "rejected" });
        return err(c, 400, "user_id: not a traveler on this trip");
      }
    }
    const day = await tripData().prepare("SELECT COUNT(*) AS n FROM availability WHERE user_id=? AND date=?").bind(user, d.date).first<{ n: number }>();
    if ((day?.n ?? 0) >= AVAILABILITY_PER_DAY_MAX) return err(c, 400, "date: too many blocks on that day");
    const stamp = now();
    const row: Raw = { id: entityId(c, "av"), user_id: user, date: d.date, start_time: d.start, end_time: d.end, reason: d.reason, entered_by_id: user === me ? null : me, created_at: stamp, updated_at: stamp };
    const insert = tripData()
      .prepare(`INSERT INTO availability (${COLS}) VALUES (?,?,?,?,?,?,?,?,?)`)
      .bind(row.id, row.user_id, row.date, row.start_time, row.end_time, row.reason, row.entered_by_id, row.created_at, row.updated_at);
    return (await commit(c, [insert], { status: 201, body: out(row) })).response;
  });

  app.patch("/availability/:id", operation(), async (c) => {
    if (!hoursOn()) return off(c);
    const [d, bad] = await parse(c, change);
    if (bad) return bad;
    const id = c.req.param("id");
    const row = await find(id);
    if (!row) return err(c, 404, "Not found");
    if (row.user_id !== c.get("userId") && !isAdmin(c)) return err(c, 403, "Only the person whose hours these are, or a trip owner, can change them");
    const next: Raw = { ...row, date: d.date ?? row.date, start_time: d.start ?? row.start_time, end_time: d.end ?? row.end_time, reason: d.reason ?? row.reason, updated_at: now() };
    const no = refusal(c, { date: next.date, start: next.start_time, end: next.end_time });
    if (no) return no;
    const update = tripData().prepare("UPDATE availability SET date=?, start_time=?, end_time=?, reason=?, updated_at=? WHERE id=? AND user_id=?").bind(next.date, next.start_time, next.end_time, next.reason, next.updated_at, id, row.user_id);
    return (await commit(c, [update], { status: 200, body: out(next) })).response;
  });

  app.delete("/availability/:id", operation(), async (c) => {
    if (!hoursOn()) return off(c);
    const id = c.req.param("id");
    const row = await find(id);
    if (!row) return err(c, 404, "Not found");
    if (row.user_id !== c.get("userId") && !isAdmin(c)) return err(c, 403, "Only the person whose hours these are, or a trip owner, can delete them");
    return (await commit(c, [tripData().prepare("DELETE FROM availability WHERE id=? AND user_id=?").bind(id, row.user_id)], { status: 200, body: { ok: true } })).response;
  });
}
