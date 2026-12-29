/**
 * The list under the Map page's map: what is plotted, nearest first (components/map/overlay.ts nearRows). Each row
 * has the category dot (filled for the plan, a ring for an option, as on the map), the name in English and Chinese,
 * distance and minutes, and its status. Tapping a row selects its pin (and the map's selection opens the row);
 * the open row carries the pin card's actions.
 *
 *   <NearList rows={rows} selectedId={sel} onSelect={setSel} status={(pin) => "Stop 2"} actions={(pin) => <…/>} />
 */
import clsx from "clsx";
import { ChevronDown } from "lucide-react";
import { tripSettings } from "@/shared/trip-settings";
import type { ReactNode } from "react";
import { useState } from "react";
import { t } from "@/i18n";
import { fmtDistance } from "@/lib/map-today";
import { KIND_META } from "@/lib/items";
import type { TravelEstimate } from "@/lib/geo";
import type { NearRow } from "./overlay";
import type { MapPin } from "./types";

/** Rows shown before "Show all". */
const FIRST = 30;

/** The dot that stands for a pin: its number or a plain dot, filled or outlined like the pin. */
export function PinDot({ pin }: { pin: MapPin }) {
  const color = pin.color ?? (pin.kind ? KIND_META[pin.kind].pin : "var(--accent)");
  const outline = pin.look === "outline";
  return (
    <span
      className={clsx(
        "grid shrink-0 place-items-center rounded-full font-sans text-xs font-bold tabular-nums",
        pin.number != null ? "size-6" : "mx-1 size-4",
        outline ? "border-2 bg-card" : "text-card",
        pin.muted && "opacity-60",
      )}
      style={outline ? { borderColor: color, color } : { background: color }}
      aria-hidden
    >
      {pin.number ?? ""}
    </span>
  );
}

/** "5 min walk" / "20 min by taxi or metro" */
export const travelLabel = (x: TravelEstimate) => (x.mode === "walk" ? t.map.near.walk(x.minutes) : t.map.near.ride(x.minutes));

/** A group of rows under its own heading: a place of the route (the whole trip's list, S-F16). */
export interface NearSection {
  key: string;
  label: string;
  rows: NearRow[];
}

export function NearList({
  rows,
  sections,
  selectedId,
  onSelect,
  status,
  actions,
}: {
  rows: NearRow[];
  /** The same rows in groups, each under a heading; every row shows (no "Show all"). */
  sections?: NearSection[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  status: (pin: MapPin) => string | undefined;
  actions: (pin: MapPin) => ReactNode;
}) {
  const [all, setAll] = useState(false);
  if (sections)
    return (
      <div className="space-y-5">
        {sections.map((s) => (
          <section key={s.key} aria-label={s.label}>
            <h3 className="mb-1 flex items-baseline gap-2 font-display text-lead font-medium text-ink">
              {s.label}
              <span className="font-sans text-sm font-normal text-ink-3 tabular-nums">{s.rows.length}</span>
            </h3>
            <Rows rows={s.rows} selectedId={selectedId} onSelect={onSelect} status={status} actions={actions} />
          </section>
        ))}
      </div>
    );
  // The selected row always shows, even past the first rows.
  const shown = all ? rows : rows.filter((r, i) => i < FIRST || r.pin.id === selectedId);
  return (
    <>
      <Rows rows={shown} selectedId={selectedId} onSelect={onSelect} status={status} actions={actions} />
      {!all && rows.length > shown.length && (
        <button type="button" onClick={() => setAll(true)} className="btn btn-ghost btn-sm mt-2">
          {t.map.near.showAll(rows.length)}
        </button>
      )}
    </>
  );
}

/** The rows: each a button that opens in place (a chevron says so) with the pin card's actions. */
function Rows({
  rows,
  selectedId,
  onSelect,
  status,
  actions,
}: {
  rows: NearRow[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  status: (pin: MapPin) => string | undefined;
  actions: (pin: MapPin) => ReactNode;
}) {
  return (
      <ul className="divide-y divide-line border-y border-line">
        {rows.map((row) => {
          const { pin } = row;
          const open = pin.id === selectedId;
          const st = status(pin);
          return (
            // A container: in a row narrow for its text size (large text, roadmap D.18a) the name is shown whole, not cut to a line.
            <li key={pin.id} data-pin={pin.id} className={clsx("@container", open && "bg-sunken/60")}>
              <button
                type="button"
                aria-expanded={open}
                onClick={() => onSelect(open ? null : pin.id)}
                className="press flex min-h-14 w-full items-center gap-3 px-1 py-2.5 text-left"
              >
                <PinDot pin={pin} />
                <span className="min-w-0 flex-1">
                  <span className={clsx("block truncate text-copy font-semibold @max-[20rem]:overflow-visible @max-[20rem]:whitespace-normal @max-[20rem]:[overflow-wrap:anywhere]", pin.muted ? "text-ink-2" : "text-ink")}>{pin.label}</span>
                  <span className="flex min-w-0 items-baseline gap-2 text-meta text-ink-3">
                    {pin.labelLocal && (
                      <span lang={tripSettings().localScript?.lang} className="zh truncate @max-[20rem]:overflow-visible @max-[20rem]:whitespace-normal">
                        {pin.labelLocal}
                      </span>
                    )}
                    {st && <span className="shrink-0">{st}</span>}
                  </span>
                </span>
                {row.km != null && (
                  <span className="max-w-[8.5rem] shrink-0 text-right text-meta leading-snug tabular-nums">
                    <span className="block font-semibold text-ink">{fmtDistance(row.km)}</span>
                    {row.travel && <span className="block text-ink-3">{travelLabel(row.travel)}</span>}
                  </span>
                )}
                <ChevronDown size={16} className={clsx("shrink-0 text-ink-3 transition-transform duration-(--motion-base)", open && "rotate-180")} aria-hidden />
              </button>
              {open && <div className="flex flex-wrap gap-1.5 pb-3 pl-10">{actions(pin)}</div>}
            </li>
          );
        })}
      </ul>
  );
}
