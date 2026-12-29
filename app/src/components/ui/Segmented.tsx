import clsx from "clsx";
import { type KeyboardEvent, type ReactNode, useRef } from "react";

export type SegmentedOption<K extends string> = { id: K; label: ReactNode; icon?: ReactNode; ariaLabel?: string; lang?: string };

/**
 * One-of-N switch: a sunken track with a raised thumb on the chosen option. The single look for every
 * two-to-four way setting (Category | City, List | Map, language, currency, theme).
 * Semantics: a radiogroup with roving focus; Left/Right/Up/Down move and choose, Home/End jump.
 *   <Segmented label="View" value={v} onChange={setV} options={[{ id: "list", label: "List" }, …]} />
 * `size` sm (h-8) fits a panel header, md (h-9) a page control; both carry a 44px touch area (.hit).
 * `fill` stretches the options equally across the full width (Settings rows).
 * Options that do not fit on one line (large text on a phone, roadmap D.18a) wrap onto a second line rather than running off
 * the screen; the track's corners are half a row's height, so one row is the same pill as ever and two rows a rounded box.
 */
export function Segmented<K extends string>({
  value,
  onChange,
  options,
  label,
  size = "sm",
  fill = false,
  className,
}: {
  value: K;
  onChange: (k: K) => void;
  options: SegmentedOption<K>[];
  /** Accessible name of the group. */
  label: string;
  size?: "sm" | "md";
  fill?: boolean;
  className?: string;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const selected = options.findIndex((o) => o.id === value);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const n = options.length;
    const from = Math.max(0, selected);
    let to: number;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") to = (from + 1) % n;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") to = (from - 1 + n) % n;
    else if (e.key === "Home") to = 0;
    else if (e.key === "End") to = n - 1;
    else return;
    e.preventDefault();
    onChange(options[to].id);
    refs.current[to]?.focus();
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a styled segmented control, not a native fieldset of radios
    <div role="radiogroup" aria-label={label} onKeyDown={onKeyDown} className={clsx(
        "border border-line bg-sunken p-0.5",
        // Half the track's one-row height (the option, 2 x 0.125rem of padding, 2 x 1px of border): a pill on one row.
        size === "md" ? "rounded-[calc(1.25rem+1px)]" : "rounded-[calc(1.125rem+1px)]",
        fill ? "flex" : "inline-flex max-w-full flex-wrap",
        className,
      )}>
      {options.map((o, i) => {
        const on = o.id === value;
        return (
          // biome-ignore lint/a11y/useSemanticElements: see the group
          <button
            key={o.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={o.ariaLabel}
            lang={o.lang}
            tabIndex={on || (selected < 0 && i === 0) ? 0 : -1}
            onClick={() => onChange(o.id)}
            className={clsx(
              // The side padding grows with the text only to 16px, so more options keep to one row with large text (roadmap D.18a).
              // An option is never wider than the track: a label too long for a row (a long name, large text) breaks inside it,
              // at a space first, and the option grows taller from its one-row height, its corners still a one-row pill's.
              "hit press inline-flex max-w-full items-center justify-center gap-1.5 px-[min(0.75rem,16px)] py-1 text-center text-meta font-medium [overflow-wrap:anywhere] transition-colors duration-(--motion-fast)",
              size === "md" ? "min-h-9 rounded-[1.125rem]" : "min-h-8 rounded-[1rem]",
              fill && "min-w-0 flex-1",
              on ? "bg-card text-ink shadow-card" : "text-ink-3 hover:text-ink",
            )}
          >
            {o.icon}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
