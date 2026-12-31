/**
 * Entering and leaving Edit day (switch `clear-pages`): each stop's card glides from where it was read to where it is edited, and back,
 * so it is plainly the same day; the handles and pencils fade in (`edit-in`, src/index.css). With reduced motion the stops cross-fade
 * where they are.
 *
 *   const hold = useStopsSettle(editing);            // `editing`: the state that swaps the two lists
 *   onClick={() => { hold(); setEditing(true); }}    // reads the places just before the swap
 */
import { useCallback, useLayoutEffect, useRef } from "react";
import { useReducedMotion } from "@/lib/reduce-motion";

const IN_MS = 200;
const OUT_MS = 140;
const FADE_MS = 120;
const EASE = "cubic-bezier(0.77, 0, 0.175, 1)";

const rows = () => [...document.querySelectorAll<HTMLElement>("[data-stop-key]")];

export function useStopsSettle(editing: boolean, enabled: boolean): () => void {
  const before = useRef<Map<string, number> | null>(null);
  const still = useReducedMotion();
  // biome-ignore lint/correctness/useExhaustiveDependencies: it runs when the two lists swap, on the places read just before
  useLayoutEffect(() => {
    const was = before.current;
    before.current = null;
    if (!was) return;
    for (const el of rows()) {
      if (typeof el.animate !== "function") return;
      const top = was.get(el.dataset.stopKey ?? "");
      const now = el.getBoundingClientRect().top;
      // One that was or will be off the screen has no journey to show.
      const seen = top !== undefined && top > -200 && top < window.innerHeight + 200;
      if (still || !seen) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS, easing: "ease" });
      else if (Math.abs(top - now) > 1) el.animate([{ transform: `translateY(${top - now}px)` }, { transform: "none" }], { duration: editing ? IN_MS : OUT_MS, easing: EASE });
    }
  }, [editing]);
  return useCallback(() => {
    if (enabled) before.current = new Map(rows().map((el) => [el.dataset.stopKey ?? "", el.getBoundingClientRect().top]));
  }, [enabled]);
}
