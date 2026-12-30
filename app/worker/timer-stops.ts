/**
 * The timer's third fixed-rule job (roadmap O.10c, docs/development/architecture.md section 9, row 13): fold the group's stop edits into a day once the
 * day is over, as `.claude/skills/trip-triage/references/days.md` ("Stop edits") says. Add, drop, move, retime, note, optional, rename and block are
 * fixed operations, and a past day needs no new travel text. The fold is the app's own: `planDay` (src/shared/stop-edits.ts) lays the edits
 * over the day exactly as every reader shows it, and what it shows is what is written into the day file, so nothing changes on screen
 * when the day file takes over from the overlay.
 *
 * What stays with the routine, because it takes judgment: a day with a reordered-days order waiting (`apply-stop-order` first, and each
 * stop's way there is researched), a day the plan has no file for, a fold that would leave the draft failing its checks (a stop whose
 * drive still names its leg but whose directions went with the move: the way there is for the agent to write), and an added item that was
 * turned down (rejected); and so, whole, any group of days one of which has an edit already left for the routine. Far-ahead reviews (row 14) and the events' addresses (row 15) are not this job.
 */
import { dayWords, type EditableStop, driveKept, planDay, type PlannedStop, type StopEdit } from "../src/shared/stop-edits";
import { pinStops, stopKeys } from "../src/shared/stops";
import type { PlanSource } from "../src/shared/plan/source";
import { dayData, findItem, type PlanEdit, withEdits } from "./timer-plan";

/** At most this many edits are read in one tick. */
export const STOP_EDITS_READ = 200;
/** An edit's earliest day: the edits are read in this order, so every edit not read touches only days on or after the last one read's. */
const FIRST_DAY = "min(date, COALESCE(to_date, date))";
/**
 * The edits whose day is over, not in a day file yet and not left for the routine (`leftKey`: the meta key that lists those), earliest
 * day first: the timer's one read of them (worker/timer.ts `readWork`), bound to today twice. The ones left are filtered out before the
 * limit, so they never take the places of ones the timer can do.
 */
export const stopEditsSql = (columns: string, leftKey: string) =>
  `SELECT ${columns} FROM stop_edits WHERE reverted_at IS NULL AND applied_at IS NULL AND date < ? AND (to_date IS NULL OR to_date < ?)
   AND id NOT IN (SELECT value FROM json_each(COALESCE((SELECT CASE WHEN json_valid(value) THEN value END FROM meta WHERE key='${leftKey}'), '[]')))
   ORDER BY ${FIRST_DAY} ASC, date ASC, set_at ASC, id ASC LIMIT ${STOP_EDITS_READ}`;
/**
 * The days that wait for the agent (`leftKey`: the meta key that lists the edits the timer left): a reordered-days order not written
 * yet, or an edit left for the agent and still waiting. A group of edits that touches one of them is the agent's whole: folding a newer
 * edit without the one left would write the day without it.
 */
export const routineDaysSql = (leftKey: string) =>
  `SELECT date FROM stop_orders WHERE applied_at IS NULL
   UNION SELECT d.value FROM stop_edits s, json_each(json_array(s.date, s.to_date)) d
   WHERE d.value IS NOT NULL AND s.reverted_at IS NULL AND s.applied_at IS NULL
   AND s.id IN (SELECT value FROM json_each(COALESCE((SELECT CASE WHEN json_valid(value) THEN value END FROM meta WHERE key='${leftKey}'), '[]')))`;

/** The days an edit touches. */
const touched = (e: Pick<StopEdit, "date" | "to_date">): string[] => (e.to_date ? [e.date, e.to_date] : [e.date]);

/** Groups of edits that must be folded together: edits are joined when a move connects their days. Oldest day first. */
export function components(edits: readonly StopEdit[]): { dates: string[]; edits: StopEdit[] }[] {
  const parent = new Map<string, string>();
  const find = (d: string): string => {
    const p = parent.get(d) ?? d;
    if (p === d) return d;
    const root = find(p);
    parent.set(d, root);
    return root;
  };
  for (const e of edits) {
    const [a, b] = touched(e);
    parent.set(find(a), find(b ?? a));
  }
  const groups = new Map<string, { dates: Set<string>; edits: StopEdit[] }>();
  for (const e of edits) {
    const root = find(e.date);
    const g = groups.get(root) ?? { dates: new Set<string>(), edits: [] };
    for (const d of touched(e)) g.dates.add(d);
    g.edits.push(e);
    groups.set(root, g);
  }
  return [...groups.values()].map((g) => ({ dates: [...g.dates].sort(), edits: g.edits })).sort((x, y) => (x.dates[0] < y.dates[0] ? -1 : 1));
}

/** How long a finished day is left alone after its last change before it is written into the plan: Undo works until then. */
export const SETTLE_MS = 24 * 3_600_000;

/** The time (bound to `ACTIVE_DAYS_SQL` and `DAYS_SETTLED`) after which a change means someone may still be working on its day. */
export const settleCutoff = (now: number): string => new Date(now - SETTLE_MS).toISOString();
/** When someone last touched an edit: made it, undid it, or put it back (SQL on `stop_edits s`). */
const LAST_TOUCHED = "max(s.set_at, COALESCE(s.reverted_at, s.set_at), COALESCE(s.restored_at, s.set_at))";
/** The days of every edit touched after the cutoff (one bind), undone ones too: an Undo is someone correcting the day. */
export const ACTIVE_DAYS_SQL = `SELECT DISTINCT d.value AS date FROM stop_edits s, json_each(json_array(s.date, s.to_date)) d WHERE d.value IS NOT NULL AND ${LAST_TOUCHED} > ?`;
/** The fence condition (SQL, two binds: the cutoff, then the days as JSON) that nobody has touched any of these days since the cutoff. */
export const DAYS_SETTLED = `NOT EXISTS (SELECT 1 FROM stop_edits s WHERE ${LAST_TOUCHED} > ? AND EXISTS (SELECT 1 FROM json_each(?) d WHERE d.value IN (s.date, s.to_date)))`;

/** The edits of the groups none of whose days is in `active` (`ACTIVE_DAYS_SQL`): someone may still be correcting the others, and an edit in the plan cannot be undone. */
export function settledEdits(edits: readonly StopEdit[], active: ReadonlySet<string>): StopEdit[] {
  const fresh = new Set(components(edits).flatMap((g) => (g.dates.some((d) => active.has(d)) ? g.edits.map((e) => e.id) : [])));
  return edits.filter((e) => !fresh.has(e.id));
}

/** A day's stops as the day file has them. */
const stopsIn = (source: PlanSource, date: string): EditableStop[] | undefined => {
  const day = dayData(source, date);
  return day ? ((day.stops as EditableStop[] | undefined) ?? []) : undefined;
};

/** One planned stop as it is written into the day file: the group's note into its notes, and the way there dropped when it no longer follows the stop it was researched from. */
function written(p: PlannedStop<EditableStop>): EditableStop {
  let stop: EditableStop = { ...p.stop };
  if (p.noted?.note) stop = { ...stop, notes: [stop.notes, p.noted.note].filter(Boolean).join(" · ") };
  if (stop.travel && !p.travelKept) {
    const { travel: _t, travel_ref, ...rest } = stop;
    stop = { ...rest, ...(travel_ref && driveKept(p) ? { travel_ref } : {}) };
  }
  return stop;
}

export interface Fold {
  edits: PlanEdit[];
  /** Old stop key to new, for the stops whose key the fold changed (their Went / Skip and later edits go with them). */
  renames: Record<string, string>;
  /** The (old) keys of every stop the group's days still have: a Went / Skip on these days under any other key belongs to no stop any more. */
  kept: string[];
}

/**
 * The plan changes that fold `group`'s edits into its days, or null when it is not for the timer (a day has no file, or an item added
 * to a day was turned down). `today`: the trip's date, the day a newly chosen item is decided.
 */
export function foldGroup(source: PlanSource, group: { dates: string[]; edits: StopEdit[] }, today: string): Fold | null {
  if (!group.dates.every((d) => dayData(source, d))) return null;
  const out: Fold = { edits: [], renames: {}, kept: [] };
  // An added item the plan still only suggests becomes chosen (`plan choose`); a turned-down one is the agent's to read.
  for (const e of group.edits) {
    if (e.action !== "add" || !e.item_id) continue;
    const item = findItem(source, e.item_id);
    if (!item) continue;
    if (item.row.status === "suggested" || item.row.status === "shortlisted") {
      if (!out.edits.some((p) => p.type === "item" && p.id === e.item_id)) out.edits.push({ type: "item", id: e.item_id, set: { status: "chosen", decided_on: today, reason: "" } });
    } else if (item.row.status === "rejected") return null;
  }
  // A stop that left its day takes its item's date with it (a row's `date` must match a day that has it).
  for (const e of group.edits) {
    if (e.action !== "move" || !e.stop_key || !e.to_date) continue;
    const home = e.stop_key.slice(0, 10);
    const stops = stopsIn(source, home);
    const at = stops ? stopKeys(home, stops).indexOf(e.stop_key) : -1;
    const ref = at >= 0 ? stops![at].ref : undefined;
    const item = ref ? findItem(source, ref) : null;
    if (item && item.row.date === home) out.edits.push({ type: "item", id: item.row.id, set: { date: e.to_date } });
  }
  for (const date of group.dates) {
    const before = stopsIn(source, date)!;
    const planned = planDay(date, (d) => stopsIn(source, d), { edits: group.edits }, { ghosts: false });
    // Each stop keeps its key: a dropped stop's place by position is not taken by the next one, and an added stop is known as before.
    const mine = (key: string) => (key.startsWith(`${date}~`) ? key.slice(date.length + 1) : undefined);
    const own = new Set(planned.stops.flatMap((p) => mine(p.key) ?? []));
    const stops = pinStops(
      date,
      before,
      planned.stops.map((p) => {
        const { id: _id, ...stop } = written(p);
        // One moved in from another day keeps its name unless this day has it already: then it gets a new one.
        const id = mine(p.key) ?? [p.key.slice(date.length + 1), `m-${p.key.replace(/[^a-z0-9]/g, "")}`.slice(0, 60)].find((x) => !own.has(x) && !/^n\d+$/.test(x));
        if (id) own.add(id);
        return { ...stop, ...(id ? { id } : {}) } as EditableStop;
      }),
    );
    const keys = stopKeys(date, stops);
    planned.stops.forEach((p, i) => {
      out.kept.push(p.key);
      if (p.key !== keys[i]) out.renames[p.key] = keys[i];
    });
    if (planned.changed) out.edits.push({ type: "day", date, stops: { from: JSON.stringify(before), to: stops } });
    // The day's own words, as people last changed them on the day.
    const words = dayWords(date, group.edits);
    if (words.title || words.summary) out.edits.push({ type: "day", date, set: { ...(words.title?.title ? { title: words.title.title } : {}), ...(words.summary ? { summary: words.summary.summary || undefined } : {}) } });
  }
  return out;
}

/**
 * Where the read of the edits stopped (`STOP_EDITS_READ`): null when it read them all, else the earliest day of the last edit it read. An
 * edit not read touches only days on or after it, so a group of edits read with every day before it is whole.
 */
export function readHorizon(edits: readonly Pick<StopEdit, "date" | "to_date">[]): string | null {
  if (edits.length < STOP_EDITS_READ) return null;
  const last = edits[edits.length - 1];
  return last.to_date && last.to_date < last.date ? last.to_date : last.date;
}

export interface StopPlan {
  /** Every edit the plan now holds. */
  applied: StopEdit[];
  edits: PlanEdit[];
  renames: Record<string, string>;
  /** The days folded, and the (old) keys of every stop they still have (`Fold.kept`). */
  dates: string[];
  kept: string[];
  /** The ids of edits looked at and not folded (a missing day, a fold the draft would fail): left for the routine. */
  examined: Set<string>;
}

/**
 * Which groups of waiting edits the timer folds in, and the plan changes for them: whole groups (a move joins its two days) in day order, a
 * bounded number of days. `passes`: whether a plan passes every check. `horizon` (`readHorizon`): a group with a day on or after it may
 * have edits the read did not reach, so it waits for a later tick; when no group is whole at all (that many edits on one day), the first
 * is left for the routine, so the read moves on.
 */
export async function planStops(
  source: PlanSource,
  edits: readonly StopEdit[],
  routineDays: ReadonlySet<string>,
  today: string,
  maxDays: number,
  passes: (s: PlanSource) => Promise<boolean>,
  horizon: string | null = null,
): Promise<StopPlan & { source: PlanSource }> {
  const out: StopPlan & { source: PlanSource } = { applied: [], edits: [], renames: {}, dates: [], kept: [], examined: new Set(), source };
  const groups = components(edits);
  const whole = (g: (typeof groups)[number]) => horizon === null || g.dates.every((d) => d < horizon);
  if (groups.length && !groups.some(whole)) for (const e of groups[0].edits) out.examined.add(e.id);
  let days = 0;
  for (const group of groups) {
    if (!whole(group)) continue; // a later tick reads the rest of it
    if (group.dates.some((d) => routineDays.has(d))) {
      for (const e of group.edits) out.examined.add(e.id);
      continue;
    }
    if (days && days + group.dates.length > maxDays) break; // a later tick
    const fold = foldGroup(out.source, group, today);
    const next = fold && withEdits(out.source, fold.edits);
    if (!fold || !next || !(await passes(next))) {
      for (const e of group.edits) out.examined.add(e.id);
      continue;
    }
    days += group.dates.length;
    out.source = next;
    out.applied.push(...group.edits);
    out.edits.push(...fold.edits);
    out.dates.push(...group.dates);
    out.kept.push(...fold.kept);
    Object.assign(out.renames, fold.renames);
  }
  return out;
}

/** The fence condition (SQL, one bind: the edits' ids as JSON) that every edit is still waiting: not undone, not in a day file. */
export const STOP_EDITS_HELD = "NOT EXISTS (SELECT 1 FROM json_each(?) j WHERE NOT EXISTS (SELECT 1 FROM stop_edits s WHERE s.id = j.value AND s.reverted_at IS NULL AND s.applied_at IS NULL))";

/**
 * The statement that lets go of the Went / Skip marks the fold leaves with no stop: on the folded days, under a key no stop they still
 * have was known by (a dropped stop's, or one left over from an earlier fold). Run before the renames, in the same batch: a stop moving
 * into a dropped stop's place by position then takes no mark of the dropped stop's, and its own rename cannot collide with that mark.
 */
export function retiredOutcomesStatement(db: D1Database, dates: readonly string[], kept: readonly string[]): D1PreparedStatement {
  return db
    .prepare(
      `DELETE FROM stop_outcomes WHERE substr(stop_key, 1, 10) IN (SELECT value FROM json_each(?))
       AND (CASE WHEN instr(stop_key, '#') > 0 THEN substr(stop_key, 1, instr(stop_key, '#') - 1) ELSE stop_key END) NOT IN (SELECT value FROM json_each(?))`,
    )
    .bind(JSON.stringify(dates), JSON.stringify(kept));
}
