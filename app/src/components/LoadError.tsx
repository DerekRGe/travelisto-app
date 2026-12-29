import clsx from "clsx";
import { RotateCw, WifiOff } from "lucide-react";
import type { ReactNode } from "react";
import { t } from "@/i18n";

/**
 * Shown when the plan data (content.json / pages.json) or a server call fails.
 * Never spin forever and never show "No entries yet" for a failed load.
 *
 *   const { data, status, reload } = useContent();
 *   if (!data && status === "error") return <LoadError onRetry={reload} />;
 *   if (!data) return <SkeletonList rows={4} />;   // idle | loading
 *   …render data (it may still be empty: then EmptyState)…
 */
export function LoadError({
  onRetry,
  message,
  compact,
  className,
}: {
  onRetry?: () => void;
  message?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  return (
    <div
      role="alert"
      className={clsx(
        "flex flex-col items-center rounded-2xl border border-dashed border-line-strong text-center",
        compact ? "px-4 py-5" : "px-6 py-10",
        className,
      )}
    >
      <WifiOff size={compact ? 20 : 24} className="text-ink-3" aria-hidden />
      <p className="mt-2 max-w-sm text-sm leading-relaxed text-ink-2">{message ?? t.shell.loadFailed}</p>
      {onRetry && (
        <button onClick={onRetry} className="btn btn-secondary mt-4">
          <RotateCw size={16} /> {t.shell.retry}
        </button>
      )}
    </div>
  );
}
