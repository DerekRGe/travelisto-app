import clsx from "clsx";
import { t } from "@/i18n";

/** One shimmering placeholder block. Size it with classes: <Skeleton className="h-16" />. */
export function Skeleton({ className }: { className?: string }) {
  return <div className={clsx("skeleton", className)} aria-hidden />;
}

/** A stack of placeholder rows while data loads. Announces "Loading" once. */
export function SkeletonList({ rows = 3, rowClassName = "h-16", className }: { rows?: number; rowClassName?: string; className?: string }) {
  return (
    <div className={clsx("grid gap-2", className)} aria-busy role="status">
      <span className="sr-only">{t.common.loading}</span>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className={rowClassName} />
      ))}
    </div>
  );
}
