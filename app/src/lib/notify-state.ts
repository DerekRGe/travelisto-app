/**
 * This person's notification settings as Settings reads them (GET /api/notify): one copy for the Settings list's line
 * ("On · 5 of 8") and for the Notifications panel beside it, so the two never disagree. Loading and a failed load are
 * states of their own (roadmap D.16, F7): the panel says which, and offers "Try again".
 *
 *   const notify = useNotifyState(signedIn);     // { status: "loading" } | { status: "error" } | { status: "ready", data }
 *   reloadNotifyState();                         // "Try again", and after this device is connected
 *   updateNotifyState((d) => ({ ...d, prefs }))  // after a save
 */
import { useEffect, useSyncExternalStore } from "react";
import type { NotifyState } from "@/shared/notify";
import { loadNotify } from "./notify";

export type NotifyLoad = { status: "loading" } | { status: "error" } | { status: "ready"; data: NotifyState };

let state: NotifyLoad = { status: "loading" };
/** The load in flight, if any: a second reader joins it. */
let loading: Promise<void> | null = null;
/** Counts loads, so an answer that arrives after a newer one began is dropped. */
let turn = 0;
const listeners = new Set<() => void>();

function set(next: NotifyLoad) {
  state = next;
  for (const l of listeners) l();
}

/** Load again. What was loaded stays on screen meanwhile; a failure replaces it only when there was nothing. */
export function reloadNotifyState(): Promise<void> {
  if (loading) return loading;
  const mine = ++turn;
  if (state.status === "error") set({ status: "loading" });
  const run = loadNotify()
    .then(
      (data) => {
        if (mine === turn) set({ status: "ready", data });
      },
      () => {
        if (mine === turn && state.status !== "ready") set({ status: "error" });
      },
    )
    .finally(() => {
      if (loading === run) loading = null;
    });
  loading = run;
  return run;
}

/** Change the loaded copy after a save. Nothing to change before it has loaded. */
export function updateNotifyState(change: (d: NotifyState) => NotifyState) {
  if (state.status === "ready") set({ status: "ready", data: change(state.data) });
}

/** Forget everything: a test seam (a new account always starts a new window, lib/people-actions.ts signOut). */
export function resetNotifyState() {
  turn++;
  loading = null;
  set({ status: "loading" });
}

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
};

/** The settings, loaded when the first reader mounts. `enabled` false (signed out, a read-only trip) loads nothing. */
export function useNotifyState(enabled: boolean): NotifyLoad {
  const value = useSyncExternalStore(subscribe, () => state, () => state);
  useEffect(() => {
    if (enabled) void reloadNotifyState();
  }, [enabled]);
  return value;
}
