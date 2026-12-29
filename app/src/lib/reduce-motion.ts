/**
 * "Reduce motion", from the person's setting or, on a developer's machine only, from the preview bar's override (`data-reduce-motion` on <html>,
 * lib/dev-prefs.ts). The override counts only while the developer tools exist (lib/dev-tools.ts `devState`): on a deployed app nothing ever sets
 * it, and a page that has the attribute anyway is ignored.
 */
import { useReducedMotion as useSystemReducedMotion } from "motion/react";
import { useSyncExternalStore } from "react";
import { onDevPrefs } from "./dev-prefs";
import { devState } from "./dev-tools";

/** Whether the preview bar forces reduced motion on this page. */
export const motionForced = (): boolean => devState() !== null && typeof document !== "undefined" && document.documentElement.dataset.reduceMotion === "reduce";

/** The person asked for less motion, or the preview forces it. */
export const prefersReducedMotion = (): boolean => (typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches) || motionForced();

export const useMotionForced = () => useSyncExternalStore(onDevPrefs, motionForced, () => false);

/** `useReducedMotion` of the animation library, plus the preview's override. */
export function useReducedMotion(): boolean {
  const system = useSystemReducedMotion();
  const forced = useMotionForced();
  return !!system || forced;
}
