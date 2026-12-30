/**
 * Wake the routine on a write (roadmap 5.15; decisions.md 2026-12-04, "No message broker for the routine").
 *
 * A request or email that gives a trip waiting work (`markDirty`, worker/db.ts) nudges one platform-wide object. The first nudge
 * sets an alarm for when the quiet period ends; later nudges find it set and change nothing, so a burst of writes is one wake-up.
 * The alarm looks at every trip as the cron does and fires the routine once for all of them (`fireRoutine`, whose own gate keeps
 * the cron and the alarm from both firing). A trip still in its quiet period (written to again meanwhile) sets the alarm again.
 * The 5-minute timer and the routine's daily run stay as the fallback.
 *
 * The behaviour is in `nudge` and `wakeCheck`, which need no Durable Object, so the Node test harness runs the same code.
 */
import { DurableObject } from "cloudflare:workers";
import { canWake, tripAssistant } from "./assistant";
import { metered } from "./d1-budget";
import type { Env } from "./env";
import { log, newScope, newTrace, persistScope, runScope } from "./log";
import { isPreview } from "./preview";
import { fireRoutine, nextFireAt, QUIET_MS, tripTriageState, type TripTriageState } from "./triage";
import { getMeta } from "./db";
import { currentTrip, runWithTrip, tripData } from "./trip-context";
import { allTrips } from "./trips";

/** The one object every trip nudges (`idFromName`). */
export const WAKER_NAME = "routine";

/** The slice of a Durable Object's storage the waker uses. */
export interface AlarmStore {
  getAlarm(): Promise<number | null>;
  setAlarm(at: number): Promise<void>;
}

/** A write gave a trip waiting work: wake up when the quiet period ends, unless a wake-up is already set. True when this set it. */
export async function nudge(store: AlarmStore, t = Date.now()): Promise<boolean> {
  if ((await store.getAlarm()) !== null) return false;
  await store.setAlarm(t + QUIET_MS);
  return true;
}

/** The wake-up: every trip's state, then one fire for all of them. `next` is when to look again (a trip is still in its quiet period), or null. */
export async function wakeCheck(env: Env, t = Date.now()): Promise<{ result: string; next: number | null }> {
  const states: TripTriageState[] = [];
  let next: number | null = null;
  for (const trip of await allTrips(env)) {
    try {
      await runWithTrip(env, trip, async () => {
        const state = await tripTriageState(env, t);
        states.push(state);
        if (state !== "quiet-period") return;
        // Written to again since the wake-up was set: look again when this trip's own quiet period ends.
        const dirty = Date.parse((await getMeta(tripData(), "triage_dirty_at")) ?? "");
        const due = Number.isFinite(dirty) ? dirty + QUIET_MS : t + QUIET_MS;
        next = Math.min(next ?? due, due);
      });
    } catch (e) {
      log.error("cron.trip_failed", e, {}, { trip_id: trip.id });
    }
  }
  const result = await fireRoutine(env, states, t);
  if (result === "waiting") {
    // A trip is due but the routine was woken moments ago (before this trip was ready): look again when the gap ends.
    const gapEnd = await nextFireAt(env, t);
    if (gapEnd !== null) next = Math.min(next ?? gapEnd, gapEnd);
  }
  return { result, next };
}

/** After a request or email that gave its trip waiting work: nudge the waker. Never fails the caller; the timer is the fallback. */
export async function wakeSoon(env: Env): Promise<void> {
  if (!env.ROUTINE_WAKER || !canWake(env) || isPreview(env)) return;
  // A write on a trip with the assistant turned off wakes nothing (roadmap G.11). A caller outside a trip's scope decides for itself.
  if (currentTrip() && !tripAssistant(env)) return;
  try {
    await env.ROUTINE_WAKER.get(env.ROUTINE_WAKER.idFromName(WAKER_NAME)).nudge();
  } catch (e) {
    log.error("triage.fire", e, { result: "wake_failed", stuck: false });
  }
}

/** The platform's one waker (wrangler.jsonc binds it as ROUTINE_WAKER). */
export class RoutineWaker extends DurableObject<Env> {
  async nudge(): Promise<boolean> {
    return nudge(this.ctx.storage);
  }

  async alarm(): Promise<void> {
    const scope = newScope("cron", { trace: newTrace(), level: this.env.LOG_LEVEL });
    await runScope(scope, async () => {
      try {
        // Counted like the cron tick (worker/d1-budget.ts): one alarm is one invocation with the plan's query limit.
        const { next } = await wakeCheck(metered(this.env));
        if (next !== null) await this.ctx.storage.setAlarm(next);
      } catch (e) {
        log.error("triage.fire", e, { result: "wake_failed", stuck: false });
      }
    }).finally(() => persistScope(this.env.DB, scope));
  }
}
