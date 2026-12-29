import clsx from "clsx";
import type { ReactNode } from "react";
import { HeroArt } from "./Motif";

/**
 * Calm empty state with a faint cloud motif. Use when a list loaded and is
 * genuinely empty (while loading use a skeleton; on failure use LoadError).
 * Write the body for Blair and Casey: plain words, no file paths.
 *   <EmptyState title="No restaurants yet" body="The trip owner adds them as we research." action={<Link…/>} />
 * `zh` is accepted for older callers but no longer rendered.
 */
export function EmptyState({
  title,
  body,
  action,
  compact,
  className,
  heading,
}: {
  title: ReactNode;
  /** The title as the page's own heading, when the empty state is the whole page (the not-found page): `h1`, sized as a page title. */
  heading?: "h1" | "h2";
  /** @deprecated ignored */
  zh?: string;
  body?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  return (
    <div
      className={clsx(
        "motif-backdrop relative flex flex-col items-center overflow-hidden rounded-2xl border border-dashed border-line-strong text-center",
        compact ? "px-4 py-6" : "px-6 py-12",
        className,
      )}
    >
      <HeroArt className={clsx("text-ink-3 opacity-40", compact ? "mb-2 w-16" : "mb-4 w-24")} />
      {heading === "h1" ? (
        <h1 className="font-display text-display leading-tight font-medium tracking-tight text-ink">{title}</h1>
      ) : heading === "h2" ? (
        <h2 className="font-display text-lg font-medium text-ink">{title}</h2>
      ) : (
        <div className="font-display text-lg font-medium text-ink">{title}</div>
      )}
      {body && <p className="mt-1.5 max-w-sm text-sm leading-relaxed text-ink-3">{body}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
