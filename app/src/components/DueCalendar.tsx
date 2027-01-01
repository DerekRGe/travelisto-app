/**
 * Bookings' month-grid calendar (Monday first) of what's due to book, from today's month to the end of the trip. Each day
 * shows small coloured markers by type (book by, booking opens, tickets on sale); trip days are a light band. Tapping a
 * day lists its items below the grid (beside it on wide screens), drawn by the page. The default selection is the next
 * day with something due. The items come from the one list of what is still to book (lib/before-trip.ts).
 *
 *   <DueCalendar items={dueDates(todo, today)} today={today} renderList={(items) => …} />
 *
 * Keyboard: arrows move a day / a week, PageUp/PageDown switch month.
 */
import clsx from "clsx";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { addDays, dayNumber, fmtDate, fmtDay, relDays } from "@/lib/dates";
import { tripSettings } from "@/shared/trip-settings";
import type { ToBook } from "@/lib/before-trip";
import { t } from "@/i18n";
import { iconOnly } from "@/components/ui/iconOnly";

/** What a marked date means: a booking deadline, booking opening, or tickets going on sale. */
export type DueType = "book-by" | "opens" | "on-sale";

/** One marked date on the calendar. */
export interface DueItem {
  key: string;
  /** The plan item to book. */
  targetId: string;
  type: DueType;
  /** The day it shows on: a past book-by date and an open sale are pulled forward to today. */
  date: string;
  overdue: boolean;
}

/** `label` is looked up in the current language each time it's read. */
const dueMeta = (type: DueType, color: string) => ({
  get label() {
    return t.itinerary.due.types[type];
  },
  color,
});
const DUE_META: Record<DueType, { readonly label: string; color: string }> = {
  "book-by": dueMeta("book-by", "var(--accent)"),
  opens: dueMeta("opens", "var(--positive)"),
  "on-sale": dueMeta("on-sale", "var(--rail)"),
};

/** The dated ones of what is still to book, as calendar marks. Undated ones (booked by their own day) are listed apart. */
export function dueDates(list: readonly ToBook[], today: string): DueItem[] {
  return list.flatMap((tb) => {
    if (!tb.due || tb.dueKind === "date") return [];
    const type: DueType = tb.dueKind === "deadline" ? "book-by" : tb.note === "onSale" ? "on-sale" : "opens";
    const past = tb.due < today;
    // One that opens before its book-by date is marked on both days, the opening day until it is over.
    const opening = (tb.entry.item as { booking_opens?: string }).booking_opens;
    const opensOn = type === "book-by" && opening && opening >= today ? opening : undefined;
    return [
      ...(opensOn ? [{ key: `opens:${tb.entry.id}`, targetId: tb.entry.id, type: "opens" as const, date: opensOn, overdue: false }] : []),
      { key: `${type}:${tb.entry.id}`, targetId: tb.entry.id, type, date: past ? today : tb.due, overdue: past && type === "book-by" },
    ];
  });
}

const ym = (iso: string) => iso.slice(0, 7);
const monthStart = (key: string) => `${key}-01`;
const shiftMonth = (key: string, n: number) => {
  const [y, m] = key.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};
/** Monday-first weekday index (0 = Mon). */
const dow = (iso: string) => (new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7;
const daysIn = (key: string) => {
  const [y, m] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

export interface DueCalendarProps {
  /** h2 when the calendar sits straight under the page title. */
  heading?: "h2" | "h3";
  items: DueItem[];
  today: string;
  /** Trip band (default: 8–21 Nov). */
  tripStart?: string;
  tripEnd?: string;
  /** Last selectable day (default: trip end). */
  last?: string;
  /** The selected day's rows (Bookings' own rows, with "I booked this"). */
  renderList: (items: DueItem[], date: string) => ReactNode;
  /** Shown under the day list. */
  footer?: ReactNode;
  /** List beside the grid on lg screens. */
  split?: boolean;
  className?: string;
}

export function DueCalendar({ items, today, tripStart = tripSettings().dates.start, tripEnd = tripSettings().dates.end, last = tripSettings().dates.end, renderList, footer, split, className, heading: Heading = "h3" }: DueCalendarProps) {
  const w = t.itinerary.calendar;
  const end = last < today ? today : last;
  const byDay = useMemo(() => {
    const m = new Map<string, DueItem[]>();
    for (const it of items) m.set(it.date, [...(m.get(it.date) ?? []), it]);
    return m;
  }, [items]);
  const firstWithItems = useMemo(() => [...byDay.keys()].filter((d) => d >= today && d <= end).sort()[0], [byDay, today, end]);

  const [picked, setPicked] = useState<string | null>(null);
  const selected = picked && picked >= today && picked <= end ? picked : (firstWithItems ?? today);
  const [month, setMonth] = useState<string | null>(null);
  const view = month ?? ym(selected);
  const minMonth = ym(today);
  const maxMonth = ym(end);

  const gridRef = useRef<HTMLDivElement>(null);
  const focusNext = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a month change (view) re-renders the grid; refocus the selected day after it, even if selected is unchanged
  useEffect(() => {
    if (!focusNext.current) return;
    focusNext.current = false;
    gridRef.current?.querySelector<HTMLButtonElement>(`[data-date="${selected}"]`)?.focus();
  }, [selected, view]);

  const select = (d: string, focus = false) => {
    if (d < today || d > end) return;
    focusNext.current = focus;
    setPicked(d);
    setMonth(ym(d));
  };
  const onKey = (e: KeyboardEvent) => {
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (e.key in step) {
      e.preventDefault();
      const d = addDays(selected, step[e.key]);
      select(d < today ? today : d > end ? end : d, true);
    } else if (e.key === "PageUp" || e.key === "PageDown") {
      e.preventDefault();
      const target = shiftMonth(view, e.key === "PageUp" ? -1 : 1);
      if (target < minMonth || target > maxMonth) return;
      const day = Math.min(Number(selected.slice(8)), daysIn(target));
      const d = `${target}-${String(day).padStart(2, "0")}`;
      select(d < today ? today : d > end ? end : d, true);
    }
  };

  // cells: leading blanks + each day of the month
  const start = monthStart(view);
  const lead = dow(start);
  const days = Array.from({ length: daysIn(view) }, (_, i) => addDays(start, i));
  const dayItems = byDay.get(selected) ?? [];
  const nextAfter = [...byDay.keys()].filter((d) => d > selected && d <= end).sort()[0];
  const types = useMemo(() => [...new Set(items.map((i) => i.type))], [items]);
  const [y, m] = view.split("-").map(Number);
  // roving tabindex: the selected day, or the first selectable day of the month on view
  const tabbable = ym(selected) === view ? selected : days.find((d) => d >= today && d <= end);

  return (
    <div className={clsx(split && "lg:grid lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] lg:gap-8", className)}>
      <div>
        <div className="flex items-center justify-between gap-2">
          <Heading className="font-display text-lg font-medium text-ink" aria-live="polite">
            {w.months[m - 1]} <span className="text-ink-3">{y}</span>
          </Heading>
          <div className="flex">
            <button type="button" className="btn btn-ghost size-11 rounded-full p-0" onClick={() => setMonth(shiftMonth(view, -1))} disabled={view <= minMonth} aria-label={w.prevMonth} title={w.prevMonth} {...iconOnly("previous")}>
              <ChevronLeft size={18} aria-hidden />
            </button>
            <button type="button" className="btn btn-ghost size-11 rounded-full p-0" onClick={() => setMonth(shiftMonth(view, 1))} disabled={view >= maxMonth} aria-label={w.nextMonth} title={w.nextMonth} {...iconOnly("next")}>
              <ChevronRight size={18} aria-hidden />
            </button>
          </div>
        </div>

        <div className="mt-1 grid grid-cols-7 text-center text-xs font-medium text-ink-3" aria-hidden>
          {w.week.map((wd) => (
            <span key={wd} className="py-1">
              {wd.slice(0, 1)}
              <span className="max-sm:hidden">{wd.slice(1, 2)}</span>
            </span>
          ))}
        </div>
        <div ref={gridRef} key={view} role="group" aria-label={`${w.months[m - 1]} ${y}`} onKeyDown={onKey} className="due-month grid grid-cols-7 gap-y-1">
          {Array.from({ length: lead }, (_, i) => (
            <span key={`b${i}`} aria-hidden />
          ))}
          {days.map((d) => {
            const its = byDay.get(d) ?? [];
            const trip = d >= tripStart && d <= tripEnd;
            const isToday = d === today;
            const isSel = d === selected;
            const past = d < today || d > end;
            const wd = dow(d);
            const dots = [...new Set(its.map((i) => i.type))].slice(0, 3);
            const overdue = its.some((i) => i.overdue);
            const label = [
              isToday ? w.todayDate(fmtDate(d)) : fmtDay(d),
              trip ? w.tripDay(dayNumber(d)) : "",
              its.length ? w.itemsDue(its.length, overdue) : w.nothingDue,
            ]
              .filter(Boolean)
              .join(", ");
            return (
              <div key={d} className="relative h-12">
                {trip && (
                  <span
                    aria-hidden
                    className={clsx(
                      "absolute inset-x-0 top-1 h-9 bg-accent-soft/70",
                      (d === tripStart || wd === 0) && "left-1 rounded-l-full",
                      (d === tripEnd || wd === 6) && "right-1 rounded-r-full",
                    )}
                  />
                )}
                {past ? (
                  <span className="relative flex h-12 flex-col items-center pt-1 text-sm text-ink-3 tabular-nums" aria-hidden>
                    <span className="grid size-9 place-items-center">{Number(d.slice(8))}</span>
                  </span>
                ) : (
                  <button
                    type="button"
                    data-date={d}
                    tabIndex={d === tabbable ? 0 : -1}
                    aria-pressed={isSel}
                    aria-current={isToday ? "date" : undefined}
                    aria-label={label}
                    onClick={() => select(d)}
                    className="group relative flex h-12 w-full flex-col items-center pt-1 outline-none"
                  >
                    <span
                      className={clsx(
                        "grid size-9 place-items-center rounded-full text-sm tabular-nums transition-colors duration-(--motion-fast) group-focus-visible:outline-2 group-focus-visible:outline-offset-1 group-focus-visible:outline-accent",
                        isSel ? "bg-ink font-semibold text-paper" : isToday ? "font-semibold text-accent ring-2 ring-accent ring-inset" : its.length ? "font-medium text-ink group-hover:bg-sunken" : "text-ink-2 group-hover:bg-sunken",
                      )}
                    >
                      {Number(d.slice(8))}
                    </span>
                    <span className="mt-0.5 flex h-1.5 items-center gap-0.5" aria-hidden>
                      {dots.map((type) => (
                        <span key={type} className="size-1.5 rounded-full" style={{ background: DUE_META[type].color }} />
                      ))}
                    </span>
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-ink-3" aria-label={w.legend}>
          {types.map((type) => (
            <li key={type} className="inline-flex items-center gap-1.5">
              <span className="size-2 rounded-full" style={{ background: DUE_META[type].color }} />
              {DUE_META[type].label}
            </li>
          ))}
          <li className="inline-flex items-center gap-1.5">
            <span className="h-2 w-3.5 rounded-full bg-accent-soft ring-1 ring-accent/25" />
            {w.trip}
          </li>
        </ul>
      </div>

      <div className="mt-4 lg:mt-0">
        <p role="status" className="sr-only">
          {selected === today ? t.itinerary.today : fmtDay(selected)}, {dayItems.length ? w.items(dayItems.length) : w.nothingDue}
        </p>
        <div className="flex items-baseline justify-between gap-2 border-b border-line pb-2">
          <Heading
            className="text-sm font-semibold text-ink"
            aria-label={`${selected === today ? t.itinerary.today : fmtDay(selected)}${selected === today ? `, ${fmtDate(today)}` : `, ${relDays(selected, today)}`}`}
          >
            {selected === today ? t.itinerary.today : fmtDay(selected)}
            <span className="ml-1.5 font-normal text-ink-3">{selected === today ? fmtDate(today) : relDays(selected, today)}</span>
          </Heading>
          {dayItems.length > 0 && <span className="text-xs text-ink-3">{w.items(dayItems.length)}</span>}
        </div>
        {dayItems.length === 0 ? (
          <div className="flex min-h-14 flex-wrap items-center justify-between gap-2 py-2 text-sm text-ink-3">
            {w.nothingThisDay}
            {nextAfter && (
              <button type="button" onClick={() => select(nextAfter)} className="btn btn-ghost btn-sm text-ink">
                {w.next(fmtDate(nextAfter))} <ChevronRight size={14} />
              </button>
            )}
          </div>
        ) : (
          <div className="pt-2">{renderList(dayItems, selected)}</div>
        )}
        {footer}
      </div>
    </div>
  );
}
