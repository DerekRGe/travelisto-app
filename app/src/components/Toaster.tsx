import clsx from "clsx";
import { AlertCircle, Check, X } from "lucide-react";
import { AnimatePresence, m } from "motion/react";
import { useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { dismissToast, pauseToast, resumeToast, useToasts } from "@/lib/toast";
import { t } from "@/i18n";
import { iconOnly } from "@/components/ui/iconOnly";

const HOST_CLASS =
  "pointer-events-none fixed inset-x-0 top-auto z-50 m-0 h-fit w-full overflow-visible border-0 bg-transparent p-0 bottom-[calc(var(--tabbar-h)+env(safe-area-inset-bottom)+12px)] lg:bottom-6";

/** (Re)enters the top layer. Moving the host out of the DOM closes its popover, and only a fresh show lands above the newest dialog. */
function raise(host: HTMLElement) {
  if (!host.popover || host.matches(":popover-open")) return;
  try {
    host.showPopover();
  } catch {
    /* mid-move or already showing: the next change places it */
  }
}

/**
 * Keeps the host inside the most recently opened <dialog>, or in <body> when none is open. Inside is the point:
 * a modal makes everything outside itself inert, so a toast anywhere else could be seen at best, never tapped.
 * Watches the DOM rather than a registry so that every dialog counts, whoever opens it.
 */
function followTopDialog(host: HTMLElement) {
  let stack = [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")];
  const place = () => {
    stack = stack.filter((d) => d.isConnected && d.open);
    const target = stack.at(-1) ?? document.body;
    if (host.parentElement !== target) target.appendChild(host);
    raise(host);
  };
  const observer = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type !== "attributes" || !(r.target instanceof HTMLDialogElement)) continue;
      const d = r.target;
      stack = stack.filter((x) => x !== d);
      if (d.open) stack.push(d);
    }
    // Dialogs already open when they were added to the page.
    for (const d of document.querySelectorAll<HTMLDialogElement>("dialog[open]")) if (!stack.includes(d)) stack.push(d);
    place();
  });
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["open"] });
  place();
  return () => {
    observer.disconnect();
    host.remove();
  };
}

/**
 * Renders toasts from lib/toast. Mounted once in the shell; call toast() anywhere.
 * One host element that physically moves between dialogs, so React and the live region stay mounted through a move.
 * As a popover it sits in the top layer, clear of the sheet's transform and overflow (iOS 17+; before that it's
 * still tappable inside the sheet, positioned against it).
 * Errors are role="alert" (announced at once); the rest are polite through the container.
 */
export function Toaster() {
  const toasts = useToasts();
  const [host] = useState(() => {
    const el = document.createElement("div");
    el.className = HOST_CLASS;
    if ("popover" in el) el.popover = "manual";
    return el;
  });
  useLayoutEffect(() => followTopDialog(host), [host]);
  return createPortal(
    <div aria-live="polite" aria-relevant="additions" className="flex flex-col items-center gap-2 px-4">
      <AnimatePresence>
        {toasts.map((item) => (
          <m.div
            key={item.id}
            role={item.tone === "error" ? "alert" : undefined}
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8, transition: { duration: 0.16, ease: "easeOut" } }}
            transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
            // Held while touched, hovered or focused, so it never disappears under a finger reaching for Undo.
            onPointerEnter={() => pauseToast(item.id)}
            onPointerDown={() => pauseToast(item.id)}
            onPointerLeave={(e) => e.pointerType === "mouse" && resumeToast(item.id)}
            onPointerUp={(e) => e.pointerType !== "mouse" && resumeToast(item.id)}
            onPointerCancel={() => resumeToast(item.id)}
            onFocus={() => pauseToast(item.id)}
            onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && resumeToast(item.id)}
            className={clsx(
              "pointer-events-auto flex max-w-sm items-center gap-2 rounded-[1.375rem] py-1 pr-1 pl-4 text-sm font-medium shadow-float",
              item.tone === "error" ? "bg-accent text-on-accent" : "bg-ink text-paper",
            )}
          >
            {item.tone === "error" ? <AlertCircle size={16} className="shrink-0" aria-hidden /> : item.tone === "success" ? <Check size={16} className="shrink-0" aria-hidden /> : null}
            <span className="min-w-0 py-1.5">{item.message}</span>
            {item.also && (
              <button
                onClick={() => {
                  item.also!.onClick();
                  dismissToast(item.id);
                }}
                className="press h-9 shrink-0 rounded-full px-2 font-semibold underline decoration-current/40 underline-offset-2 hit"
              >
                {item.also.label}
              </button>
            )}
            {item.action && (
              <button
                onClick={() => {
                  item.action!.onClick();
                  dismissToast(item.id);
                }}
                className="press h-9 shrink-0 rounded-full px-3 font-semibold underline decoration-current/40 underline-offset-2 hit"
              >
                {item.action.label}
              </button>
            )}
            <button onClick={() => dismissToast(item.id)} aria-label={t.shell.dismiss} title={t.shell.dismiss} {...iconOnly("close")} className="press grid size-9 shrink-0 place-items-center rounded-full opacity-70 hover:opacity-100 hit">
              <X size={16} aria-hidden />
            </button>
          </m.div>
        ))}
      </AnimatePresence>
    </div>,
    host,
  );
}
