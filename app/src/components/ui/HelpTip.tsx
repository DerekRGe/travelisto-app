/**
 * A "?" button that opens a small note: the explanation a bar has no room to print. A tap or a click opens it and a second one
 * closes it; Esc, a tap outside and scrolling the page close it, and Esc puts focus back on the button. The note is drawn in a portal at the button, kept
 * inside the screen, so a bar that clips or blurs its content (the calendar's sticky one) cannot cut it off.
 *
 *   <HelpTip label="About this calendar">Boxes are the plan…</HelpTip>
 */
import clsx from "clsx";
import { CircleHelp } from "lucide-react";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { iconOnly } from "./iconOnly";

const WIDTH_PX = 320;
const MARGIN_PX = 8;

export function HelpTip({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();

  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const r = button.current.getBoundingClientRect();
    const width = Math.min(WIDTH_PX, window.innerWidth - 2 * MARGIN_PX);
    // Its right edge under the button's, pulled back inside the screen.
    const left = Math.min(Math.max(MARGIN_PX, r.right - width), window.innerWidth - width - MARGIN_PX);
    // No taller than the room below the button: a long note scrolls inside itself.
    setPos({ top: r.bottom + 6, left, width, maxHeight: Math.max(96, window.innerHeight - r.bottom - 6 - MARGIN_PX) });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (e.target instanceof Node && (panel.current?.contains(e.target) || button.current?.contains(e.target))) return;
      setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
      button.current?.focus();
    };
    const close = () => setOpen(false);
    // The note is fixed where the button was: when the page scrolls under it (not the note itself), it closes.
    const scroll = (e: Event) => {
      if (e.target instanceof Node && panel.current?.contains(e.target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key, true);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", scroll, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", scroll, true);
    };
  }, [open]);

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={label}
        title={label}
        onClick={() => setOpen((o) => !o)}
        className={clsx("btn btn-ghost btn-sm size-8 shrink-0 !p-0", className)}
        {...iconOnly("help")}
      >
        <CircleHelp size={18} aria-hidden />
      </button>
      {open &&
        pos &&
        createPortal(
          <div ref={panel} id={id} data-help-tip style={{ position: "fixed", top: pos.top, left: pos.left, width: pos.width, maxHeight: pos.maxHeight }} className="card z-50 overflow-y-auto p-3 text-meta text-ink-2 shadow-float">
            {children}
          </div>,
          document.body,
        )}
    </>
  );
}
