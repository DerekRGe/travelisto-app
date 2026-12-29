import { ChevronDown } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { portalApi } from "./api";
import { feedbackWords, usePortalFeedback } from "./PortalFeedback";
import { text } from "./text";

/**
 * The signed-in account's menu: who they are, the admin page when they may open it, sign out (the language is a switch in the header: LanguageSwitch).
 * A button that opens a list; Esc or a tap outside closes it and puts focus back on the button; Tab leaves it closed.
 */
export function AccountMenu({ email, admin }: { email: string; admin: boolean }) {
  const t = text().portal;
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const feedback = usePortalFeedback();

  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>("a,button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        button.current?.focus();
      }
    };
    const onPointer = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onFocusOut = (e: FocusEvent) => {
      if (e.relatedTarget && !root.current?.contains(e.relatedTarget as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    root.current?.addEventListener("focusout", onFocusOut);
    const node = root.current;
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
      node?.removeEventListener("focusout", onFocusOut);
    };
  }, [open]);

  const signOut = async () => {
    try {
      await portalApi.signOut();
    } catch {
      // Whatever went wrong, the page reloads: it shows sign-in if the session ended, the trips if it did not.
    }
    location.assign("/");
  };
  const item = "flex min-h-11 w-full items-center rounded-lg px-3 text-left text-sm font-medium text-ink hover:bg-sunken";
  return (
    <div ref={root} className="relative">
      <button
        ref={button}
        type="button"
        className="flex min-h-11 items-center gap-2 rounded-full border border-line bg-card py-1 pr-3 pl-1 text-sm font-medium text-ink transition-colors hover:border-line-strong"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
      >
        {/* The name says whose account on every width; the address is shown beside the initial only where there is room. */}
        <span className="sr-only">
          {t.account}: {email}
        </span>
        <span className="grid size-8 flex-none place-items-center rounded-full bg-sunken font-semibold uppercase" aria-hidden>
          {email.trim().charAt(0)}
        </span>
        <span className="hidden max-w-[14rem] truncate sm:block" aria-hidden>
          {email}
        </span>
        <ChevronDown size={16} aria-hidden />
      </button>
      {open && (
        <div ref={panel} id={id} role="group" aria-label={t.account} className="card absolute right-0 z-20 mt-2 w-64 max-w-[calc(100vw-2rem)] p-2">
          <p className="px-3 py-2 text-xs text-ink-3">
            {t.signedInAs}
            <span className="block text-sm font-medium break-all text-ink">{email}</span>
          </p>
          {admin && (
            <Link to="/admin" className={item} onClick={() => setOpen(false)}>
              {t.admin}
            </Link>
          )}
          {feedback && (
            <button
              type="button"
              className={item}
              onClick={() => {
                setOpen(false);
                feedback(true);
              }}
            >
              {feedbackWords().entry}
            </button>
          )}
          <button type="button" className={item} onClick={signOut}>
            {t.signOut}
          </button>
        </div>
      )}
    </div>
  );
}
