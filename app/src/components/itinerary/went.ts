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
import { wentCheckInWrite } from "@/lib/people-writes";
import { timeMinutes } from "@/shared/stop-edits";
import type { StopOutcomeState } from "@/shared/stops";

/** Family are told about the stop: a place inside a block (`<key>#<item>`, shared/stops.ts memberKey) checks in at its block. */
export const checkInKey = (key: string) => key.split("#")[0];

/** A stop whose time was more than this long ago isn't "where we are": Went on it records no check-in. */
const CHECKIN_WINDOW_MIN = 180;

export const newCheckInId = () => `ci_${(globalThis.crypto?.randomUUID?.().replaceAll("-", "") ?? Math.random().toString(36).slice(2) + Date.now().toString(36)).slice(0, 24)}`;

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
      const checkin = { id: newCheckInId(), date: stop.date, stop_key: checkInKey(stop.key), note: null, at: new Date().toISOString() };
      void people.write(wentCheckInWrite, { stop_key: stop.key, checkin }, { toast: t.people.done.wentHere }).catch(() => {});
      return;
    }
    void people.setStopOutcome(stop.key, outcome, { toast }).catch(() => {});
  };
}
