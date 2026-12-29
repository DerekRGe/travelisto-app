import clsx from "clsx";
import { Chip } from "@/components/ui/Chip";
import type { ReactNode } from "react";
import { t } from "@/i18n";

export interface KindOption {
  id: string;
  label: string;
  /** @deprecated ignored (English-only chrome) */
  zh?: string;
  icon?: ReactNode;
  count?: number;
  /** dot colour (legend style) */
  color?: string;
}

/**
 * Toggle chips (optional "All" + one per option). Single-select; tap the active one again to clear.
 * `bare` renders just the buttons (no scroller), to share one scroll row with other chips.
 */
export function KindFilter({
  options,
  value,
  onChange,
  label = t.explore.filter,
  showAll = true,
  bare = false,
  className,
}: {
  options: KindOption[];
  value: string | null;
  onChange: (id: string | null) => void;
  label?: string;
  showAll?: boolean;
  bare?: boolean;
  className?: string;
}) {
  return (
    <div className={clsx(bare ? "flex shrink-0 gap-1.5" : "scroll-x -mx-1 flex gap-1.5 px-1 py-1", className)} role="group" aria-label={label}>
      {showAll && (
        <Chip pressed={value === null} onClick={() => onChange(null)}>
          {t.explore.all}
        </Chip>
      )}
      {options.map((o) => (
        <Chip
          key={o.id}
          pressed={value === o.id}
          onClick={() => onChange(value === o.id ? null : o.id)}
          icon={
            <>
              {o.color && <span className="size-2 rounded-full" style={{ background: o.color }} aria-hidden />}
              {o.icon}
            </>
          }
          count={o.count}
        >
          {o.label}
        </Chip>
      ))}
    </div>
  );
}
