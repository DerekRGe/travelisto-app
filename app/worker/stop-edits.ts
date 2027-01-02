/**
 * Changes to the days' stops (C1; migrations 0033, 0044, 0045 and 0047, src/shared/stop-edits.ts). Any traveler adds,
 * drops, moves, retimes, notes or marks optional a stop at once, with no vote; Undo reverts the edit, and Undo of that
 * restores it. The window is the group rule "Who can change a day's stops directly" (worker/group-rules.ts,
 * `editableNow`): "near" is today and tomorrow (trip time, TRIP_TZ), or while the trip is under way every day from
 * today to the last trip day, and a later day goes to the group as a proposal; "any" is every trip day from today on.
 * Family members see the result only, in the plan file the worker serves them (worker/assets.ts): keys, names, times
 * and kinds, never notes or who.
 *
 * `POST /stops/changes` (switch `day-in-place`) changes a day in place: its title and summary, and any stop, planned or added, everything one
 * Save changed as one operation with one Undo.
 *
 * Triage folds an edit into the day file once its day is over (triage-backlog step 3g): GET /api/triage/pending
 * lists them as `stop_edits`, and POST /api/triage/stop-edits/applied marks them applied. An edit that put a stop on
 * a day after tomorrow (any change there, judged when it was made) is also reviewed once (step 3h): `stop_reviews` lists those, and POST
 * /api/triage/stop-edits/reviewed marks them, with the proposal triage opened when the edit was unreasonable.
 */
import { emptyOn, type Read, readOne } from "./reads";
import { z } from "zod";
import { tripSettings } from "../src/shared/trip-settings";
import { isAdmin } from "./auth";
import { pastDaysFor } from "../src/shared/group-rules";
import { ADDED_STOP_KINDS, addDays, editableNow, editWindowEnd, IN_PLACE_ACTIONS, needsReview, STOP_EDIT_ACTIONS, STOP_EDIT_ID, STOP_TIME, type StopEdit } from "../src/shared/stop-edits";
import { ACTIVE_DAYS_SQL, settleCutoff, settledEdits } from "./timer-stops";
import { OUTCOME_KEY, STOP_KEY, STOP_OUTCOMES } from "../src/shared/stops";
import { requireKnownTarget } from "./catalog";
import { all, markDirty, now, type Row } from "./db";
import { formatPeople, parsePeople } from "../src/shared/plan/people";
import { named, planNameText, resolvePerson } from "./people";
import { fenced, isFenceRefusal } from "./plan/store";
import { outcomeStmt, renameOutcomeStmts, stopOutcomeState } from "./stops";
import type { App, Ctx } from "./env";
import { shiftNow } from "../src/shared/deadline";
import { tripToday } from "./fx";
import { actionTime, err, parse } from "./http";
import { commit, commitIfChanged, operation } from "./idempotency";
import { log } from "./log";
import { switchOnForTrip } from "./switches";
import { readGroupRules } from "./group-rules";
import { tripData } from "./trip-context";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const text = (max: number) => z.string().trim().min(1).max(max);
const ITEM_ID = /^[a-z0-9][a-z0-9-]{0,80}$/;

const editBody = z
  .object({
    id: z.string().regex(STOP_EDIT_ID, "not an edit id"),
    date: z.string().regex(DATE, "not a date"),
    action: z.enum(STOP_EDIT_ACTIONS),
    stop_key: z.string().regex(STOP_KEY, "not a stop key").optional(),
    item_id: z.string().regex(ITEM_ID, "not an item id").optional(),
    title: text(120).optional(),
    /** rename: "" takes an earlier local name away (an add never sends one empty). */
    title_local: z.union([text(60), z.literal("")]).optional(),
    /** rename: the name is the one the stop had; only its kind or address is new (migration 0112). */
    same_name: z.boolean().optional(),
    kind: z.enum(ADDED_STOP_KINDS).optional(),
    /** Who the stop is for: account ids joined with + (src/shared/plan/people.ts), or their names as the app lists them ("Blair, Casey"): stored as ids. */
    stop_group: z.union([text(200), z.literal("")]).optional(),
    /** retime: "" takes the time away (changing a day in place). */
    time: z.union([z.string().regex(STOP_TIME, "time must be HH:MM"), z.literal("")]).optional(),
    note: z.union([text(1000), z.literal("")]).optional(),
    /** day_summary: the day's one short line ("" = none). */
    summary: z.union([text(300), z.literal("")]).optional(),
    /** travel: the way to the stop ("" = none). */
    travel: z.union([text(500), z.literal("")]).optional(),
    /** add: where an event is, as a traveler typed it; triage puts it on the map (migration 0102). */
    address: z.union([text(200), z.literal("")]).optional(),
    to_date: z.string().regex(DATE, "not a date").optional(),
    /** add / retime: when it ends; retime "" takes the end away. */
    end_time: z.union([z.string().regex(STOP_TIME, "end_time must be HH:MM"), z.literal("")]).optional(),
    /** add: a block's places. */
    refs: z.array(z.string().regex(ITEM_ID, "not an item id")).max(30).refine((r) => new Set(r).size === r.length, "refs lists a place twice").optional(),
    /** block: put item_id in, or take it out. */
    member: z.enum(["in", "out"]).optional(),
    /** optional: mark the stop optional (true) or part of the day (false). */
    optional: z.boolean().optional(),
  })
  .strict()
  .superRefine((d, ctx) => {
    const need = (ok: boolean, message: string) => ok || ctx.addIssue({ code: "custom", message });
    const only = (fields: (keyof typeof d)[]) => {
      const extra = (["stop_key", "item_id", "title", "title_local", "same_name", "kind", "stop_group", "time", "note", "address", "to_date", "end_time", "refs", "member", "optional", "summary", "travel"] as const).filter((f) => d[f] !== undefined && !fields.includes(f));
      need(!extra.length, `${d.action} doesn't take ${extra.join(", ")}`);
    };
    const endAfterStart = () => need(!d.end_time || (!!d.time && d.end_time > d.time), "end_time needs a time and comes after it");
    need(d.action === "notes" || (d.note?.length ?? 0) <= 300, "note: at most 300 characters");
    if (d.action === "day_title" || d.action === "day_summary") {
      if (d.action === "day_title") need(!!d.title, "day_title needs a title");
      else need(d.summary !== undefined, "day_summary needs a summary (empty takes it away)");
      only([d.action === "day_title" ? "title" : "summary"]);
      return;
    }
    if (d.action === "add") {
      need(d.time !== "" && d.stop_group !== "" && d.note !== "", "add takes no empty time, stop_group or note");
      need(!!d.title, "add needs a title (the item's name or a typed one)");
      need(d.title_local !== "" && d.address !== "", "add takes no empty title_local or address");
      need(d.end_time !== "", "add takes no empty end_time");
      endAfterStart();
      if (d.refs) need(!!d.time && !!d.end_time, "a block needs a time and an end_time");
      only(["item_id", "title", "title_local", "kind", "stop_group", "time", "note", "address", "end_time", "refs"]);
      return;
    }
    need(!!d.stop_key, `${d.action} needs a stop_key`);
    if (d.action === "block") {
      need(!!d.item_id && !!d.member, "block needs an item_id and member (in or out)");
      only(["stop_key", "item_id", "member"]);
      return;
    }
    need(!!d.stop_key, `${d.action} needs a stop_key`);
    if (d.action === "drop") only(["stop_key"]);
    if (d.action === "move") {
      need(!!d.to_date && d.to_date !== d.date, "move needs a to_date other than date");
      only(["stop_key", "to_date"]);
    }
    if (d.action === "retime") {
      need(d.time !== undefined, "retime needs a time");
      endAfterStart();
      only(["stop_key", "time", "end_time"]);
    }
    if (d.action === "note") {
      need(!!d.note, "note needs a note");
      only(["stop_key", "note"]);
    }
    if (d.action === "optional") {
      need(d.optional !== undefined, "optional needs optional (true or false)");
      only(["stop_key", "optional"]);
    }
    if (d.action === "rename") {
      need(!!d.title, "rename needs a title");
      only(["stop_key", "title", "title_local", "same_name", "kind", "address"]);
    }
    if (d.action === "people") {
      need(d.stop_group !== undefined, "people needs a stop_group (empty: everyone)");
      only(["stop_key", "stop_group"]);
    }
    if (d.action === "travel") {
      need(d.travel !== undefined, "travel needs travel (empty takes it away)");
      only(["stop_key", "travel"]);
    }
    if (d.action === "notes") {
      need(d.note !== undefined, "notes needs a note (empty takes them away)");
      only(["stop_key", "note"]);
    }
  });

const editIds = z.array(z.string().regex(STOP_EDIT_ID, "not an edit id")).max(40).default([]);
/** POST /stops/changes: what one Save (or one Undo) changes on a day. */
const changesBody = z
  .object({
    edits: z.array(editBody).max(12).default([]),
    undo: editIds,
    redo: editIds,
    marks: z.array(z.object({ stop_key: z.string().regex(OUTCOME_KEY, "not a stop key"), outcome: z.enum(STOP_OUTCOMES).nullable() }).strict()).max(6).default([]),
  })
  .strict()
  .superRefine((d, ctx) => {
    const ids = [...d.edits.map((e) => e.id), ...d.undo, ...d.redo];
    if (!ids.length && !d.marks.length) ctx.addIssue({ code: "custom", message: "nothing to change" });
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: "custom", message: "a change is named twice" });
  });

/** What says where these stops are now: their moves that hold. Read before a request's days are worked out, and again as it is stored. */
const MOVES = "COALESCE((SELECT group_concat(id) FROM (SELECT id FROM stop_edits WHERE action='move' AND reverted_at IS NULL AND applied_at IS NULL AND stop_key IN (SELECT value FROM json_each(?)) ORDER BY id)), '')";
/** None of these changes has gone into the plan. */
const WAITING = "NOT EXISTS (SELECT 1 FROM stop_edits WHERE applied_at IS NOT NULL AND id IN (SELECT value FROM json_each(?)))";
/** The stop a stored change is about: an added stop is named by its own add. */
const keyOf = (r: Row): string | undefined => (r.action === "add" ? `${r.date}~${r.id}` : ((r.stop_key as string | null) ?? undefined));

/** Triage wrote these edits into the day files. `renames`: stop keys that changed in the file (old → new). */
const appliedBody = z
  .object({
    applied: z.array(z.string().regex(STOP_EDIT_ID)).min(1).max(200),
    renames: z.record(z.string().regex(STOP_KEY), z.string().regex(STOP_KEY)).optional(),
  })
  .strict();

/** Triage put these events' typed addresses on the map: each add now refers to the place it made (`item_id`). */
const placedBody = z
  .object({
    placed: z
      .array(z.object({ id: z.string().regex(STOP_EDIT_ID), item_id: z.string().regex(ITEM_ID, "not an item id") }).strict())
      .min(1)
      .max(100),
  })
  .strict();

/** Triage looked at these edits (step 3h). `changeset`: the proposal it opened about the edit, if it was unreasonable. */
const reviewedBody = z
  .object({
    reviewed: z
      .array(z.object({ id: z.string().regex(STOP_EDIT_ID), changeset: z.string().regex(/^\d{4}-\d{2}-\d{2}-\d{2,3}$/, "not a change set id").optional() }).strict())
      .min(1)
      .max(200),
  })
  .strict();

/** The columns an insert writes, in order; the review columns are only ever set by triage. */
const COLS = "id,date,action,stop_key,item_id,title,title_local,kind,stop_group,time,note,to_date,set_by_id,set_at,reverted_at,reverted_by_id,applied_at,end_time,refs,member,optional,address,summary,travel,same_name";
export const READ_COLS = `${COLS},reviewed_at,review_changeset`;
/** `refs` is stored as JSON text. */
const parseRefs = (v: unknown): string[] | undefined => {
  if (typeof v !== "string") return undefined;
  try {
    const a = JSON.parse(v) as unknown;
    return Array.isArray(a) ? a.filter((x): x is string => typeof x === "string") : undefined;
  } catch {
    return undefined;
  }
};
const out = (r: Row): StopEdit =>
  Object.fromEntries(
    Object.entries(named(r, { set_by_id: "set_by", reverted_by_id: "reverted_by" }))
      .filter(([, v]) => v !== null && v !== undefined)
      .map(([k, v]) => [k, k === "refs" ? parseRefs(v) : k === "optional" || k === "same_name" ? v === 1 || v === true : v]),
  ) as unknown as StopEdit;
/** A stored edit as the app reads it (the timer, worker/timer-stops.ts, reads the rows the same way). */
export const stopEditOut = out;
const byId = async (db: D1Database, id: string) => db.prepare(`SELECT ${READ_COLS} FROM stop_edits WHERE id=?`).bind(id).first<Row>();

const PAST_LOCKED = "The trip owner has locked past days.";

/**
 * Whether one of these days has passed and is locked for this person. By the clock now, never the time the phone says the person acted:
 * a change that arrives after the lock is refused whenever it was made, or a phone's clock would open what the owner closed.
 */
async function lockedNow(c: Ctx, dates: (string | null | undefined)[], afterTrip: string): Promise<boolean> {
  const today = tripToday(shiftNow());
  return afterTrip === "locked" && !isAdmin(c) && dates.some((d) => d && d < today) && (await switchOnForTrip(c, "past-days-open"));
}

/** A saved order for a day that has passed, while past days are locked and this person is not an owner: the refusal, else nothing. */
export async function pastDayLocked(c: Ctx, date: string): Promise<Response | undefined> {
  if (!(await lockedNow(c, [date], (await readGroupRules(tripData())).after_trip))) return undefined;
  return c.json({ error: PAST_LOCKED, code: "past_days_locked" }, 422);
}

/**
 * Judged at the moment the person acted (`x-action-at`, plausible only), so an edit made offline today still counts
 * after midnight, by the group's stored rule for which days can be changed straight away. A lock on past days is the exception (`lockedNow`).
 */
const outsideWindow = async (c: Ctx, dates: (string | null | undefined)[]) => {
  const today = tripToday(shiftNow(actionTime(c).at));
  const rules = await readGroupRules(tripData());
  const scope = rules.stop_edits;
  if (await lockedNow(c, dates, rules.after_trip)) return c.json({ error: PAST_LOCKED, code: "past_days_locked" }, 422);
  if (dates.every((d) => !d || editableNow(d, today, scope))) return undefined;
  // A day that has passed: whoever the group rule lets correct it. The switch is read only for these.
  const open = await switchOnForTrip(c, "past-days-open");
  const past = pastDaysFor(rules, isAdmin(c), open);
  if (dates.every((d) => !d || editableNow(d, today, scope, past))) return undefined;
  if (open && past === "none" && dates.some((d) => d && d < today)) return c.json({ error: PAST_LOCKED, code: "past_days_locked" }, 422);
  if (today > tripSettings().dates.end) return c.json({ error: "The trip is over, so its days are closed.", code: "not_today_or_tomorrow" }, 422);
  const wide = editWindowEnd(today, scope) !== addDays(today, 1);
  const error = wide
    ? "Only today and the trip days after it can be changed straight away. A day that has passed is closed."
    : "Only today's and tomorrow's stops can be changed straight away. For a later day, suggest the change to the group.";
  return c.json({ error, code: "not_today_or_tomorrow" }, 422);
};

/** Edits every reader lays over the plan: not reverted, and not yet in a day file (or written there in the last two days, until the deploy that has them is everywhere). */
const liveEditStmt = (db: D1Database) =>
  db
    .prepare(`SELECT ${READ_COLS} FROM stop_edits WHERE reverted_at IS NULL AND (applied_at IS NULL OR applied_at > ?) ORDER BY set_at ASC, id ASC`)
    .bind(new Date(Date.now() - 2 * 86_400_000).toISOString());
const liveEdits = async (db: D1Database): Promise<StopEdit[]> => (await liveEditStmt(db).all<Row>()).results.map(out);

/** For the family plan (worker/assets.ts). Throws on a database fault: the caller then serves the plan as it is. */
export const servedStopEdits = liveEdits;

/** The ids a group is written with, from ids or names ("a+b", "Blair, Casey", "Blair and Casey"); undefined when someone named is not on the trip. A placeholder stays one. */
function groupIds(text: string): string | undefined {
  const ids: string[] = [];
  for (const part of text.split(/\s*(?:\+|,|&|\band\b)\s*/i).filter(Boolean)) {
    const id = resolvePerson(part);
    if (!id) return undefined;
    ids.push(id);
  }
  return ids.length ? formatPeople(ids) : undefined;
}

/** The people a stop is for by name, as the app shows them, with their ids beside. */
const withNames = (e: StopEdit): StopEdit => (e.stop_group ? { ...e, stop_group: planNameText(e.stop_group, "group"), stop_group_ids: parsePeople(e.stop_group) } : e);
/** A stored edit as the app is answered with it. */
const shown = (r: Row): StopEdit => withNames(out(r));

/** For /api/state. Fails soft, so a preview ahead of migration 0033 still loads. The people a stop is for are named here, like every other person the app reads. */
export const stopEditRead = (db: D1Database): Read<{ stop_edits: StopEdit[] }> => ({
  stmts: [liveEditStmt(db)],
  out: ([rows]) => ({ stop_edits: rows.map(out).map(withNames) }),
  failed: emptyOn("stop_edits", { stop_edits: [] }),
});
export const stopEditState = (db: D1Database) => readOne(db, stopEditRead(db));

/** For /api/triage/pending: edits on days that are over and left alone for a day (`settledEdits`), not yet written into the day files. Fails soft. */
export async function pendingStopEdits(db: D1Database, t = shiftNow()): Promise<StopEdit[]> {
  try {
    const today = tripToday(t);
    const rows = await all<Row>(
      db,
      `SELECT ${READ_COLS} FROM stop_edits WHERE reverted_at IS NULL AND applied_at IS NULL AND date < ? AND (to_date IS NULL OR to_date < ?) ORDER BY date ASC, set_at ASC, id ASC`,
      today,
      today,
    );
    const active = await all<{ date: string }>(db, ACTIVE_DAYS_SQL, settleCutoff(t));
    return settledEdits(rows.map(out), new Set(active.map((r) => r.date)));
  } catch (e) {
    log.warn("db.read_degraded", { part: "stop_edits" }, { err: e });
    return [];
  }
}

/**
 * Each of these events now refers to its place (`item_id`): the one write behind POST /triage/stop-edits/placed and the timer's own
 * (worker/geo-fill.ts). Returns the ids it did not match (reverted, already placed, or not an add with an address).
 */
export async function placeStopEdits(db: D1Database, placed: readonly { id: string; item_id: string }[]): Promise<string[]> {
  const results = await db.batch(placed.map((p) => db.prepare("UPDATE stop_edits SET item_id=? WHERE id=? AND action IN ('add','rename') AND address IS NOT NULL AND item_id IS NULL AND reverted_at IS NULL").bind(p.item_id, p.id)));
  return placed.filter((_, i) => !results[i]?.meta.changes).map((p) => p.id);
}

/** The meta key that says the timer made a place for this event and is waiting for a publish to link it (worker/geo-fill.ts). */
export const PLACE_MADE = "geo_place:";

/**
 * Only the address a stop has now: an add whose stop was since renamed with an address, or a rename a later address overtook, is not
 * listed (planDay reads the latest address). SQL on `stop_edits`.
 */
const STOP_PLACE_CURRENT = `NOT (action='add' AND EXISTS (SELECT 1 FROM stop_edits r WHERE r.action='rename' AND r.reverted_at IS NULL AND r.address IS NOT NULL AND r.stop_key = stop_edits.date || '~' || stop_edits.id))
  AND NOT (action='rename' AND EXISTS (SELECT 1 FROM stop_edits r WHERE r.action='rename' AND r.reverted_at IS NULL AND r.address IS NOT NULL AND r.stop_key = stop_edits.stop_key AND (r.set_at > stop_edits.set_at OR (r.set_at = stop_edits.set_at AND r.id > stop_edits.id))))`;

/** The name a stop has now, for the address of it that `stop_edits` holds: that change may be older than the name, and the place made for it takes the name. */
const NAME_NOW = `COALESCE(
  (SELECT r.title FROM stop_edits r WHERE r.action='rename' AND r.reverted_at IS NULL AND COALESCE(r.same_name,0)=0 AND r.stop_key = CASE stop_edits.action WHEN 'add' THEN stop_edits.date || '~' || stop_edits.id ELSE stop_edits.stop_key END ORDER BY r.set_at DESC, r.id DESC LIMIT 1),
  (SELECT a.title FROM stop_edits a WHERE a.action='add' AND stop_edits.action='rename' AND a.id = substr(stop_edits.stop_key, 12)))`;

/**
 * For /api/triage/pending: events added with a typed address (`address`, migration 0102) that no place stands for yet,
 * not reverted and not yet in a day file, whatever their day: triage makes each a place and links it with POST
 * /triage/stop-edits/placed, so the event has its pin and Directions before its day. An event the timer has already made a place for
 * (waiting for a publish before it links it) is not listed. Fails soft.
 */
export async function pendingStopPlaces(db: D1Database): Promise<StopEdit[]> {
  try {
    const rows = await all<Row>(db, `SELECT ${READ_COLS}, ${NAME_NOW} AS name_now FROM stop_edits WHERE reverted_at IS NULL AND applied_at IS NULL AND action IN ('add','rename') AND address IS NOT NULL AND address <> '' AND item_id IS NULL AND id NOT IN (SELECT substr(key, ${PLACE_MADE.length + 1}) FROM meta WHERE key LIKE '${PLACE_MADE}%') AND ${STOP_PLACE_CURRENT} ORDER BY date ASC, set_at ASC, id ASC`);
    return rows.map(({ name_now, ...r }) => out({ ...r, title: name_now ?? r.title }));
  } catch (e) {
    log.warn("db.read_degraded", { part: "stop_edits" }, { err: e });
    return [];
  }
}

/**
 * For /api/triage/pending: live edits that change a day after tomorrow (an add, drop, retime, block or optional on
 * that day, or a move to it; a note changes nothing), judged by when the edit was made, not yet reviewed, on days that
 * haven't started.
 * Before migration 0047 only adds and moves could reach that far (while the trip was under way); with the group rule
 * "any" every kind of edit can. Fails soft.
 */
export async function pendingStopReviews(db: D1Database, t = shiftNow()): Promise<StopEdit[]> {
  try {
    const today = tripToday(t);
    const rows = await all<Row>(
      db,
      `SELECT ${READ_COLS} FROM stop_edits WHERE reverted_at IS NULL AND applied_at IS NULL AND reviewed_at IS NULL AND action NOT IN ('note','notes','day_title','day_summary','people','travel') ORDER BY set_at ASC, id ASC`,
    );
    return rows.map(out).filter((e) => {
      const target = e.action === "move" ? e.to_date : e.date;
      return !!target && target > today && needsReview(target, tripToday(Date.parse(e.set_at)));
    });
  } catch (e) {
    log.warn("db.read_degraded", { part: "stop_edits" }, { err: e });
    return [];
  }
}

/** Same edit sent again (a retry without its idempotency receipt): answer with the row; a different one under the same id is a conflict. */
const sameEdit = (row: Row, d: z.infer<typeof editBody>, user: string) =>
  row.set_by_id === user && row.action === d.action && row.date === d.date && (row.stop_key ?? undefined) === d.stop_key && (row.item_id ?? undefined) === d.item_id;

/** `sameEdit`, and every word of it the same: what one Save sent is one change, so any difference makes it another. */
const sameChange = (row: Row, d: z.infer<typeof editBody>, user: string) => {
  const is = (stored: unknown, sent: unknown) => (stored ?? null) === (sent ?? null);
  return (
    sameEdit({ ...row, item_id: d.item_id ? row.item_id : null }, d, user) &&
    (["title", "title_local", "kind", "time", "note", "to_date", "end_time", "member", "address", "summary", "travel"] as const).every((k) => is(row[k], d[k])) &&
    is(row.stop_group, d.stop_group ? groupIds(d.stop_group) : d.stop_group) &&
    is(row.refs, d.refs && JSON.stringify(d.refs)) &&
    is(row.optional === null ? null : Boolean(row.optional), d.optional) &&
    is(row.same_name === null ? null : Boolean(row.same_name), d.same_name)
  );
};

/**
 * Triage wrote these edits into the day files: mark them applied, and carry Went / Skip and later edits over to the keys that changed
 * (`renames`, old key to new). What `POST /triage/stop-edits/applied` runs, and the timer (worker/timer-stops.ts).
 */
export function appliedStopEditStatements(db: D1Database, applied: readonly string[], renameMap: Record<string, string>, at: string): D1PreparedStatement[] {
  const renames = Object.entries(renameMap).filter(([from, to]) => from !== to);
  return [
    ...applied.map((id) => db.prepare("UPDATE stop_edits SET applied_at=? WHERE id=? AND applied_at IS NULL AND reverted_at IS NULL").bind(at, id)),
    // Two steps, so a swap (n2 ↔ n5) doesn't collide.
    // A block's places carry their Went / Skip over too (`<key>#<item>`, renameOutcomeStmts).
    ...renames.flatMap(([from, to]) => [renameOutcomeStmts(db, from, to).first, db.prepare("UPDATE stop_edits SET stop_key=? WHERE stop_key=?").bind(`~${to}`, from)]),
    ...renames.flatMap(([from, to]) => [renameOutcomeStmts(db, from, to).second, db.prepare("UPDATE stop_edits SET stop_key=? WHERE stop_key=?").bind(to, `~${to}`)]),
  ];
}

/** One edit checked and ready to store: the row the app is answered with, and the values of its insert. */
interface Prepared {
  row: StopEdit;
  values: (string | number | null)[];
}
const PLACEHOLDERS = "?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,NULL,NULL,?,?,?,?,?,?,?,?";
const insertEdit = (db: D1Database, values: Prepared["values"]) => db.prepare(`INSERT INTO stop_edits (${COLS}) VALUES (${PLACEHOLDERS})`).bind(...values);
/** Take a change back (`reverted_at` set on the row) or put it back. */
const undoStmt = (db: D1Database, r: Row, at: string) =>
  db.prepare("UPDATE stop_edits SET reverted_at=?, reverted_by_id=?, restored_at=COALESCE(?, restored_at) WHERE id=? AND applied_at IS NULL").bind(r.reverted_at, r.reverted_by_id, r.reverted_at ? null : at, r.id);

/** The day a stop is on now (its latest move that holds, else its own day): the edit window is asked about that day too, whatever day the request names. */
async function dayNow(db: D1Database, key: string | undefined): Promise<string | undefined> {
  if (!key) return undefined;
  const m = await db.prepare("SELECT to_date FROM stop_edits WHERE action='move' AND stop_key=? AND reverted_at IS NULL AND applied_at IS NULL ORDER BY set_at DESC, id DESC LIMIT 1").bind(key).first<{ to_date: string | null }>();
  return m?.to_date ?? key.slice(0, 10);
}

/** An edit's own checks (the window is the route's). `inPlace`: it came with changing a day in place, so a stop of the plan can be renamed too. */
async function prepareEdit(c: Ctx, db: D1Database, d: z.infer<typeof editBody>, inPlace: boolean): Promise<Prepared | Response> {
  /** rename: the place the stop already has, when the rename keeps its address. */
  let carried: string | undefined;
  // A rename takes a stop added in the app (its key is its add's date and id), still waiting to go into a day file.
  if (d.action === "rename") {
    const found = await byId(db, d.stop_key!.slice(11));
    const isAdd = !!found && found.action === "add" && d.stop_key === `${found.date}~${found.id}`;
    if (isAdd && found.reverted_at) return err(c, 409, "That stop was taken out");
    // A stop of the plan itself, or an added one that is in the plan by now: only where a day is changed in place.
    const add = isAdd && !(inPlace && found.applied_at) ? found : undefined;
    if (!add && !inPlace) return err(c, 400, "Only a stop added in the app can be renamed");
    if (!add && d.address) return err(c, 400, "address: only a stop added in the app takes one");
    if (add) {
      // On the stop's own day, so the window above was checked against the day the rename changes (and the fold reads it there).
      if (!inPlace && d.date !== add.date) return err(c, 400, "date: a rename is made on the day of the stop it renames");
      if (add.applied_at) return err(c, 409, "This stop is already in the plan. Suggest another change to the group instead.");
      // A place from our list keeps its own address: only a typed-in stop or an event takes a "Where".
      if (add.item_id && !add.address && d.address) return err(c, 400, "address: a place from our list keeps its own address");
      // The same address the stop has now keeps its place (a name-only change resends it): the rename carries that place along, so it
      // is not listed as a new address to put on the map.
      if (d.address) {
        const last = await db.prepare(`SELECT ${READ_COLS} FROM stop_edits WHERE action='rename' AND stop_key=? AND reverted_at IS NULL AND address IS NOT NULL ORDER BY set_at DESC, id DESC LIMIT 1`).bind(d.stop_key!).first<Row>();
        const lastAddress = (last?.address as string | null | undefined) ?? undefined;
        const lastItem = (last?.item_id as string | null | undefined) ?? undefined;
        const addAddress = (add.address as string | null | undefined) ?? undefined;
        const addItem = (add.item_id as string | null | undefined) ?? undefined;
        const address = last && lastAddress !== undefined ? lastAddress : addAddress;
        const place = last ? (lastItem ?? (lastAddress !== undefined && lastAddress !== addAddress ? undefined : addItem)) : addItem;
        if (place && d.address === address) carried = place;
    }
    }
  }
  for (const id of [d.item_id, ...(d.refs ?? [])]) {
    if (!id) continue;
    const unknown = await requireKnownTarget(c, id, "items");
    if (unknown) return unknown;
  }
  // Who a stop is for is stored as account ids, like the plan's own stops (a rename shows at once); the app sends the names it lists, or ids.
  const group = d.stop_group ? groupIds(d.stop_group) : undefined;
  if (d.stop_group && !group) return err(c, 400, "stop_group: only people on this trip can be named");
  const row: StopEdit = { ...d, ...(carried ? { item_id: carried } : {}), set_by: c.get("user"), set_by_id: c.get("userId"), set_at: now() };
  const values: Prepared["values"] = [row.id, row.date, row.action, d.stop_key ?? null, d.item_id ?? carried ?? null, d.title ?? null, d.title_local ?? null, d.kind ?? null, group ?? (d.stop_group === "" ? "" : null), d.time ?? null, d.note ?? null, d.to_date ?? null, c.get("userId"), row.set_at, d.end_time ?? null, d.refs ? JSON.stringify(d.refs) : null, d.member ?? null, d.optional === undefined ? null : d.optional ? 1 : 0, d.address ?? null, d.summary ?? null, d.travel ?? null, d.same_name === undefined ? null : d.same_name ? 1 : 0];
  return { row: withNames({ ...row, ...(group ? { stop_group: group } : {}) }), values };
}

export function registerStopEditRoutes(app: App) {
  app.post("/stops/edits", operation(), async (c) => {
    const [d, bad] = await parse(c, editBody);
    if (bad) return bad;
    const db = tripData();
    const user = c.get("userId");
    const had = await byId(db, d.id);
    if (had) return sameEdit(had, d, user) ? c.json(out(had)) : err(c, 409, "This edit id was used for another change");
    // Changing a day in place sends everything one Save changed as one operation.
    if (IN_PLACE_ACTIONS.includes(d.action) || d.time === "") return err(c, 400, `${d.action}: send this change to /api/stops/changes`);
    const outside = await outsideWindow(c, [d.date, d.to_date, await dayNow(db, d.stop_key)]);
    if (outside) return outside;
    const made = await prepareEdit(c, db, d, false);
    if (made instanceof Response) return made;
    if (d.action === "rename") {
      // Only while its add is still waiting: an add that went into a day file (or was undone) since the check above takes no rename.
      const guarded = db
        .prepare(`INSERT INTO stop_edits (${COLS}) SELECT ${PLACEHOLDERS} WHERE EXISTS (SELECT 1 FROM stop_edits WHERE id=? AND action='add' AND applied_at IS NULL AND reverted_at IS NULL)`)
        .bind(...made.values, d.stop_key!.slice(11));
      const sent = await commitIfChanged(c, [guarded], { status: 201, body: made.row });
      if (sent.kind === "unchanged") return err(c, 409, "This stop changed meanwhile: it is in the plan now, or was taken out. Open the day again.");
      if (sent.kind === "stored") await markDirty(db);
      return sent.response;
    }
    const done = await commit(c, [insertEdit(db, made.values)], { status: 201, body: made.row });
    if (done.kind === "stored") await markDirty(db);
    return done.response;
  });

  /**
   * Changing a day in place (roadmap E.4 to E.6, switch `day-in-place`): everything one Save, one Undo or one "we went there instead"
   * changes, stored whole or not at all, so one Undo takes all of it back. `edits` are new changes; `undo` and `redo` name earlier ones to
   * take back and to put back; `marks` set Went / Skipped (null: no mark). Every day it touches must be one this person can change.
   */
  app.post("/stops/changes", operation(), async (c) => {
    const [d, bad] = await parse(c, changesBody);
    if (bad) return bad;
    if (!(await switchOnForTrip(c, "day-in-place"))) return err(c, 404, "Changing a day in place is not on for this trip");
    const db = tripData();
    const user = c.get("userId");
    const had = (await Promise.all(d.edits.map((e) => byId(db, e.id)))).filter((r): r is Row => !!r);
    if (had.length) {
      // Sent again without its receipt: the answer is what is stored, not what this request asks for.
      if (had.length !== d.edits.length || !d.edits.every((e, i) => sameChange(had[i], e, user))) return err(c, 409, "This edit id was used for another change");
      const others = (await Promise.all([...d.undo, ...d.redo].map((id) => byId(db, id)))).filter((r): r is Row => !!r);
      const { stop_outcomes } = await stopOutcomeState(db);
      return c.json({ edits: [...had, ...others].map(shown), marks: d.marks.map((m) => stop_outcomes.find((o) => o.stop_key === m.stop_key) ?? { stop_key: m.stop_key, outcome: null }) });
    }
    const earlier: Row[] = [];
    for (const id of [...d.undo, ...d.redo]) {
      const row = await byId(db, id);
      if (!row) return err(c, 404, "No such change");
      if (row.applied_at) return err(c, 409, "This change is already in the plan: change the day again instead.");
      earlier.push(row);
    }
    // Every stop it touches is asked about on the day it is on now, an earlier change's stop too: it may have been moved since.
    const keys = [...new Set([...d.edits.map((e) => e.stop_key), ...d.marks.map((m) => m.stop_key.split("#")[0]), ...earlier.map(keyOf)].filter((k) => k !== undefined))];
    const moves = (await db.prepare(`SELECT ${MOVES} AS moves`).bind(JSON.stringify(keys)).first<{ moves: string }>())!.moves;
    const days = await Promise.all(keys.map((k) => dayNow(db, k)));
    const outside = await outsideWindow(c, [...d.edits.flatMap((e) => [e.date, e.to_date]), ...earlier.flatMap((r) => [r.date as string, r.to_date as string | null]), ...days]);
    if (outside) return outside;
    const made: Prepared[] = [];
    for (const e of d.edits) {
      const one = await prepareEdit(c, db, e, true);
      if (one instanceof Response) return one;
      made.push(one);
    }
    const at = now();
    const undone = new Set(d.undo);
    const changed = earlier.filter((r) => Boolean(r.reverted_at) !== undone.has(r.id as string)).map((r): Row => ({ ...r, reverted_at: undone.has(r.id as string) ? at : null, reverted_by_id: undone.has(r.id as string) ? user : null }));
    const marks = d.marks.map((m) => (m.outcome ? { ...m, set_by: c.get("user"), set_by_id: user, set_at: at } : m));
    const statements = [...made.map((m) => insertEdit(db, m.values)), ...changed.map((r) => undoStmt(db, r, at)), ...d.marks.map((m) => outcomeStmt(db, m.stop_key, m.outcome, user, at))];
    const kept = earlier.map((r) => changed.find((x) => x.id === r.id) ?? r);
    // Whole or not at all: the timer may have put one of these into the plan, or someone moved a stop, since they were read above.
    const held = fenced(db, `(${WAITING}) AND ${MOVES} = ?`, [JSON.stringify(earlier.map((r) => r.id)), JSON.stringify(keys), moves], statements);
    try {
      const done = await commit(c, held, { status: 200, body: { edits: [...made.map((m) => m.row), ...kept.map(shown)], marks } });
      if (done.kind === "stored") await markDirty(db);
      return done.response;
    } catch (e) {
      if (isFenceRefusal(e)) return err(c, 409, "This day changed meanwhile, so nothing was saved. Open it again.");
      throw e;
    }
  });

  /** A day's own history: every change to it or to a stop of it, newest first, the undone and folded ones too. Travelers only: it says who, and notes. */
  app.get("/stops/history/:date", async (c) => {
    const date = c.req.param("date");
    if (!DATE.test(date)) return err(c, 400, "not a date");
    if (c.get("role") === "family") return err(c, 403, "Travelers only");
    if (!(await switchOnForTrip(c, "day-in-place"))) return err(c, 404, "Changing a day in place is not on for this trip");
    const rows = await all<Row>(tripData(), `SELECT ${READ_COLS} FROM stop_edits WHERE date=?1 OR to_date=?1 OR substr(stop_key,1,10)=?1 ORDER BY set_at DESC, id DESC LIMIT 200`, date);
    return c.json({ edits: rows.map(shown) });
  });

  /** Undo (`revert`) and Undo of the Undo (`restore`): while the edit's day isn't over. */
  for (const action of ["revert", "restore"] as const) {
    app.post(`/stops/edits/:id/${action}`, operation(), async (c) => {
      const id = c.req.param("id");
      if (!STOP_EDIT_ID.test(id)) return err(c, 400, "not an edit id");
      const db = tripData();
      const row = await byId(db, id);
      if (!row) return err(c, 404, "No such change");
      if (row.applied_at) return err(c, 409, "This change is already in the plan. Suggest another change to the group instead.");
      const outside = await outsideWindow(c, [row.date as string, row.to_date as string | null, await dayNow(db, keyOf(row))]);
      if (outside) return outside;
      const reverted = action === "revert";
      // Already so: nothing changes, and a retry works that out again.
      if (Boolean(row.reverted_at) === reverted) return c.json(out(row));
      const next = { ...row, reverted_at: reverted ? now() : null, reverted_by_id: reverted ? c.get("userId") : null };
      const done = await commit(c, [undoStmt(db, next, now())], { status: 200, body: out(next) });
      if (done.kind === "stored") await markDirty(db);
      return done.response;
    });
  }

  // Triage wrote these edits into the day files (step 3g). Keys that changed carry Went / Skip and later edits over.
  app.post("/triage/stop-edits/applied", async (c) => {
    const [d, bad] = await parse(c, appliedBody);
    if (bad) return bad;
    const db = tripData();
    const at = now();
    const stmts = appliedStopEditStatements(db, d.applied, d.renames ?? {}, at);
    const results = await db.batch(stmts);
    const unmatched = d.applied.filter((_, i) => !results[i]?.meta.changes);
    return c.json({ ok: true, applied: d.applied.length - unmatched.length, unmatched });
  });

  // Triage made places for events' typed addresses: each add refers to its place from now on, so readers get the pin at
  // once, and once the event is in its day file the usual check (same item) keeps it from showing twice.
  app.post("/triage/stop-edits/placed", async (c) => {
    const [d, bad] = await parse(c, placedBody);
    if (bad) return bad;
    const db = tripData();
    const unmatched = await placeStopEdits(db, d.placed);
    if (unmatched.length < d.placed.length) await markDirty(db);
    return c.json({ ok: true, placed: d.placed.length - unmatched.length, unmatched });
  });

  // Triage looked at edits that put a stop on a day after tomorrow (step 3h). Once each; `changeset` links the proposal it opened.
  app.post("/triage/stop-edits/reviewed", async (c) => {
    const [d, bad] = await parse(c, reviewedBody);
    if (bad) return bad;
    const db = tripData();
    const at = now();
    const results = await db.batch(d.reviewed.map((r) => db.prepare("UPDATE stop_edits SET reviewed_at=?, review_changeset=? WHERE id=? AND reviewed_at IS NULL").bind(at, r.changeset ?? null, r.id)));
    const unmatched = d.reviewed.filter((_, i) => !results[i]?.meta.changes).map((r) => r.id);
    if (unmatched.length < d.reviewed.length) await markDirty(db);
    return c.json({ ok: true, reviewed: d.reviewed.length - unmatched.length, unmatched });
  });
}
