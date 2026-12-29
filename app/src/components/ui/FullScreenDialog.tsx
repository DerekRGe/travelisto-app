import { type ReactNode, useEffect, useRef } from "react";
import { useBackClose } from "@/components/Dialog";

/**
 * A raw native <dialog> for full-screen surfaces that bring their own chrome and look (the search palette, the
 * taxi-driver card). It shares Dialog's behaviours: the browser's Back closes it (useBackClose), Esc asks the
 * owner to close, background scroll is locked while it is open, and the content mounts only while open. The
 * dialog is shown on open and shut on cleanup; a stale `close` event landing on a re-opened dialog (StrictMode's
 * double effect) is ignored, so it can't shut straight away.
 *   <FullScreenDialog open={open} onClose={() => setOpen(false)} label="Search" className="…" onOpen={focusInput}>…</FullScreenDialog>
 * `className` carries the whole look (position, size, backdrop). `backdropClose`: a tap on the backdrop closes.
 * Safe-area padding belongs to the content, since each surface pads differently.
 */
export function FullScreenDialog({
  open,
  onClose,
  label,
  className,
  children,
  onOpen,
  backdropClose = false,
}: {
  open: boolean;
  onClose: () => void;
  /** Accessible name. */
  label: string;
  className?: string;
  children: ReactNode;
  /** Runs right after the dialog is shown (focus, reset). */
  onOpen?: () => void;
  backdropClose?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const latest = useRef({ onClose, onOpen });
  latest.current = { onClose, onOpen };
  useBackClose(open, onClose);
  useEffect(() => {
    const d = ref.current;
    if (!d || !open) return;
    if (!d.open) d.showModal();
    latest.current.onOpen?.();
    const prev = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    return () => {
      document.documentElement.style.overflow = prev;
      if (d.open) d.close();
    };
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-label={label}
      className={className}
      onClose={() => {
        // Stale event after a close-then-reopen: the dialog is open again, leave it.
        if (ref.current?.open) return;
        latest.current.onClose();
      }}
      onCancel={(e) => {
        e.preventDefault();
        latest.current.onClose();
      }}
      onClick={backdropClose ? (e) => e.target === ref.current && latest.current.onClose() : undefined}
    >
      {open && children}
    </dialog>
  );
}
