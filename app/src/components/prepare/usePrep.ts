/** Shared state for the Prepare screens: tasks and tips from the plan, ticks from the app, and who I am. */
import { useCallback, useMemo } from "react";
import type { PrepTask } from "@/shared/schema";
import { useContent, usePages } from "@/lib/content";
import { tripSettings } from "@/shared/trip-settings";
import { usePeople } from "@/lib/people";
import { isBookedTask } from "@/shared/booked";
import { useItemIndex } from "@/lib/items";
import { active, applyOverrides, bookedIds, byDue, doneBy, isFor, isOpen, isOverdue, isSkipped, isTaskDoneFor, mine, overridesFor, withCustom } from "@/lib/prep";
import { usePhase } from "@/lib/phase";
import { daysBetween } from "@/lib/dates";
import { useToday } from "@/lib/trip";
import { planItems } from "./planItems";

/** Everyone flies out on the first trip day (Sun 8 Nov). */
export const DEPARTURE = tripSettings().dates.start;

type People = ReturnType<typeof usePeople>;

/**
 * "Done" for a tick box in a markdown page (the packing list), shared with DocContent:
 * the person's own tick wins; otherwise the markdown's "- [x]".
 */
export function isTaskDone(people: Pick<People, "isTicked">, id: string, checked: boolean | undefined, user?: string): boolean {
  return people.isTicked(id, user) ?? !!checked;
}

/** A task item nested inside another task item is reference detail (an app list, a store list), not a task. */
export const isNestedTask = (li: Element) => !!li.parentElement?.closest("li[data-task-id]");

/** The item's own text, without nested lists. */
export function ownText(li: Element): string {
  const clone = li.cloneNode(true) as Element;
  clone.querySelectorAll("ul, ol").forEach((l) => l.remove());
  return clone.textContent?.replace(/\s+/g, " ").trim() ?? "";
}

export function usePrep() {
  const { data, status, reload } = useContent();
  const { pages } = usePages();
  const people = usePeople();
  const today = useToday();
  const travelers = people.travelers;
  const me = people.me?.name;
  const overrides = people.prepOverrides;
  const custom = people.prepCustom;
  /** Every task this person can see, before "Not needed" / "No deadline" (progress per person uses it). */
  const allTasks = useMemo(() => withCustom(active(data?.prepTasks ?? []), custom, me), [data, custom, me]);
  /** As I see them: my "Not needed" ones moved to `skipped`, "No deadline" ones without a due date. */
  const { tasks, skipped } = useMemo(() => applyOverrides(allTasks, overrides, me), [allTasks, overrides, me]);
  const tips = useMemo(() => active(data?.prepTips ?? []), [data]);
  const guides = useMemo(() => (pages ?? []).filter((p) => p.group === "prepare" && p.topic), [pages]);
  /** Plan items with a booking in the app: a task whose `items` are all in here is done with no tick. */
  const booked = useMemo(() => bookedIds(data), [data]);
  const index = useItemIndex();
  /** Every plan item the task names is booked, so it is done for everyone and can't be unticked. */
  const isBooked = useCallback((task: PrepTask) => isBookedTask(task, booked), [booked]);
  /** Done for `who` (default: me). */
  const isDone = useCallback((task: PrepTask, who = me) => isBookedTask(task, booked) || (who ? isTaskDoneFor(task, people, who, travelers) : false), [people, me, travelers, booked]);
  /** Who has done it, for the avatars (everyone it is for, once it's booked). */
  const finishedBy = useCallback((task: PrepTask) => doneBy(task, people, travelers, booked), [people, travelers, booked]);
  /** What the task books, as the plan has it now. */
  const itemsOf = useCallback((task: PrepTask) => planItems(task, index, booked), [index, booked]);
  const myTasks = useMemo(() => (me ? mine(tasks, me) : []), [tasks, me]);
  /** Whether `who` still needs to do it: it's theirs and nobody marked it "Not needed" for them. */
  const needs = useCallback((task: PrepTask, who: string) => isFor(task, who) && !isSkipped(task, overrides, who), [overrides]);
  /** Marked "Not needed" for me (it never shows as late). */
  const skippedForMe = useCallback((task: PrepTask) => isSkipped(task, overrides, me), [overrides, me]);
  /** The group's override and mine, for the task sheet's state line. */
  const overrideOf = useCallback((task: PrepTask) => overridesFor(task, overrides, me), [overrides, me]);
  /** Who added a task in the app (undefined for the plan's own tasks). */
  const addedBy = useCallback((task: PrepTask) => custom.find((c) => c.id === task.id)?.created_by, [custom]);
  /** A task of the plan itself (not one added in the app, not a guide's tick box): who it is for is the plan row's `who`, changed in the plan's edit form. */
  const planIds = useMemo(() => new Set((data?.prepTasks ?? []).map((x) => x.id)), [data]);
  const isPlanTask = useCallback((task: PrepTask) => planIds.has(task.id), [planIds]);
  /** Done for everyone it is for (nobody left who still needs it). What a task that is not mine shows. */
  const doneForAll = useCallback((task: PrepTask) => isBookedTask(task, booked) || travelers.filter((u) => needs(task, u)).every((u) => isDone(task, u)), [booked, travelers, needs, isDone]);
  return { status, reload, loaded: !!data, tasks, allTasks, skipped, tips, guides, myTasks, me, travelers, isDone, isBooked, finishedBy, itemsOf, needs, skippedForMe, overrideOf, addedBy, isPlanTask, doneForAll, people, today };
}
export type Prep = ReturnType<typeof usePrep>;

export interface OverdueTask {
  task: PrepTask;
  /** The due date that counts for me (a task marked "No deadline" or "Not needed" never shows up here) */
  due: string;
  daysLate: number;
}

/**
 * My prep tasks that are past due and not done, most overdue first, for Home and reminders (wave 3).
 * Empty once the trip is over (Prepare is kept for next time, nothing is late any more).
 *
 *   const late = useMyOverdueTasks();   // [{ task, due: "2026-11-01", daysLate: 3 }]
 */
export function useMyOverdueTasks(): OverdueTask[] {
  const { myTasks, isDone, today } = usePrep();
  const mode = usePhase().mode;
  return useMemo(
    () =>
      mode === "after"
        ? []
        : myTasks
            .filter((x) => isOpen(x, today) && isOverdue(x, today) && !isDone(x))
            .sort(byDue)
            .map((task) => ({ task, due: task.due!, daysLate: daysBetween(task.due!, today) })),
    [myTasks, isDone, today, mode],
  );
}
