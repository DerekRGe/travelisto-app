/**
 * The Prepare section's model (docs/prepare-redesign.md): tasks from data/prep-tasks.csv, ticked per
 * person (or once for a `group` task), tips from data/prep-tips.csv, and the topics that tie them to
 * the guides. Pure functions, so the hub, the task list, topic pages and Home agree on "done" and "due".
 *
 *   const done = (task: PrepTask, who: string) => isTaskDoneFor(task, people, who, travelers);
 *   nextUp(mine(tasks, me), (x) => done(x, me), today)   // my next 3
 *
 * Overrides from the app ("Not needed", "No deadline") and tasks added there are applied first, in usePrep:
 *   applyOverrides(withCustom(tasks, custom, me), overrides, me).tasks
 * so isOverdue, weekGroups, topicStatus and nextUp only ever see the effective due date.
 */
import type { PrepCustom, PrepOverride } from "@/shared/api";
import type { PrepTask, PrepTip, PrepTopic, PrepWho } from "@/shared/schema";
import { isBookedTask } from "@/shared/booked";
import { tripSettings } from "@/shared/trip-settings";
import { addDays, daysBetween } from "./dates";
import { formatPeople, peopleIn } from "@/shared/plan/people";
import { isForPerson } from "./plan-people";
import { idOfName } from "./roster";

/** Topic tiles, in the fixed order they always show in. `slug` is the guide page. */
export const TOPICS: { id: PrepTopic; slug?: string }[] = [
  { id: "entry", slug: "prepare/entry" },
  { id: "apps", slug: "prepare/apps" },
  { id: "money", slug: "prepare/money" },
  { id: "phone", slug: "prepare/connectivity" },
  { id: "health", slug: "prepare/health-insurance" },
  { id: "packing", slug: "prepare/packing" },
  { id: "around", slug: "prepare/local-transport" },
  { id: "bookings" },
];
export const topicSlug = (topic: PrepTopic) => TOPICS.find((x) => x.id === topic)?.slug;

/** The packing list's tick boxes count as "to do" from the week before we fly. */
export const PACKING_OPENS = addDays(tripSettings().dates.start, -8);
/** A tip is "new" for this many days after it's added. */
export const NEW_TIP_DAYS = 7;

interface Ticks {
  isTicked: (id: string, user?: string) => boolean | undefined;
}

/**
 * Whether `user` has this task (everyone, the group, or named people). A task names people by ACCOUNT ID (src/shared/plan/people.ts), and the app's tick
 * and override records still key a person by the name they show under, so `user` is that name and is turned into the roster's id here: the comparison is by id.
 * Someone the roster does not know (a name nobody has) is on no task that names people.
 */
export function isFor(task: Pick<PrepTask, "who">, user: string | { id?: string | null; name?: string | null }): boolean {
  const id = typeof user === "string" ? idOfName(user) : (user.id ?? idOfName(user.name));
  return isForPerson(task.who, id);
}

/** The account ids a task names, or null when it is everyone's (`all`, or `group`: one tick for us all). */
export const audienceOf = (task: Pick<PrepTask, "who">): string[] | null => {
  const ids = peopleIn(task.who, "who");
  return ids.length ? ids : null;
};

/** One person's own tick on a task: a tick on its id wins, else a tick on any older id merged into it. */
function ownTick(task: Pick<PrepTask, "id" | "aliases">, ticks: Ticks, user: string): boolean {
  const own = ticks.isTicked(task.id, user);
  if (own !== undefined) return own;
  return task.aliases.some((a) => ticks.isTicked(a, user) === true);
}

type Tickable = Pick<PrepTask, "id" | "aliases" | "who"> & { items?: readonly string[] };
const NOTHING_BOOKED: ReadonlySet<string> = new Set();

/**
 * The one definition of done: every plan item the task names is booked (`booked`: the ids with a booking,
 * then nobody needs to tick), or my tick (or an older merged tick); for a group task, anyone's tick.
 */
export function isTaskDoneFor(task: Tickable, ticks: Ticks, user: string, travelers: readonly string[], booked: ReadonlySet<string> = NOTHING_BOOKED): boolean {
  if (isBookedTask(task, booked)) return true;
  if (task.who === "group") return travelers.some((u) => ownTick(task, ticks, u));
  return ownTick(task, ticks, user);
}

/** Who has done it (for the avatars). For a group task that's whoever ticked it; once it's booked, everyone it is for. */
export function doneBy(task: Tickable, ticks: Ticks, travelers: readonly string[], booked: ReadonlySet<string> = NOTHING_BOOKED): string[] {
  const all = isBookedTask(task, booked);
  return travelers.filter((u) => isFor(task, u) && (all || ownTick(task, ticks, u)));
}

/** The ids the app shows as booked: the plan from `useContent()` already carries each booking as a status. */
export function bookedIds(plan: Partial<Record<"hotels" | "restaurants" | "experiences" | "transport", readonly { id: string; status: string }[]>> | null | undefined): Set<string> {
  const out = new Set<string>();
  for (const group of ["hotels", "restaurants", "experiences", "transport"] as const) for (const row of plan?.[group] ?? []) if (row.status === "booked" || row.status === "confirmed") out.add(row.id);
  return out;
}

// ---- "Not needed", "No deadline" and tasks added in the app (D1, migration 0026) ----

type Override = Pick<PrepOverride, "task_id" | "scope" | "user" | "state">;

/** The overrides that count for `user`: the group's, then their own. A tick on any of the task's ids counts, so do overrides. */
export function overridesFor<O extends Override>(task: Pick<PrepTask, "id" | "aliases">, overrides: readonly O[], user?: string): { group?: O; own?: O } {
  const ids = new Set([task.id, ...task.aliases]);
  const hits = overrides.filter((o) => ids.has(o.task_id));
  // The task's own id wins over an older merged id.
  const pick = (list: O[]) => list.find((o) => o.task_id === task.id) ?? list[0];
  return {
    group: pick(hits.filter((o) => o.scope === "group")),
    own: user ? pick(hits.filter((o) => o.scope === "me" && o.user === user)) : undefined,
  };
}

/** "Not needed" for this person: marked so for everyone, or by them for themselves. */
export function isSkipped(task: Pick<PrepTask, "id" | "aliases">, overrides: readonly Override[], user?: string): boolean {
  const { group, own } = overridesFor(task, overrides, user);
  return group?.state === "skip" || own?.state === "skip";
}

/** The due date that counts for this person: none once it's marked "No deadline" (for everyone or for them). */
export function effectiveDue(task: Pick<PrepTask, "id" | "aliases" | "due">, overrides: readonly Override[], user?: string): string | undefined {
  const { group, own } = overridesFor(task, overrides, user);
  return group?.state === "undated" || own?.state === "undated" ? undefined : task.due;
}

/**
 * Tasks as this person sees them: "Not needed" ones moved to `skipped`, "No deadline" ones without a due
 * date (so they sit in Anytime and never show late). Every count, queue and tile uses `tasks`.
 */
export function applyOverrides(tasks: PrepTask[], overrides: readonly Override[], user?: string): { tasks: PrepTask[]; skipped: PrepTask[] } {
  const out: PrepTask[] = [];
  const skipped: PrepTask[] = [];
  for (const task of tasks) {
    if (isSkipped(task, overrides, user)) skipped.push(task);
    else {
      const due = effectiveDue(task, overrides, user);
      out.push(due === task.due ? task : { ...task, due });
    }
  }
  return { tasks: out, skipped };
}

/**
 * A tick box in a guide's markdown ("- [ ] …") as a prep task. If a CSV task lists the box's id as an alias
 * (or has that id), the box IS that task: same row state, same tick. Otherwise it is its own task under that
 * id, for everyone, so a packing item keeps the tick it already has in `checklist`. Nothing is renamed.
 */
export function mdTask(id: string, label: string, topic: PrepTopic, tasks: readonly PrepTask[]): PrepTask {
  return tasks.find((x) => x.id === id || x.aliases.includes(id)) ?? { id, topic, status: "active", title: label, who: "all", steps: [], aliases: [], items: [] };
}

/**
 * A task added in the app, as a prep task: "group" is one tick for us all, "me" is the creator's own, and a group task that names
 * travelers (`audience_ids`) is theirs alone, each ticking their own, exactly as a plan task whose `who` lists ids.
 */
export function customTask(c: Pick<PrepCustom, "id" | "topic" | "title" | "due" | "who" | "created_by" | "audience_ids"> & { created_by_id?: string }): PrepTask {
  const named = c.who === "group" ? formatPeople(c.audience_ids ?? []) : "";
  return {
    id: c.id,
    topic: c.topic as PrepTopic,
    status: "active",
    title: c.title,
    due: c.due ?? undefined,
    // The creator's account id (like every task's `who`); a copy from before ids is found by name on the roster, and matches nobody if it is not there.
    who: (named || (c.who === "group" ? "group" : (c.created_by_id ?? idOfName(c.created_by) ?? ""))) as PrepWho,
    steps: [],
    aliases: [],
    items: [],
  };
}

/**
 * The plan's tasks plus those added in the app that this person can see ("me" tasks are the creator's
 * only). Once triage has copied one into data/prep-tasks.csv (its id in `aliases`), only the copy shows.
 */
export function withCustom(tasks: PrepTask[], custom: readonly PrepCustom[], user?: string): PrepTask[] {
  const copied = new Set(tasks.flatMap((x) => [x.id, ...x.aliases]));
  const added = custom.filter((c) => c.status === "active" && !copied.has(c.id) && (c.who === "group" || c.created_by === user)).map(customTask);
  return added.length ? [...tasks, ...added] : tasks;
}

export const active = <T extends { status: string }>(rows: T[]) => rows.filter((r) => r.status === "active");
export const mine = (tasks: PrepTask[], user: string) => active(tasks).filter((x) => isFor(x, user));
export const isOpen = (task: Pick<PrepTask, "opens">, today: string) => !task.opens || task.opens <= today;
export const isOverdue = (task: Pick<PrepTask, "due">, today: string) => !!task.due && task.due < today;

/** Soonest due first (undated last), then the quickest. */
export function byDue(a: PrepTask, b: PrepTask): number {
  return (a.due ?? "9999").localeCompare(b.due ?? "9999") || (a.minutes ?? 99) - (b.minutes ?? 99) || a.title.localeCompare(b.title);
}

/** What to do next: open and not done, soonest due first (so overdue comes first). */
export function nextUp(tasks: PrepTask[], done: (t: PrepTask) => boolean, today: string): PrepTask[] {
  return tasks.filter((x) => isOpen(x, today) && !done(x)).sort(byDue);
}

/** When a task falls on the All tasks list. */
export type WeekKey = "overdue" | "thisWeek" | "week" | "dayBefore" | "arrival" | "anytime";
export interface WeekGroup {
  key: string;
  kind: WeekKey;
  /** Monday of the week ("week"), or the date ("dayBefore"/"arrival"). */
  date?: string;
  tasks: PrepTask[];
}

/** Monday on or before `iso`. */
export function mondayOf(iso: string): string {
  const day = new Date(`${iso}T00:00:00Z`).getUTCDay();
  return addDays(iso, -((day + 6) % 7));
}

/** Groups for the All tasks list, in order: overdue, this week, each later week, the day before, arrival, anytime. */
export function weekGroups(tasks: PrepTask[], today: string): WeekGroup[] {
  const groups = new Map<string, WeekGroup>();
  const put = (key: string, kind: WeekKey, task: PrepTask, date?: string) => {
    if (!groups.has(key)) groups.set(key, { key, kind, date, tasks: [] });
    groups.get(key)!.tasks.push(task);
  };
  for (const task of [...tasks].sort(byDue)) {
    const due = task.due;
    if (!due) put("anytime", "anytime", task);
    else if (due < today) put("overdue", "overdue", task);
    else if (due >= tripSettings().dates.start) put("arrival", "arrival", task, tripSettings().dates.start);
    else if (due === addDays(tripSettings().dates.start, -1)) put("dayBefore", "dayBefore", task, addDays(tripSettings().dates.start, -1));
    else if (daysBetween(today, due) <= 6) put("thisWeek", "thisWeek", task, addDays(today, 6));
    else {
      const monday = mondayOf(due);
      put(`week:${monday}`, "week", task, monday);
    }
  }
  const rank: Record<WeekKey, number> = { overdue: 0, thisWeek: 1, week: 2, dayBefore: 3, arrival: 4, anytime: 5 };
  return [...groups.values()].sort((a, b) => rank[a.kind] - rank[b.kind] || (a.date ?? "").localeCompare(b.date ?? ""));
}

export type TileTone = "late" | "now" | "wait" | "ok" | "none";
export interface TopicStatus {
  tone: TileTone;
  /** overdue / to do count, or the date the next task opens */
  count?: number;
  date?: string;
}

/** A topic tile's one status line, for my tasks in that topic. */
export function topicStatus(tasks: PrepTask[], done: (t: PrepTask) => boolean, today: string): TopicStatus {
  const left = tasks.filter((x) => !done(x));
  const overdue = left.filter((x) => isOverdue(x, today)).length;
  if (overdue) return { tone: "late", count: overdue };
  const now = left.filter((x) => isOpen(x, today)).length;
  if (now) return { tone: "now", count: now };
  const next = left.map((x) => x.opens).filter((d): d is string => !!d).sort()[0];
  if (next) return { tone: "wait", date: next };
  return tasks.length ? { tone: "ok" } : { tone: "none" };
}

export const isNewTip = (tip: Pick<PrepTip, "added_on">, today: string) => daysBetween(tip.added_on, today) < NEW_TIP_DAYS && tip.added_on <= today;

const KIND_RANK: Record<string, number> = { do: 0, avoid: 1, know: 2, fix: 3, phrase: 4 };
/** Newest first, then Do, Avoid, Good to know. */
export const byTip = (a: PrepTip, b: PrepTip) => b.added_on.localeCompare(a.added_on) || KIND_RANK[a.kind] - KIND_RANK[b.kind] || a.title.localeCompare(b.title);
