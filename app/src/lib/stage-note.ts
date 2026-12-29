/**
 * The one line that says the navigation has followed the trip (components in app/Shell.tsx `StageNote`): the first time
 * someone opens Home after the two middle tabs changed (departure, coming home), it names what is now up front and where
 * the rest is. Remembered per device, so it is said once; someone new to the app is told nothing (nothing changed for them).
 *
 *   stageOf("final-week")            // "before": planning and the final week share their tabs
 *   noteDue(readStage(), "trip")     // true: this device last saw the tabs as they were before the trip
 */
import type { PhaseMode } from "./phase";
import { tripSettings } from "@/shared/trip-settings";

export type Stage = "before" | "trip" | "after";
export const stageOf = (mode: PhaseMode): Stage => (mode === "trip" ? "trip" : mode === "after" ? "after" : "before");

export const STAGE_KEY = `${tripSettings().storagePrefix}:nav-stage`;

export function readStage(): Stage | null {
  try {
    const v = localStorage.getItem(STAGE_KEY);
    return v === "before" || v === "trip" || v === "after" ? v : null;
  } catch {
    return null;
  }
}

export function writeStage(stage: Stage) {
  try {
    localStorage.setItem(STAGE_KEY, stage);
  } catch {
    /* storage blocked: the note is simply not shown */
  }
}

/** Whether to say it: this device has seen another stage's tabs, and the trip has started or ended since. */
export const noteDue = (seen: Stage | null, now: Stage): boolean => seen !== null && seen !== now && now !== "before";
