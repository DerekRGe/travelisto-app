/**
 * The place in the phone header where a page puts its own "+" when the app's Add is left out there (Shell NO_ADD_BUTTON): the same
 * spot, for the one thing the page adds. The bar is not over the page's text, as a floating button would be.
 *
 *   const slot = useHeaderSlot();
 *   {slot && createPortal(<button … />, slot)}
 */
import { useEffect, useState } from "react";

export const HEADER_SLOT = "header-add";

export function useHeaderSlot(): HTMLElement | null {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setSlot(document.getElementById(HEADER_SLOT)), []);
  return slot;
}
