import clsx from "clsx";
import { Map as MapIcon, SlidersHorizontal, X } from "lucide-react";
import type { ReactNode } from "react";
import { t } from "@/i18n";
import { Dialog } from "../Dialog";
import { Chip } from "@/components/ui/Chip";

/**
 * The Explore filter bar's pieces: the Filter button (with the active count),
 * the map icon toggle, the filter sheet and the active-filter chips under the
 * bar. TrackedCollection wires them to the URL (?city=, ?kind=, ?tier=).
 *
 *   <FilterButton count={2} onClick={() => setOpen(true)} />
 *   <MapButton on={view === "map"} onChange={(on) => setView(on ? "map" : "list")} />
 *   <FilterSheet open={open} onClose={…} sections={[{ id: "city", label: "City", options, value, onChange }]} onClear={…} />
 *   <ActiveFilters chips={[{ key: "city", label: "Westfield", onRemove }]} onClear={…} />
 */

export interface FilterOption {
  id: string;
  label: string;
  /** Quiet extra after the label: a count, "10 to vote", a ✓. */
  hint?: ReactNode;
  icon?: ReactNode;
}

export interface FilterSection {
  id: string;
  label: string;
  options: FilterOption[];
  value: string | null;
  onChange: (id: string | null) => void;
  /** The "All" chip's label ("All cities"). */
  allLabel?: string;
  /** Hint on the "All" chip (a total). */
  allHint?: ReactNode;
}


/** "Filter" with the number of active filters. Opens the filter sheet. */
export function FilterButton({ count, onClick }: { count: number; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-haspopup="dialog"
      aria-label={count ? t.explore.filterActive(count) : t.explore.filter}
      className={clsx(
        "press hit inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm font-medium transition-colors duration-(--motion-fast) sm:px-3.5",
        count ? "border-ink text-ink" : "border-line-strong bg-card text-ink-2 hover:border-ink-3 hover:text-ink",
      )}
    >
      <SlidersHorizontal size={16} aria-hidden />
      {/* Its word at every width (W-F19): a relative reads "Filter", not a slider icon. */}
      <span>{t.explore.filter}</span>
      {count > 0 && <span className="min-w-5 rounded-full bg-ink px-1.5 text-center text-xs leading-5 font-semibold text-paper tabular-nums">{count}</span>}
    </button>
  );
}

/** Map on/off, with its word at every width (W-F19); pressed while the map shows. */
export function MapButton({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      title={on ? t.explore.backToList : t.explore.showOnAMap}
      onClick={() => onChange(!on)}
      className={clsx(
        "press hit inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm font-medium transition-colors duration-(--motion-fast) sm:px-3.5",
        on ? "border-accent/50 bg-accent-soft text-accent" : "border-line-strong bg-card text-ink-2 hover:border-ink-3 hover:text-ink",
      )}
    >
      <MapIcon size={16} strokeWidth={on ? 2.2 : 1.8} aria-hidden />
      <span>{t.explore.map}</span>
    </button>
  );
}

/** The filter sheet: one chip group per section. Picks apply at once (the list updates behind); Done closes. */
export function FilterSheet({
  open,
  onClose,
  sections,
  onClear,
  active,
  shown,
}: {
  open: boolean;
  onClose: () => void;
  sections: FilterSection[];
  onClear: () => void;
  /** Number of active filters (enables Clear all). */
  active: number;
  /** How many items the list shows now ("12 shown"). */
  shown?: number;
}) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t.explore.filter}
      footer={
        <>
          <button type="button" className="btn btn-ghost mr-auto" onClick={onClear} disabled={!active}>
            {t.explore.clearAll}
          </button>
          <button type="button" className="btn btn-primary min-w-28" onClick={onClose}>
            {t.common.done}
            {shown !== undefined && <span className="font-normal opacity-80"> · {t.explore.shown(shown)}</span>}
          </button>
        </>
      }
    >
      <div className="space-y-5 pt-1 pb-1">
        {/* The page behind is inert while this is open, so the sheet says the new count itself. */}
        {shown !== undefined && (
          <p role="status" className="sr-only">
            {t.explore.shown(shown)}
          </p>
        )}
        {sections.map((s) => (
          <section key={s.id} aria-label={s.label}>
            <h3 className="subhead mb-2">{s.label}</h3>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={s.label}>
              <Chip pressed={s.value === null} onClick={() => s.onChange(null)} count={s.allHint}>
                {s.allLabel ?? t.explore.all}
              </Chip>
              {s.options.map((o) => (
                <Chip
                  key={o.id}
                  pressed={s.value === o.id}
                  // Nothing behind it in this tab/city: still pickable, but quiet.
                  className={o.hint === 0 && s.value !== o.id ? "text-ink-3!" : undefined}
                  onClick={() => s.onChange(s.value === o.id ? null : o.id)}
                  icon={o.icon}
                  count={o.hint}
                >
                  {o.label}
                </Chip>
              ))}
            </div>
          </section>
        ))}
      </div>
    </Dialog>
  );
}

/** "Westfield ×  Sights ×": the active filters under the bar, each removable. Renders nothing when there are none. */
export function ActiveFilters({ chips, onClear }: { chips: { key: string; label: string; onRemove: () => void }[]; onClear: () => void }) {
  if (!chips.length) return null;
  return (
    <div className="scroll-x -mx-1 flex items-center gap-1.5 px-1 py-1" role="group" aria-label={t.explore.activeFilters}>
      {chips.map((c) => (
        <button
          key={c.key}
          type="button"
          onClick={c.onRemove}
          aria-label={t.explore.removeFilter(c.label)}
          className="chip press hit border-ink/70 bg-sunken pr-2 text-ink hover:border-ink"
        >
          {c.label}
          <X size={14} aria-hidden className="text-ink-3" />
        </button>
      ))}
      {chips.length > 1 && (
        <button type="button" onClick={onClear} className="hit shrink-0 px-2 text-meta font-medium text-ink-3 underline decoration-line-strong underline-offset-2 hover:text-ink">
          {t.explore.clearAll}
        </button>
      )}
    </div>
  );
}
