/**
 * The evening wrap-up (post-trip D2): what is left to do for a trip day, and whether this person has finished
 * (or put it off) that day. The answer is kept per person per day on the server (/api/wrap-up, D1 wrap_up_days) and
 * mirrored in localStorage so the screen and the Home card agree at once and still work offline.
 *
 *   const needs = useWrapUpNeeds(date);   // { stops: PlannedStop[], paid: n, photos: n, todo: bool, … }
 *   const { stateOf, finish } = useWrapUpDays();
 */
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { useTodayPaid } from "@/components/spend/TodayPaidPrompts";
import { useJournalFeed } from "@/lib/journal";
import { useDayPlan } from "@/lib/day-plan";
import { api } from "@/lib/people-api";
import { usePeople } from "@/lib/people";
import type { PlannedStop } from "@/shared/stop-edits";
import type { Day } from "@/shared/schema";
import { tripSettings } from "@/shared/trip-settings";

export type WrapUpState = "done" | "dismissed";
type Stop = Day["stops"][number];

const key = () => `${tripSettings().storagePrefix}:wrap-up`;
const read = (): Record<string, WrapUpState> => {
  try {
    return JSON.parse(localStorage.getItem(key()) ?? "{}") as Record<string, WrapUpState>;
  } catch {
    return {};
  }
};
let days: Record<string, WrapUpState> = read();
let loadedFor: string | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const persist = () => {
  try {
    localStorage.setItem(key(), JSON.stringify(days));
  } catch {
    /* storage can be blocked: the server copy still holds it */
  }
};

/** Steps the person skipped on a day ("Nothing else today"), kept on this phone only. */
const stepKey = (date: string) => `${tripSettings().storagePrefix}:wrap-up-steps:${date}`;
export function readSkipped(date: string): string[] {
  try {
    return JSON.parse(localStorage.getItem(stepKey(date)) ?? "[]") as string[];
  } catch {
    return [];
  }
}
export function saveSkipped(date: string, steps: string[]) {
  try {
    localStorage.setItem(stepKey(date), JSON.stringify(steps));
  } catch {
    /* ignore */
  }
}

/** Finish or put off a day (null clears it). Shown at once; the server copy follows, and a failed send keeps the local one. */
export function useWrapUpDays() {
  const people = usePeople();
  const me = people.myName;
  const canWrite = people.canWrite;
  const snapshot = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => days,
  );
  useEffect(() => {
    if (!me || !people.isTraveler || loadedFor === me) return;
    loadedFor = me;
    api<{ days: { date: string; state: WrapUpState }[] }>("GET", "/api/wrap-up")
      .then((r) => {
        days = { ...days, ...Object.fromEntries(r.days.map((d) => [d.date, d.state])) };
        persist();
        emit();
      })
      .catch(() => {
        loadedFor = null;
      });
  }, [me, people.isTraveler]);
  const set = useCallback(
    (date: string, state: WrapUpState | null) => {
      const next = { ...days };
      if (state) next[date] = state;
      else delete next[date];
      days = next;
      persist();
      emit();
      if (canWrite) void api("PUT", "/api/wrap-up", { date, state }).catch(() => undefined);
    },
    [canWrite],
  );
  return { stateOf: (date: string): WrapUpState | undefined => snapshot[date], set };
}

export interface WrapUpNeeds {
  /** Stops that can be marked Went or Skipped (not getting-there stops, and only the ones meant for me). */
  markable: PlannedStop<Stop>[];
  /** Of those, not marked yet. */
  unmarked: PlannedStop<Stop>[];
  /** Stops I was at, for the photo step. */
  went: PlannedStop<Stop>[];
  /** Stops someone probably paid for, with nothing recorded. */
  paid: number;
  /** Photos I added to journal posts on this day, and per stop item. */
  photos: number;
  photosFor: (itemId: string) => number;
  /** True when there is anything left to do. */
  todo: boolean;
  isTripDay: boolean;
}

export const isTripDay = (date: string) => date >= tripSettings().dates.start && date <= tripSettings().dates.end;

export function useWrapUpNeeds(date: string): WrapUpNeeds {
  const people = usePeople();
  const me = people.myName?.toLowerCase();
  const plan = useDayPlan(date);
  const paid = useTodayPaid(date).length;
  const feed = useJournalFeed();
  return useMemo(() => {
    const markable = plan.stops.filter((v) => {
      if (v.stop.kind === "transport") return false;
      const group = v.stop.group?.toLowerCase();
      return !group || !me || group.split(/[\s,+&]+/).includes(me);
    });
    const posts = (feed.posts ?? []).filter((p) => p.trip_date === date);
    const mine = posts.filter((p) => p.mine);
    const photos = mine.reduce((n, p) => n + p.photos.length, 0);
    const photosFor = (id: string) => posts.filter((p) => p.mine && p.items.some((i) => i.id === id)).reduce((n, p) => n + p.photos.length, 0);
    const unmarked = markable.filter((v) => !v.outcome);
    const went = markable.filter((v) => v.outcome === "done");
    return { markable, unmarked, went, paid, photos, photosFor, todo: unmarked.length > 0 || paid > 0 || mine.length === 0, isTripDay: isTripDay(date) };
  }, [plan, me, paid, feed.posts, date]);
}
