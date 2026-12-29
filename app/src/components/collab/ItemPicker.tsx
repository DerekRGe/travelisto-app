import clsx from "clsx";
import { tripSettings } from "@/shared/trip-settings";
import { Search, X } from "lucide-react";
import { useId, useMemo, useState, type KeyboardEvent } from "react";
import { t } from "@/i18n";
import { fmtDay } from "@/lib/dates";
import { distanceKm } from "@/lib/geo";
import { cityName, citySlug, isDecided, KIND_META, statusBucket, useCities, useItemIndex, type IndexedItem, type ItemKind } from "@/lib/items";
import { isImeComposing } from "@/lib/keys";
import { useTripDays } from "@/lib/trip";
import { iconOnly } from "@/components/ui/iconOnly";

const LIMIT = 30;
/** With a type chip chosen the list is already narrow: show far more before asking to type. */
const LIMIT_FILTERED = 200;
const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

/** The type chips of the stop picker: what kind of item each one lets through. */
export const STOP_TYPES = ["all", "food", "sights", "shops"] as const;
export type StopType = (typeof STOP_TYPES)[number];
const KINDS_OF: Record<StopType, ItemKind[]> = {
  all: ["restaurant", "experience", "shop"],
  food: ["restaurant"],
  sights: ["experience"],
  shops: ["shop"],
};

/** "450 m" or "1.2 km": the straight-line distance, rounded the way a person says it. */
export function fmtDistance(km: number): string {
  if (km < 0.975) return `${Math.max(50, Math.round((km * 1000) / 50) * 50)} m`;
  return `${km < 10 ? km.toFixed(1) : Math.round(km)} km`;
}

/**
 * Searchable picker over every tracked item (hotels, food, experiences, legs…). Value is the item id.
 * Items on the chosen day come first, then the chosen city, then decided before suggested; rejected
 * items are hidden. Every typed word must match (name, 中文, city or kind), accents ignored.
 *
 * `mode="stop"` is the picker for adding a stop to a day (Edit day): only things to do (food, sights and
 * experiences, shops; never hotels or transport), a row of type chips beside the search, the list ordered
 * by distance from `from` (the stop the new one follows, else the hotel or city centre) with the distance
 * on each row, and a note on rows already planned for another day. `inline` keeps the list open under the
 * search, and `onPick` is called with the row tapped.
 */
export function ItemPicker({
  value,
  onChange,
  city,
  date,
  labelledBy,
  mode = "any",
  from,
  inline = false,
  onPick,
  plannedOn,
}: {
  value?: string;
  onChange: (id: string | undefined) => void;
  city?: string;
  date?: string;
  labelledBy?: string;
  mode?: "any" | "stop";
  /** stop mode: where the new stop will follow from (WGS-84), to order and label by distance. */
  from?: { lat: number; lng: number };
  /** The list stays open under the search (inside a dialog) instead of dropping down. */
  inline?: boolean;
  onPick?: (item: IndexedItem) => void;
  /** stop mode: the days each item is planned on now, edits included (lib/day-plan.ts usePlannedOn). */
  plannedOn?: ReadonlyMap<string, readonly string[]>;
}) {
  const idx = useItemIndex();
  const cities = useCities();
  const days = useTripDays();
  const [q, setQ] = useState("");
  const [type, setType] = useState<StopType>("all");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const selected = value ? idx.get(value) : undefined;
  const p = t.collab.picker;
  const stopMode = mode === "stop";
  const shown = open || inline;

  const day = date ? days.find((d) => d.date === date) : undefined;
  const focusCity = city ?? (day?.city ? citySlug(day.city) : undefined);

  const { results, total } = useMemo(() => {
    const onDay = new Set((day?.day?.stops ?? []).map((s) => s.ref).filter(Boolean));
    const words = fold(q).split(/\s+/).filter(Boolean);
    const kinds = stopMode ? KINDS_OF[type] : null;
    const all = [...idx.values()].filter((i) => (kinds ? kinds.includes(i.kind) : i.kind !== "place" && i.kind !== "destination") && (!i.status || statusBucket(i.status) !== "rejected"));
    const hay = (i: IndexedItem) => fold(`${i.name_en} ${i.name_local ?? ""} ${i.id} ${cityName(cities, i.city).en} ${KIND_META[i.kind].label}`);
    const hit = words.length ? all.filter((i) => words.every((w) => hay(i).includes(w))) : all;
    const rank = (i: IndexedItem) => (onDay.has(i.id) ? 0 : 4) + (focusCity && i.city === focusCity ? 0 : 2) + (i.status && isDecided(i.status) ? 0 : 1);
    const km = (i: IndexedItem) => (from && i.lat != null && i.lng != null ? distanceKm(from, { lat: i.lat, lng: i.lng }) : Number.POSITIVE_INFINITY);
    // Stop mode with a starting point: nearest first (an item with no coordinates goes after the ones that have them).
    const sorted =
      stopMode && from
        ? hit.sort((a, b) => km(a) - km(b) || rank(a) - rank(b) || a.name_en.localeCompare(b.name_en))
        : hit.sort((a, b) => rank(a) - rank(b) || a.name_en.localeCompare(b.name_en));
    const cap = stopMode && type !== "all" ? LIMIT_FILTERED : LIMIT;
    return { results: sorted.slice(0, cap), total: sorted.length };
  }, [idx, cities, q, day, focusCity, stopMode, type, from]);

  const pick = (i: IndexedItem) => {
    if (onPick) onPick(i);
    else onChange(i.id);
    setQ("");
    setOpen(false);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(e)) {
      if (e.key === "Enter") e.preventDefault(); // confirms the candidate, never submits the form
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setOpen(true);
      if (results.length) setActive((a) => (a + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length);
    } else if (e.key === "Enter" && shown && results[active]) {
      e.preventDefault(); // don't submit the form
      pick(results[active]);
    } else if (e.key === "Escape" && open && !inline) {
      e.preventDefault();
      setOpen(false);
    }
  };

  if (selected && !onPick) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-line-strong bg-paper px-3 py-2 text-sm">
        <span className="size-2 shrink-0 rounded-full" style={{ background: KIND_META[selected.kind].pin }} />
        <span className="min-w-0 flex-1 truncate" title={selected.name_en}>
          <span className="font-medium text-ink">{selected.name_en}</span>
          <span className="ml-1.5 text-xs text-ink-3">{meta(selected, cities)}</span>
        </span>
        <button type="button" onClick={() => onChange(undefined)} className="hit rounded-full p-1 text-ink-3 hover:text-ink" aria-label={p.clear} title={p.clear} {...iconOnly("clear")}>
          <X size={16} aria-hidden />
        </button>
      </div>
    );
  }

  const optId = (n: number) => `${listId}-${n}`;

  const note = (i: IndexedItem): string | undefined => {
    if (!stopMode) return undefined;
    const on = plannedOn?.get(i.id) ?? [];
    if (date && on.includes(date)) return p.alreadyToday;
    const other = on.find((d) => d !== date);
    return other ? p.plannedFor(fmtDay(other)) : undefined;
  };

  return (
    <div className={clsx(!inline && "relative")}>
      {stopMode && (
        <div className="mb-2 flex flex-wrap gap-1.5" role="group" aria-label={p.typeLabel}>
          {STOP_TYPES.map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={type === k}
              onClick={() => {
                setType(k);
                setActive(0);
              }}
              className={clsx("btn btn-sm min-h-9", type === k ? "btn-primary" : "btn-secondary")}
            >
              {p.types[k]}
            </button>
          ))}
        </div>
      )}
      <div className="relative">
        <Search size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" aria-hidden />
        <input
          className="field pl-9"
          placeholder={stopMode ? p.stopPlaceholder : p.placeholder}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onKeyDown={onKeyDown}
          role="combobox"
          aria-labelledby={labelledBy}
          aria-expanded={shown}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={shown && results[active] ? optId(active) : undefined}
          autoComplete="off"
        />
      </div>
      {shown && (
        <ul
          id={listId}
          role="listbox"
          className={clsx("max-h-72 w-full overflow-y-auto rounded-xl border border-line-strong bg-card p-1", inline ? "mt-2" : "absolute z-20 mt-1 shadow-float")}
        >
          {results.length === 0 && <li className="px-3 py-2 text-sm text-ink-3">{p.nothing}</li>}
          {results.map((i, n) => {
            const away = stopMode && from && i.lat != null && i.lng != null ? fmtDistance(distanceKm(from, { lat: i.lat, lng: i.lng })) : undefined;
            const planned = note(i);
            return (
              <li
                key={i.id}
                id={optId(n)}
                role="option"
                aria-selected={n === active}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(n)}
                onClick={() => pick(i)}
                className={clsx("flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm", n === active && "bg-sunken")}
              >
                <span className="size-2 shrink-0 rounded-full" style={{ background: KIND_META[i.kind].pin }} />
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 text-ink [overflow-wrap:anywhere]" title={i.name_en}>
                    {i.name_en}
                    {i.name_local && <span lang={tripSettings().localScript?.lang} className="ml-1.5 text-ink-3">{i.name_local}</span>}
                  </span>
                  <span className="block truncate text-xs text-ink-3">{meta(i, cities)}</span>
                  {planned && <span className="block truncate text-xs text-ink-2">{planned}</span>}
                </span>
                {away && <span className="shrink-0 text-xs tabular-nums text-ink-3">{away}</span>}
              </li>
            );
          })}
          {total > results.length && <li className="px-3 py-2 text-xs text-ink-3">{p.more(results.length, total)}</li>}
        </ul>
      )}
    </div>
  );
}

function meta(i: IndexedItem, cities: ReturnType<typeof useCities>) {
  const c = i.city ? cityName(cities, i.city).en : "";
  return [KIND_META[i.kind].label, c].filter(Boolean).join(" · ");
}
