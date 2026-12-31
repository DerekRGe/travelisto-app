/**
 * Building blocks for the money pages (/budget, /spend): the statement at the top (a sentence, then the figures as a
 * table), chart panels, a legend, the "how firm is this price" stacked bar, horizontal bars and day columns
 * (one hue, or stacked in a few bands).
 * Charts are plain HTML: one hue (positive) for magnitude, the --fin-* ramp for firmness, text always
 * in ink tokens, every mark labelled or with a hover/tap tooltip, and tap targets ≥ 44px.
 *
 *   <Statement label="Budget" sentence="We expect to spend A$3,679 each, A$179 over our target of A$3,500." problem rows={…} />
 *   <Panel title="Where it goes" aside={<Toggle…/>}><HBars rows={…} /></Panel>
 */
import clsx from "clsx";
import { X } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { t } from "@/i18n";
import type { Firmness, FirmSplit } from "@/components/budget/model";

/**
 * The top of a money page, read like a statement (D.9, W-F6): one sentence that answers the page's question, an
 * optional plain line under it, then the figures as a table of label and amount. `problem` draws the sentence as
 * something wrong (over the target): the warning mark and words in ink (The Problem Rule), never the action colour.
 */
export function Statement({
  sentence,
  problem,
  note,
  rows,
  label,
}: {
  sentence: string;
  problem?: boolean;
  note?: ReactNode;
  rows?: { label: ReactNode; value: ReactNode; sub?: ReactNode }[];
  /** the table's accessible name */
  label: string;
}) {
  return (
    // A container: the sentence's size is capped by the card's width, and in a card narrow for its text size (large text on a
    // phone, roadmap D.18a) each figure sits under its label instead of beside it.
    <section className="@container card min-w-0 p-5 sm:p-6" aria-label={label} data-testid="money-statement">
      <p className={clsx("font-display text-display-fit leading-tight font-medium text-balance text-ink", problem && "problem font-medium")} data-problem={problem ? "" : undefined}>
        {sentence}
      </p>
      {note && <p className="mt-2 text-copy leading-relaxed text-pretty text-ink-2">{note}</p>}
      {rows && rows.length > 0 && (
        <table className="mt-5 w-full border-t border-line text-copy">
          <caption className="sr-only">{label}</caption>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="border-b border-line last:border-b-0">
                <th scope="row" className="py-2.5 pr-4 text-left align-top font-normal text-ink-2 @max-[16rem]:block @max-[16rem]:pr-0 @max-[16rem]:pb-0">
                  {r.label}
                  {r.sub && <span className="block text-meta text-ink-3">{r.sub}</span>}
                </th>
                <td className="py-2.5 text-right align-top font-semibold whitespace-nowrap tabular-nums text-ink @max-[16rem]:block @max-[16rem]:pt-1 @max-[16rem]:text-left">{r.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/** A chart card: title, an optional control on the right, the chart. */
export function Panel({ title, aside, children, className, id }: { title: string; aside?: ReactNode; children: ReactNode; className?: string; id?: string }) {
  return (
    <section id={id} className={clsx("card min-w-0 p-4 sm:p-5", className)} aria-label={title}>
      <div className="mb-4 flex min-h-9 flex-wrap items-center justify-between gap-2">
        <h2 className="text-copy font-semibold text-ink">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** Small two- or three-way switch for a panel (Category | City): the shared ui/Segmented. */
export { Segmented } from "@/components/ui/Segmented";

const FIRM_ORDER: Firmness[] = ["booked", "quoted", "estimate"];
const FIRM_VAR: Record<Firmness, string> = { booked: "var(--fin-booked)", quoted: "var(--fin-quoted)", estimate: "var(--fin-est)" };
export const firmLabel = (f: Firmness) => t.money.dash.firm[f];

/** The colour chip for a firmness step (the estimate one is hatched). */
export function FirmSwatch({ f, className }: { f: Firmness; className?: string }) {
  return <span aria-hidden className={clsx("inline-block size-3 shrink-0 rounded-sm", f === "estimate" && "fin-hatch", className)} style={{ background: FIRM_VAR[f] }} />;
}

/**
 * One stacked bar of booked · quoted · estimate, 2px surface gaps between parts.
 * `scale` (0–1) shortens the whole bar for a breakdown row. Each part has a tooltip.
 */
export function FirmBar({ split, fmt, scale = 1, className }: { split: FirmSplit; fmt: (local: number) => string; scale?: number; className?: string }) {
  const parts = FIRM_ORDER.map((f) => ({ f, v: Math.max(0, split[f]) })).filter((p) => p.v > 0);
  const total = parts.reduce((a, p) => a + p.v, 0) || 1;
  return (
    <div className={clsx("flex h-2.5 w-full", className)}>
      <div className="bar-grow flex h-full gap-0.5" style={{ width: `${Math.max(scale * 100, parts.length ? 1.5 : 0)}%` }}>
        {parts.map((p, i) => (
          <Tip key={p.f} text={`${firmLabel(p.f)}: ${fmt(p.v)}`} style={{ width: `${(p.v / total) * 100}%` }} className="h-full min-w-[3px]">
            <span
              className={clsx("block h-full", p.f === "estimate" && "fin-hatch", i === 0 && "rounded-l-sm", i === parts.length - 1 && "rounded-r-sm")}
              style={{ background: FIRM_VAR[p.f] }}
            />
          </Tip>
        ))}
      </div>
    </div>
  );
}

/** Legend for the firmness ramp: the one place its three colours are named. */
export function FirmLegend({ className }: { className?: string }) {
  return (
    <ul className={clsx("flex flex-wrap gap-x-4 gap-y-1.5 text-meta text-ink-2", className)}>
      {FIRM_ORDER.map((f) => (
        <li key={f} className="inline-flex items-center gap-1.5">
          <FirmSwatch f={f} />
          <span>{firmLabel(f)}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * A tooltip for one mark: on hover, or on tap (the next tap anywhere closes it). The text is also
 * the mark's accessible name.
 */
export function Tip({ text, children, className, style }: { text: string; children: ReactNode; className?: string; style?: CSSProperties }) {
  const [open, setOpen] = useState(false);
  const self = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!self.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);
  return (
    // The ::before makes a thin bar easier to tap without taking up more room.
    <span ref={self} onClick={() => setOpen((o) => !o)} className={clsx("group/tip relative block before:absolute before:inset-x-0 before:-inset-y-2 before:content-['']", className)} style={style} role="img" aria-label={text}>
      {children}
      <span
        role="presentation"
        className={clsx("pointer-events-none absolute bottom-full left-1/2 z-20 mb-1.5 -translate-x-1/2 rounded-lg bg-ink px-2 py-1 text-xs whitespace-nowrap text-paper shadow-card", open ? "block" : "hidden group-hover/tip:block")}
      >
        {text}
      </span>
    </span>
  );
}

/**
 * Horizontal bars, one per row, sorted by the caller. Rows are buttons when `onSelect` is set
 * (tap a bar to filter the list below); the selected row is outlined and the others dim.
 */
export function HBars<K extends string>({
  rows,
  fmt,
  total,
  selected,
  pressed,
  onSelect,
  render,
}: {
  rows: { key: K; label: ReactNode; value: number; note?: string; /** the bar's colour (default positive) */ color?: string }[];
  fmt: (v: number) => string;
  /** share of what (for the %); default: sum of rows */
  total?: number;
  selected?: K | null;
  /** several picked at once (a filter); the rest dim */
  pressed?: ReadonlySet<K>;
  onSelect?: (k: K) => void;
  /** custom bar (e.g. a FirmBar); gets the row and its 0–1 scale */
  render?: (key: K, scale: number) => ReactNode;
}) {
  const shown = rows.filter((r) => r.value > 0);
  if (!shown.length) return <p className="text-sm text-ink-3">{t.money.budget.nothingToChart}</p>;
  const max = Math.max(...shown.map((r) => r.value));
  const sum = total ?? shown.reduce((a, r) => a + r.value, 0);
  return (
    <ul className="-mx-2 grid gap-0.5">
      {shown.map((r) => {
        const scale = r.value / max;
        const inner = (
          <>
            {/* The amount sits beside the label, or under it when the two do not fit on a line (large text, roadmap D.18a). */}
            <span className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
              <span className="line-clamp-2 min-w-0 flex-[1_1_8rem] text-ink [overflow-wrap:anywhere]">{r.label}</span>
              <span className="ml-auto shrink-0 tabular-nums text-ink">
                {fmt(r.value)} <span className="text-xs text-ink-3">{Math.round((r.value / sum) * 100)}%</span>
              </span>
            </span>
            <span className="mt-1.5 block">
              {render ? (
                render(r.key, scale)
              ) : (
                <span className="flex h-2.5">
                  <span className={clsx("bar-grow block h-full rounded-l-sm rounded-r-sm", !r.color && "bg-positive")} style={{ width: `${Math.max(scale * 100, 1.5)}%`, background: r.color }} />
                </span>
              )}
            </span>
            {r.note && <span className="mt-1 block text-xs text-ink-3">{r.note}</span>}
          </>
        );
        const on = pressed ? pressed.has(r.key) : selected === r.key;
        const dim = pressed ? pressed.size > 0 && !on : selected != null && !on;
        return (
          <li key={r.key}>
            {onSelect ? (
              <button
                type="button"
                aria-pressed={on}
                onClick={() => onSelect(r.key)}
                className={clsx(
                  "press block min-h-11 w-full rounded-xl px-2 py-2 text-left transition-[background-color,opacity] duration-(--motion-fast) hover:bg-sunken",
                  on && "bg-sunken",
                  dim && "is-dimmed opacity-60",
                )}
              >
                {inner}
              </button>
            ) : (
              <div className="px-2 py-2">{inner}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** "Showing: Lodging ×" above a list filtered from a chart. */
export function FilterChip({ label, onClear }: { label: string; onClear: () => void }) {
  return (
    <button
      type="button"
      onClick={onClear}
      aria-label={t.money.dash.clearFilter(label)}
      className="press inline-flex min-h-9 items-center gap-1.5 rounded-full border border-ink bg-ink px-3 text-meta font-medium text-paper"
    >
      {label}
      <X size={14} aria-hidden />
    </button>
  );
}

/**
 * Vertical columns along a time axis (the trip's days), the baseline at the bottom. A column is one
 * hue, or stacked `parts` (bottom first, a 1px gap between them) when its value splits by category.
 * Each column is a button the full height of the plot (tap to pick that day), with a tooltip and the
 * value in its accessible name; the tapped column's `tip` is printed under the axis, where touch
 * has no hover. Labels under the axis: day number, weekday initial above it.
 */
export function Columns<K extends string>({
  cols,
  fmt,
  selected,
  onSelect,
  hint,
  height = 144,
}: {
  cols: { key: K; label: string; sub?: string; value: number; tip: string; muted?: boolean; parts?: { key: string; color: string; value: number }[] }[];
  fmt: (v: number) => string;
  selected?: K | null;
  onSelect?: (k: K) => void;
  /** under the axis while no column is picked */
  hint?: string;
  height?: number;
}) {
  const max = Math.max(1, ...cols.map((c) => c.value));
  const peak = cols.reduce<(typeof cols)[number] | undefined>((a, c) => (c.value > (a?.value ?? 0) ? c : a), undefined);
  const picked = selected != null ? cols.find((c) => c.key === selected) : undefined;
  return (
    // Bleeds into the card's padding (like HBars) so 14 days give each column at least 24px on a phone.
    <div className="-mx-2">
      <div className="relative" style={{ height }}>
        {/* recessive gridline at the peak, labelled once */}
        {peak && (
          <span className="absolute inset-x-0 top-0 border-t border-dashed border-line-strong" aria-hidden>
            <span className="absolute -top-2 right-0 bg-card pl-1 text-xs tabular-nums text-ink-3">{fmt(max)}</span>
          </span>
        )}
        <div className="absolute inset-0 flex items-end border-b border-line-strong">
          {cols.map((c) => {
            const dim = selected != null && selected !== c.key;
            const parts = c.parts?.filter((p) => p.value > 0);
            return (
              <button
                key={c.key}
                type="button"
                disabled={!onSelect || c.value <= 0}
                aria-pressed={selected === c.key}
                aria-label={c.tip}
                onClick={() => onSelect?.(c.key)}
                className={clsx("group/tip relative flex h-full min-w-0 flex-1 items-end justify-center rounded-t-sm px-px hover:bg-sunken disabled:cursor-default disabled:hover:bg-transparent", selected === c.key && "bg-sunken")}
              >
                {c.value > 0 && (
                  <span
                    className={clsx("flex w-full max-w-8 flex-col-reverse gap-px overflow-hidden rounded-t-sm transition-opacity duration-(--motion-fast)", !parts && "bg-positive", dim && "opacity-40", c.muted && "opacity-70")}
                    style={{ height: `${Math.max(2, (c.value / max) * 100)}%` }}
                  >
                    {parts?.map((p) => (
                      <span key={p.key} className="block min-h-px w-full" style={{ background: p.color, flex: `${p.value} 0 0` }} />
                    ))}
                  </span>
                )}
                <span
                  role="presentation"
                  className="pointer-events-none absolute bottom-full left-1/2 z-20 mb-1 hidden max-w-56 -translate-x-1/2 rounded-lg bg-ink px-2 py-1 text-xs whitespace-nowrap text-paper shadow-card group-hover/tip:block"
                >
                  {fmt(c.value)}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="mt-1 flex" aria-hidden>
        {cols.map((c) => (
          <span key={c.key} className={clsx("min-w-0 flex-1 text-center text-xs leading-tight tabular-nums", "text-ink-3", selected === c.key && "font-semibold text-ink")}>
            <span className="block">{c.sub}</span>
            {c.label}
          </span>
        ))}
      </div>
      <p className={clsx("px-2 text-xs leading-snug text-ink-2", (picked || hint !== "") && "mt-2 min-h-8")} aria-live="polite">
        {picked?.tip ?? hint ?? (onSelect ? t.money.dash.tapToFilter : null)}
      </p>
    </div>
  );
}
