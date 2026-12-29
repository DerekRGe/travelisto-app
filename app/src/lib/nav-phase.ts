/**
 * The phase the navigation shows (the tabs, the sidebar, the Add sheet's choices). It follows the trip's phase
 * (lib/phase.ts), but never changes under someone's hands: while a sheet is open or a field has focus the bars stay as
 * they are, and take the new phase once the person is done (checked when focus leaves a field and every few seconds).
 *
 *   const mode = useNavMode();   // "planning" | "final-week" | "trip" | "after"
 */
import { useEffect, useState } from "react";
import { type PhaseMode, usePhase } from "./phase";

/** A sheet is open, or the person is typing or choosing in a field. */
export function interactionOpen(doc: Document = document): boolean {
  if (doc.querySelector("dialog[open]")) return true;
  const el = doc.activeElement as HTMLElement | null;
  return !!el && (el.matches("input, textarea, select") || el.isContentEditable);
}

export function useNavMode(): PhaseMode {
  const { mode } = usePhase();
  const [shown, setShown] = useState(mode);
  useEffect(() => {
    if (shown === mode) return;
    const adopt = () => {
      if (!interactionOpen()) setShown(mode);
    };
    adopt();
    // focusout fires before focus has moved on: look again once it has.
    const later = () => window.setTimeout(adopt, 0);
    document.addEventListener("focusout", later);
    const poll = window.setInterval(adopt, 3000);
    return () => {
      document.removeEventListener("focusout", later);
      window.clearInterval(poll);
    };
  }, [mode, shown]);
  return shown;
}
