import clsx from "clsx";
import { RotateCw, TriangleAlert } from "lucide-react";
import { t } from "@/i18n";
import { useContent } from "@/lib/content";

/** A refresh failed and the page is showing the last copy: says so, with Retry. Nothing otherwise. */
export function StalePlanNotice({ className }: { className?: string }) {
  const content = useContent();
  if (content.status !== "ready" || !content.stale) return null;
  return (
    <div role="status" className={clsx("flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-sunken px-4 py-3 text-sm text-ink-2", className)}>
      <TriangleAlert size={16} className="shrink-0 text-highlight" aria-hidden />
      <span className="min-w-0 flex-1">{t.shell.refreshFailed}</span>
      <button type="button" onClick={content.reload} className="btn btn-ghost btn-sm">
        <RotateCw size={14} aria-hidden /> {t.shell.retry}
      </button>
    </div>
  );
}
