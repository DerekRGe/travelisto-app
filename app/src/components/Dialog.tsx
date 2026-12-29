import clsx from "clsx";
import { TriangleAlert, X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { t } from "@/i18n";
import { iconOnly } from "@/components/ui/iconOnly";

/** Background scroll lock shared by every open dialog (nested ones included). */
let locks = 0;
function lockScroll() {
  if (locks++ === 0) document.documentElement.style.overflow = "hidden";
}
function unlockScroll() {
  if (--locks <= 0) {
    locks = 0;
    document.documentElement.style.overflow = "";
  }
}

/** Open sheets, innermost last, so the browser's Back can close the top one (Shell's useBackClosesSheet). */
type OpenSheet = { close: () => void; dirty: () => boolean };
const openSheets: OpenSheet[] = [];

/** Put a dialog on the stack while it's open. For the few raw <dialog>s too (search, driver card). */
export function useBackClose(open: boolean, close: () => void, dirty?: () => boolean) {
  const latest = useRef({ close, dirty: dirty ?? (() => false) });
  latest.current = { close, dirty: dirty ?? (() => false) };
  useEffect(() => {
    if (!open) return;
    const entry: OpenSheet = { close: () => latest.current.close(), dirty: () => latest.current.dirty() };
    openSheets.push(entry);
    return () => {
      openSheets.splice(openSheets.indexOf(entry), 1);
    };
  }, [open]);
}

/**
 * Should Back close a sheet instead of leaving the page? A lone clean sheet whose URL entry Back already undoes
 * (item sheets: #id or state.sheet / state.stop) is left to the router: closing those navigates, which must not
 * run while a blocked Back is still being reverted.
 */
export function backShouldCloseSheet(urlDriven: boolean) {
  const top = openSheets.at(-1);
  if (!top) return false;
  return !(urlDriven && openSheets.length === 1 && !top.dirty());
}

export function closeTopSheet() {
  openSheets.at(-1)?.close();
}

/** How long the closing slide runs (index.css dialog.sheet:not([open])); content stays mounted until then. */
const EXIT_MS = 200;

/** The sheet's own "try to close": asks first when the form has unsaved edits. */
const DismissContext = createContext<(() => void) | null>(null);

/** The footer's Cancel. Goes through the sheet, so it asks "Discard changes?" just like X and Esc do. */
export function DialogCancel() {
  const dismiss = useContext(DismissContext);
  return (
    <button type="button" onClick={() => dismiss?.()} className="btn btn-ghost">
      {t.common.cancel}
    </button>
  );
}

/**
 * Has the person changed the form since it was (re)filled? Pass every field; call markClean() in the same
 * effect that resets them, and the values of the next render become the baseline.
 *   const { dirty, markClean } = useDirtyForm([amount, note]);
 */
export function useDirtyForm(values: unknown[]) {
  const current = JSON.stringify(values);
  const [baseline, setBaseline] = useState<string | null>(null);
  if (baseline === null) setBaseline(current);
  const markClean = useCallback(() => setBaseline(null), []);
  return { dirty: baseline !== null && baseline !== current, markClean };
}

/** After a failed submit: bring the first invalid control into view and focus it, even below the fold of a long sheet. */
export function focusInvalid(el: HTMLElement | null | undefined) {
  if (!el) return;
  el.focus({ preventScroll: true });
  el.scrollIntoView?.({ block: "center" });
}

/**
 * Native <dialog> as a bottom sheet on phones and a centred modal on desktop.
 * Focus trap, Esc and backdrop-click close come for free; background scroll is
 * locked while open. onClose fires once per close, however it was closed.
 *   <Dialog open={open} onClose={() => setOpen(false)} title="I booked this">…</Dialog>
 *   <Dialog variant="side" toolbar={<PrevNext/>} …>   // right-hand panel on laptops (lg+), bottom sheet on phones
 * `dirty`: unsaved edits. Backdrop taps are ignored, and Esc, X and <DialogCancel/> ask "Discard changes?" in the
 * sheet. Closing from the parent (open=false after a save) never asks.
 * `zh` is accepted for older callers but no longer rendered.
 */
export function Dialog({
  open,
  onClose,
  title,
  children,
  footer,
  variant = "sheet",
  toolbar,
  className,
  dirty = false,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  /** @deprecated ignored */
  zh?: string;
  children: ReactNode;
  footer?: ReactNode;
  /** sheet: bottom sheet / centred modal. side: the same on phones, a full-height right-hand panel on lg+. */
  variant?: "sheet" | "side";
  /** Extra buttons in the header, before Close (e.g. previous / next). */
  toolbar?: ReactNode;
  className?: string;
  /** Unsaved edits: closing asks first. */
  dirty?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  // Keep the content mounted while the closing slide runs, so the sheet doesn't empty out as it leaves.
  const [shown, setShown] = useState(open);
  const [confirming, setConfirming] = useState(false);
  // Bumped when someone tries to close again while the question shows; replays the icon's wiggle.
  const [nudge, setNudge] = useState(0);
  const keepRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    setConfirming(false);
    if (open) {
      setShown(true);
      return;
    }
    const timer = setTimeout(() => setShown(false), EXIT_MS);
    return () => clearTimeout(timer);
  }, [open]);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // true between "a close was requested" and the parent setting open=false
  const closing = useRef(false);

  const requestClose = () => {
    if (closing.current) return;
    closing.current = true;
    onCloseRef.current();
    // if the parent kept it open (e.g. unsaved changes), allow the next request
    setTimeout(() => {
      if (ref.current?.open) closing.current = false;
    }, 0);
  };

  const askDiscard = () => {
    if (confirming) {
      setNudge((n) => n + 1);
      return;
    }
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setConfirming(true);
  };
  const keepEditing = () => {
    const back = returnFocus.current;
    setConfirming(false);
    // Cancel is gone while the question shows, so fall back to X.
    setTimeout(() => (back?.isConnected ? back : closeRef.current)?.focus(), 0);
  };
  const dismiss = () => {
    if (closing.current) return;
    if (dirty) askDiscard();
    else requestClose();
  };

  // Back behaves like Esc: asks first when dirty, and answers "keep editing" while the question shows.
  useBackClose(open, () => (confirming ? keepEditing() : dismiss()), () => dirty);

  useEffect(() => {
    if (confirming) keepRef.current?.focus();
  }, [confirming]);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open) {
      closing.current = false;
      if (!d.open) d.showModal();
      lockScroll();
      return () => {
        unlockScroll();
        // parent set open=false (or unmounted): close without re-firing onClose
        closing.current = true;
        if (d.open) d.close();
      };
    }
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      className={clsx("sheet", variant === "side" && "sheet-side", className)}
      onClose={() => {
        // A close event fires asynchronously. After a close-then-reopen (StrictMode's double effect in dev,
        // or a quick reopen) the stale event lands on an open dialog: ignore it, or it shuts straight away.
        if (ref.current?.open) return;
        // Chromium won't let a page veto a second Esc or back gesture with no tap in between, so the sheet can
        // shut despite preventDefault below. With unsaved edits, put it back and ask.
        if (dirty && !closing.current) {
          ref.current?.showModal();
          askDiscard();
          return;
        }
        requestClose();
      }}
      onCancel={(e) => {
        e.preventDefault();
        if (confirming) keepEditing();
        else dismiss();
      }}
      onClick={(e) => {
        if (e.target !== ref.current) return;
        if (!dirty) requestClose();
        else if (confirming) askDiscard();
      }}
    >
      {(open || shown) && (
        <div className={clsx("flex max-h-[calc(92dvh-var(--kb-inset,0px))] flex-col pb-[env(safe-area-inset-bottom)]", variant === "side" && "lg:h-full lg:max-h-none")}>
          <div className="flex items-start justify-between gap-3 px-5 pt-4 pb-2">
            <h2 id={titleId} className="min-w-0 pt-1.5 font-display text-xl leading-snug font-medium [overflow-wrap:anywhere]">
              {title}
            </h2>
            <div className="-mr-2 flex shrink-0 items-center">
              {toolbar}
              <button ref={closeRef} type="button" onClick={dismiss} className="btn btn-ghost size-11 rounded-full p-0" aria-label={t.common.close} title={t.common.close} {...iconOnly("close")}>
                <X size={18} />
              </button>
            </div>
          </div>
          <DismissContext value={dismiss}>
            <div inert={confirming} className={clsx("min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-4 transition-opacity duration-(--motion-base)", confirming && "opacity-40")}>
              {children}
            </div>
            {confirming ? (
              <div className="discard-ask bg-accent-soft px-5 py-4">
                <p role="alert" className="flex items-center gap-3 font-display text-lg leading-snug font-medium">
                  <span key={nudge} className="discard-nudge grid size-9 shrink-0 place-items-center rounded-full bg-accent text-on-accent" aria-hidden>
                    <TriangleAlert size={18} />
                  </span>
                  {t.common.discardChanges}
                </p>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <button ref={keepRef} type="button" onClick={keepEditing} className="btn btn-secondary">
                    {t.common.keepEditing}
                  </button>
                  <button type="button" onClick={requestClose} className="btn btn-primary">
                    {t.common.discard}
                  </button>
                </div>
              </div>
            ) : (
              footer && <div className="flex justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>
            )}
          </DismissContext>
        </div>
      )}
    </dialog>
  );
}
