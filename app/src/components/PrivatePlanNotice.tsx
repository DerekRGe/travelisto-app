import clsx from "clsx";
import { RotateCw, TriangleAlert } from "lucide-react";
import { t } from "@/i18n";
import type { PrivatePlanState } from "@/lib/content";
import { LoadError } from "./LoadError";

/**
 * The travelers' part of the plan (costs, bookings) when it isn't fully there: an error with Retry,
 * or a note that it's from an older copy of the plan. Nothing when it's fine or not for this viewer.
 *
 *   const { private: priv } = useContent();
 *   <PrivatePlanNotice priv={priv} />
 */
export function PrivatePlanNotice({ priv, className }: { priv: PrivatePlanState; className?: string }) {
  if (priv.status === "error") return <LoadError compact onRetry={priv.reload} message={t.shell.privateFailed} className={className} />;
  if (priv.status !== "mismatch") return null;
  return (
    <div role="status" className={clsx("flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-sunken px-4 py-3 text-sm text-ink-2", className)}>
      <TriangleAlert size={16} className="shrink-0 text-highlight" aria-hidden />
      <span className="min-w-0 flex-1">{t.shell.privateMismatch}</span>
      <button type="button" onClick={priv.reload} className="btn btn-ghost btn-sm">
        <RotateCw size={14} aria-hidden /> {t.shell.retry}
      </button>
    </div>
  );
}
