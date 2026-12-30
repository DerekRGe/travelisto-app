/**
 * The day as everyone sees it: the day file with the group's saved order, today's and tomorrow's edits and
 * Went / Skip laid over it (src/shared/stop-edits.ts planDay). Family get the same result already applied in the
 * plan file the worker serves them, and have no overlay of their own, so these hooks change nothing for them.
 *
 *   const overlay = useDayOverlay();
 *   const plan = useDayPlan(date, { ghosts: true });   // the Day page: dropped stops stay, struck through
 *   const bundle = useEditedBundle();                   // Home's next stop, the itinerary map
 */
import { useMemo } from "react";
import { type DayOverlay, editableNow, type EditableStop, planDay, type PlannedStop, withDayEdits } from "@/shared/stop-edits";
import type { Day } from "@/shared/schema";
import { useToday } from "./clock";
import { useContent } from "./content";
import { useGroupRules } from "./group-rules";
import { usePastDays } from "./past-days";
import { usePeople } from "./people";
import { useTripDays } from "./trip";

const NONE: readonly never[] = [];

/** The group's overlay on the plan (empty for family and before /api/state has loaded). */
export function useDayOverlay(): DayOverlay {
  const { data } = useContent();
  const people = usePeople();
  const edits = people.stopEdits ?? NONE;
  return useMemo(
    () => ({ orders: people.stopOrders, edits, outcomes: people.stopOutcomes, generatedAt: data?.generatedAt }),
    [people.stopOrders, edits, people.stopOutcomes, data?.generatedAt],
  );
}

type Stop = Day["stops"][number];

/** One day's stops as planned now. `ghosts`: keep dropped and moved-out stops, flagged. */
export function useDayPlan(date: string, opts: { ghosts?: boolean } = {}): { stops: PlannedStop<Stop>[]; changed: boolean } {
  const { data } = useContent();
  const overlay = useDayOverlay();
  const ghosts = !!opts.ghosts;
  return useMemo(() => {
    const byDate = new Map((data?.days ?? []).map((d) => [d.date, d.stops]));
    const r = planDay<Stop>(date, (d) => byDate.get(d), overlay, { ghosts });
    return { stops: r.stops, changed: r.changed };
  }, [data, date, overlay, ghosts]);
}

/** The whole plan with every day's order and edits applied (stops only; Went / Skip is left to the page). */
export function useEditedBundle<B extends { generatedAt?: string; days: { date: string; stops: EditableStop[] }[] }>(bundle: B | undefined): B | undefined {
  const overlay = useDayOverlay();
  return useMemo(() => (bundle ? withDayEdits(bundle, { orders: overlay.orders, edits: overlay.edits }) : bundle), [bundle, overlay]);
}

/** A day's stops in file order, by date (for planDay / editedStops). */
export function useStopsOf(): (date: string) => Stop[] | undefined {
  const { data } = useContent();
  return useMemo(() => {
    const byDate = new Map((data?.days ?? []).map((d) => [d.date, d.stops]));
    return (d: string) => byDate.get(d);
  }, [data]);
}

/**
 * Whether this traveler can change `date`'s stops straight away: a past day they may correct (usePastDays), and today up to the end of the edit window, by the group
 * rule "Who can change a day's stops directly" (editableNow in src/shared/stop-edits.ts; Settings → Group rules).
 */
export function useCanEditDay(date: string): boolean {
  const people = usePeople();
  const today = useToday();
  const rules = useGroupRules();
  const past = usePastDays();
  return people.isTraveler && !people.readOnly && editableNow(date, today, rules.stop_edits, past);
}

/** The days each item is planned on now, edits and saved orders included: for "Planned for Thu 26" in the stop picker. */
export function usePlannedOn(): ReadonlyMap<string, string[]> {
  const people = usePeople();
  const days = useTripDays();
  const edits = people.stopEdits ?? NONE;
  return useMemo(() => {
    const byDate = new Map(days.map((d) => [d.date, d.day?.stops as Stop[] | undefined]));
    const out = new Map<string, string[]>();
    for (const d of days) {
      for (const p of planDay<Stop>(d.date, (x) => byDate.get(x), { edits, orders: people.stopOrders }).stops) {
        // A block's places are planned on its day too.
        for (const ref of [p.stop.ref, ...(p.stop.refs ?? [])]) if (ref && !out.get(ref)?.includes(d.date)) out.set(ref, [...(out.get(ref) ?? []), d.date]);
      }
    }
    return out;
  }, [days, edits, people.stopOrders]);
}
