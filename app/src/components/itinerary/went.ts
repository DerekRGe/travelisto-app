/**
 * Marking a stop Went, Skipped or back to undecided, from any surface (Home's Now card, the Day timeline, the stop
 * sheet). Went on a stop of today that's happening around now also tells family we're there: one queued write and
 * one Undo for both (lib/people-writes.ts `wentCheckInWrite`), so nobody has to tap "We're here" as well.
 *
 *   const mark = useMarkStop();
 *   mark({ key, date, time: stop.time }, "done");
 */
import { noteWent } from "./just-went";
import { t } from "@/i18n";
import { useNow, useToday } from "@/lib/clock";
import { tripMinutes } from "@/lib/now-next";
import { usePeople } from "@/lib/people";
import { deleteCheckInWrite, wentCheckInUndoWrite, wentCheckInWrite } from "@/lib/people-writes";
import { timeMinutes } from "@/shared/stop-edits";
import type { StopOutcomeState } from "@/shared/stops";

/** Family are told about the stop: a place inside a block (`<key>#<item>`, shared/stops.ts memberKey) checks in at its block. */
export const checkInKey = (key: string) => key.split("#")[0];

/** A stop whose time was more than this long ago isn't "where we are": Went on it records no check-in. */
const CHECKIN_WINDOW_MIN = 180;

export const newCheckInId = (from = "ci_") => `${from}${(globalThis.crypto?.randomUUID?.().replaceAll("-", "") ?? Math.random().toString(36).slice(2) + Date.now().toString(36)).slice(0, 24)}`;

/** A check-in that Went made by itself is known by its id, so taking Went back never takes one somebody told family themselves. */
const BY_WENT = "ci_went_";

/**
 * The check-ins to withdraw when a stop's Went is taken back (its check tapped again, or Undo on the stop): usually one, more when two
 * people marked it at the same time. Places inside
 * one block share the block's check-in: it goes with the last of them.
 */
export function wentCheckIns<C extends { id: string; stop_key?: string | null }>(key: string, checkins: readonly C[], outcomes: readonly { stop_key: string; outcome: string }[]): C[] {
  const at = checkInKey(key);
  if (outcomes.some((o) => o.stop_key !== key && o.outcome === "done" && checkInKey(o.stop_key) === at)) return [];
  return checkins.filter((c) => c.stop_key === at && c.id.startsWith(BY_WENT));
}

/**
 * Whether Went on this stop should also tell family we're there: a stop of today, not hours in the past, that has
 * no check-in yet (by anyone).
 */
/** `on`: the trip day the stop happens on, when that is not its plan day (a journey stop after the trip's midnight, lib/stop-clock.ts). */
export function wentChecksIn(stop: { key: string; date: string; on?: string; time?: string; minutes?: number }, opts: { today: string; minutes: number; checkins: { stop_key?: string | null; date: string }[] }): boolean {
  if ((stop.on ?? stop.date) !== opts.today) return false;
  if (opts.checkins.some((c) => c.date === stop.date && c.stop_key === checkInKey(stop.key))) return false;
  // `minutes`: a journey stop's start on the trip's clock (lib/stop-clock.ts), when its written time is another place's.
  const at = stop.minutes ?? timeMinutes(stop.time);
  return at == null || at >= opts.minutes - CHECKIN_WINDOW_MIN;
}

export function useMarkStop() {
  const people = usePeople();
  const today = useToday();
  const now = useNow();
  return (stop: { key: string; date: string; on?: string; time?: string; minutes?: number }, outcome: StopOutcomeState | null) => {
    if (outcome === "done") noteWent(stop.key);
    const toast = outcome === "done" ? t.people.done.went : outcome === "skipped" ? t.people.done.skipped : t.people.done.undecided;
    if (outcome === "done" && wentChecksIn(stop, { today, minutes: tripMinutes(now), checkins: people.state?.checkins ?? [] })) {
      const checkin = { id: newCheckInId(BY_WENT), date: stop.date, stop_key: checkInKey(stop.key), note: null, at: new Date().toISOString() };
      void people.write(wentCheckInWrite, { stop_key: stop.key, checkin }, { toast: t.people.done.wentHere }).catch(() => {});
      return;
    }
    const [told, ...others] = outcome === null ? wentCheckIns(stop.key, people.state?.checkins ?? [], people.state?.stop_outcomes ?? []) : [];
    if (told) {
      for (const c of others) void people.write(deleteCheckInWrite, { id: c.id }).catch(() => {});
      void people.write(wentCheckInUndoWrite, { stop_key: stop.key, outcome: null, checkin_id: told.id }, { toast }).catch(() => {});
      return;
    }
    void people.setStopOutcome(stop.key, outcome, { toast }).catch(() => {});
  };
}
