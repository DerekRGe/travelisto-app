/**
 * The phone's on-screen keyboard. While someone types:
 *   - <html data-keyboard> is set, so the bottom tab bar steps aside instead of riding up on the keyboard
 *     (index.css `.tabbar`);
 *   - --kb-inset is how much of the screen the keyboard covers, so bottom sheets sit above it and their
 *     Post / Save buttons stay reachable (index.css `dialog.sheet`).
 * Shell calls useSoftKeyboard() once.
 */
import { useEffect } from "react";

const TEXT_INPUTS = new Set(["text", "search", "email", "url", "tel", "password", "number", "date", "time", "datetime-local", "month", "week"]);

/** Does focusing this bring up the keyboard? */
export function opensKeyboard(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
  if (el instanceof HTMLInputElement) return TEXT_INPUTS.has(el.type || "text") && !el.readOnly && !el.disabled;
  return false;
}

/**
 * How many pixels of the layout viewport the keyboard hides. 0 when zoomed in (a pinch also shrinks the visual
 * viewport) or when the difference is too small to be a keyboard (a collapsing browser toolbar).
 */
export function keyboardInset(win: { innerHeight: number; visualViewport?: { height: number; offsetTop: number; scale: number } | null }): number {
  const vv = win.visualViewport;
  if (!vv || vv.scale > 1.01) return 0;
  const covered = Math.round(win.innerHeight - vv.height - vv.offsetTop);
  return covered > 120 ? covered : 0;
}

export function useSoftKeyboard() {
  useEffect(() => {
    const root = document.documentElement;
    const touch = window.matchMedia?.("(pointer: coarse)");
    let frame = 0;
    // A press that takes the focus out of a field (on "Send", say) must end on what it started on. Brought back mid-press,
    // the tab bar would slide in under the pointer, the release would land on the bar, and the button would get no click.
    // So while a pointer is down the change waits for its release (the click follows the release in the same task).
    let pressed = false;
    let waiting = false;
    const update = () => {
      cancelAnimationFrame(frame);
      if (pressed) {
        waiting = true;
        return;
      }
      frame = requestAnimationFrame(() => {
        const inset = keyboardInset(window);
        // A focused text field on a touch screen counts too: some phones resize the page instead of covering it.
        const typing = inset > 0 || (!!touch?.matches && opensKeyboard(document.activeElement));
        if (typing) root.dataset.keyboard = "";
        else delete root.dataset.keyboard;
        root.style.setProperty("--kb-inset", `${inset}px`);
      });
    };
    const down = () => {
      pressed = true;
    };
    const up = () => {
      pressed = false;
      if (!waiting) return;
      waiting = false;
      update();
    };
    // focusout fires before focus lands on the next field: the frame delay reads where it ended up.
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", update);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("pointercancel", up, true);
    window.visualViewport?.addEventListener("resize", update);
    window.visualViewport?.addEventListener("scroll", update);
    update();
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", update);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("pointercancel", up, true);
      window.visualViewport?.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("scroll", update);
      delete root.dataset.keyboard;
      root.style.removeProperty("--kb-inset");
    };
  }, []);
}
