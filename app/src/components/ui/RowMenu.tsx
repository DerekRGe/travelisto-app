/**
 * A small menu opened from a button inside a list row (the row itself is a button, so this sits beside it).
 * The panel is drawn in a portal at the button's position, so a row that clips its content can't cut it off.
 * Esc and a tap outside close it; focus returns to the button.
 *
 *   <RowMenu label="More for Pack a coat" trigger={<MoreHorizontal size={18} />} items={[{ id: "skip", label: "Not needed", onSelect }]} />
 *   <RowMenu label="Change Lunch" trigger="Change…" buttonClassName="btn btn-ghost btn-sm min-h-11" items={…} />
 */
import clsx from "clsx";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export interface RowMenuItem {
  id: string;
  label: ReactNode;
  onSelect: () => void;
  /** The suggested choice */
  strong?: boolean;
  /** Leave the menu open (a second question follows) */
  keepOpen?: boolean;
}

/** Popovers (the top layer) where the browser has them: all current ones. Without, the panel still shows, in the sheet. */
const POPOVER = typeof HTMLElement !== "undefined" && typeof HTMLElement.prototype.showPopover === "function";

/** Where the panel is: under or over its button, and on its side; `placed` once it was measured against the window. */
type Pos = { top?: number; bottom?: number; right?: number; left?: number; maxHeight?: number; host: HTMLElement; button: DOMRect; placed: boolean };

export function RowMenu({
  label,
  trigger,
  items,
  heading,
  defaultOpen = false,
  className,
  buttonClassName,
}: {
  label: string;
  trigger: ReactNode;
  items: RowMenuItem[];
  /** One line above the items (a question) */ heading?: string;
  /** Open on mount (the second step of a question) */ defaultOpen?: boolean;
  className?: string;
  /** Replaces the round icon button's look, for a trigger with words ("Change…"). */
  buttonClassName?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [pos, setPos] = useState<Pos | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();

  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const r = button.current.getBoundingClientRect();
    // Inside a sheet (a modal <dialog>), the panel goes in the sheet: everything outside a modal is inert, so a panel in
    // <body> could be seen at best, never pressed, and it sits under the sheet.
    const host = button.current.closest("dialog") ?? document.body;
    // A button on the left half opens its menu to the right, so the panel never runs off the screen.
    const side = r.left < window.innerWidth / 2 ? { left: Math.max(8, r.left) } : { right: Math.max(8, window.innerWidth - r.right) };
    setPos({ ...side, top: r.bottom + 4, host, button: r, placed: false });
  }, [open]);
  // As a popover the panel is in the top layer: above the sheet, and clear of its transform and overflow (as the Toaster).
  useLayoutEffect(() => {
    const el = panel.current;
    if (!POPOVER || !open || !pos || !el || el.matches(":popover-open")) return;
    try {
      el.showPopover();
    } catch {
      /* not connected yet: it still shows, inside the sheet */
    }
  }, [open, pos]);
  // Once drawn, it fits the window: below its button, or above it when there's more room there (a button low on a short
  // screen), and scrolls inside itself when it's taller than the room it has.
  useLayoutEffect(() => {
    const el = panel.current;
    if (!open || !pos || pos.placed || !el) return;
    const below = window.innerHeight - pos.button.bottom - 12;
    const above = pos.button.top - 12;
    const up = el.offsetHeight > below && above > below;
    setPos({ ...pos, placed: true, ...(up ? { top: undefined, bottom: window.innerHeight - pos.button.top + 4 } : {}), maxHeight: up ? above : below });
  }, [open, pos]);
  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>("button")?.focus();
    const close = (e: Event) => {
      if (e.target instanceof Node && (panel.current?.contains(e.target) || button.current?.contains(e.target))) return;
      setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Not the sheet's too: without preventDefault the browser still closes the <dialog> the menu is in.
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", key, true);
    window.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("scroll", close, true);
    };
  }, [open]);

  return (
    <>
      <button ref={button} type="button" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} aria-label={label} title={label} onClick={() => setOpen((o) => !o)} className={buttonClassName ? clsx(buttonClassName, className) : clsx("press hit grid min-h-8 min-w-8 shrink-0 place-items-center rounded-full text-ink-3 hover:bg-sunken hover:text-ink", className)}>
        {trigger}
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            ref={panel}
            id={id}
            role="menu"
            aria-label={label}
            popover={POPOVER ? "manual" : undefined}
            // A popover's own styles (inset: 0, centred) put back any side left unset: name all four, so only the two we mean count.
            style={{ position: "fixed", margin: 0, top: pos.top ?? "auto", bottom: pos.bottom ?? "auto", right: pos.right ?? "auto", left: pos.left ?? "auto", maxHeight: pos.maxHeight }}
            className="card z-50 grid min-w-48 gap-0.5 overflow-y-auto overscroll-contain p-1 text-ink shadow-float"
          >
            {heading && <p className="px-3 pt-2 pb-1 text-xs text-ink-3">{heading}</p>}
            {items.map((it) => (
              <button
                key={it.id}
                type="button"
                role="menuitem"
                onClick={() => {
                  if (!it.keepOpen) setOpen(false);
                  it.onSelect();
                }}
                className={clsx("press flex min-h-11 w-full items-center rounded-lg px-3 text-left text-sm hover:bg-sunken", it.strong ? "font-semibold text-ink" : "text-ink-2")}
              >
                {it.label}
              </button>
            ))}
          </div>,
          pos.host,
        )}
    </>
  );
}
