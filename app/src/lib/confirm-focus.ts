import { useEffect, useRef } from "react";

/** A swap leaves focus nowhere; a phone tap often never put it on the button at all. Anywhere else, leave it be. */
const focusIsLost = () => {
  const a = document.activeElement;
  return !a || a === document.body || a instanceof HTMLDialogElement;
};

/**
 * For a button that swaps to a confirm pair in place: moves focus to the safe choice when the pair appears,
 * and back to the button when it goes.
 *   const { triggerRef, keepRef, land } = useConfirmFocus(confirming);
 * When confirming removes the row itself, call land() first: focus waits on the enclosing section.
 */
export function useConfirmFocus(confirming: boolean) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const was = useRef(confirming);
  useEffect(() => {
    if (was.current === confirming) return;
    was.current = confirming;
    if (focusIsLost()) (confirming ? keepRef : triggerRef).current?.focus({ preventScroll: true });
  }, [confirming]);
  const land = () => {
    const host = (keepRef.current ?? triggerRef.current)?.closest<HTMLElement>("section, article, dialog, main");
    if (!host) return;
    if (!(host instanceof HTMLDialogElement) && !host.hasAttribute("tabindex")) {
      host.tabIndex = -1;
      host.style.outline = "none";
    }
    host.focus({ preventScroll: true });
  };
  return { triggerRef, keepRef, land };
}
