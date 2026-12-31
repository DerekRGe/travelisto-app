import clsx from "clsx";
import { ChevronDown } from "lucide-react";
import { useState, type ReactNode } from "react";

/**
 * "Details one tap away": a native <details>/<summary> with a 44px summary row.
 * Children mount only while open (so a collapsed map never loads tiles), unless
 * `keepMounted` is set.
 *
 *   <Disclosure title="Show rejected" count={rejected.length}>…cards…</Disclosure>
 *   <Disclosure title="Show map" variant="card">{<TripMap …/>}</Disclosure>
 *   <Disclosure title="Notes" defaultOpen>{prose}</Disclosure>
 */
export function Disclosure({
  title,
  count,
  defaultOpen = false,
  keepMounted = false,
  variant = "row",
  onToggle,
  id,
  className,
  children,
}: {
  title: ReactNode;
  count?: number;
  defaultOpen?: boolean;
  keepMounted?: boolean;
  /** row: a quiet text row (lists, "Show N rejected"); card: bordered block (map, notes); inset: a row of a card that holds several */
  variant?: "row" | "card" | "inset";
  onToggle?: (open: boolean) => void;
  id?: string;
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <details
      id={id}
      open={open}
      onToggle={(e) => {
        const o = e.currentTarget.open;
        if (o !== open) {
          setOpen(o);
          onToggle?.(o);
        }
      }}
      className={clsx("disclosure group", variant === "card" && "card", className)}
    >
      <summary
        className={clsx(
          "flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium text-ink-2 transition-colors duration-(--motion-fast) select-none hover:text-ink",
          variant !== "row" && "px-4",
        )}
      >
        <ChevronDown size={16} className="shrink-0 text-ink-3 transition-transform duration-(--motion-base) group-open:rotate-180" aria-hidden />
        <span className="min-w-0 flex-1">{title}</span>
        {count != null && <span className="rounded-full bg-sunken px-2 text-xs leading-5 tabular-nums text-ink-3">{count}</span>}
      </summary>
      {(open || keepMounted) && <div className={clsx(variant !== "row" ? "px-4 pb-4" : "pt-2")}>{children}</div>}
    </details>
  );
}
