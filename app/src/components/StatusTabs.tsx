import clsx from "clsx";
import { m } from "motion/react";
import { useReducedMotion } from "@/lib/reduce-motion";
import { useId, useMemo } from "react";
import { useSearchParams } from "react-router";
import type { ItemStatus } from "@/shared/schema";
import { t } from "@/i18n";
import { BUCKETS, byStatus, isDecided, statusBucket, type StatusBucket } from "@/lib/items";

export interface TabDef<K extends string> {
  id: K;
  label: string;
}

/**
 * Segmented filter pills with counts and a springy indicator. Buttons with
 * aria-pressed (a filter, not a tablist). Empty tabs are hidden unless active.
 *
 * Four status buckets (Decided · Shortlisted · Suggested · Rejected), the default:
 *   const tabs = useStatusTabs(hotels);
 *   <StatusTabs value={tabs.tab} onChange={tabs.setTab} counts={tabs.counts} />
 *
 * Two lanes (Chosen · Options), rejected kept out of the tabs:
 *   const lanes = useLaneTabs(hotels);
 *   <StatusTabs tabs={LANE_TABS} value={lanes.lane} onChange={lanes.setLane} counts={lanes.counts} />
 *   {lanes.items.map(…)}
 *   <Disclosure title="Show rejected" count={lanes.rejected.length}>…</Disclosure>
 */
export function StatusTabs<K extends string = StatusBucket>({
  value,
  onChange,
  counts,
  tabs,
  hideEmpty = true,
  label = t.explore.filterByStatus,
  dense = false,
  fill = false,
  className,
}: {
  value: K;
  onChange: (b: K) => void;
  counts?: Partial<Record<K, number>>;
  /** defaults to the four status buckets */
  tabs?: readonly TabDef<K>[];
  hideEmpty?: boolean;
  label?: string;
  /** Tighter pills (a phone filter bar sharing the row with other buttons). */
  dense?: boolean;
  /** Share the row: each tab grows from its own width and never shrinks below its label. Labels too long for the row (Spanish at 360px) scroll sideways instead of being cut. */
  fill?: boolean;
  className?: string;
}) {
  const id = useId();
  const reduce = useReducedMotion();
  const all = (tabs ?? (BUCKETS as unknown as TabDef<K>[])).filter((b) => !hideEmpty || !counts || b.id === value || (counts[b.id] ?? 0) > 0);
  return (
    <div role="group" aria-label={label} className={clsx("scroll-x -mx-1 flex gap-1 px-1 py-0.5", className)}>
      {all.map((b) => {
        const active = b.id === value;
        const n = counts?.[b.id] ?? 0;
        return (
          <button
            key={b.id}
            aria-pressed={active}
            onClick={() => onChange(b.id)}
            className={clsx(
              "press hit relative flex h-10 items-center rounded-full text-sm font-medium transition-colors duration-(--motion-fast)",
              fill ? "shrink-0 grow justify-center gap-1 px-2 whitespace-nowrap sm:grow-0 sm:gap-1.5 sm:px-3.5" : "shrink-0",
              !fill && (dense ? "gap-1 px-3 sm:gap-1.5 sm:px-3.5" : "gap-1.5 px-3.5"),
              active ? "text-paper" : n === 0 ? "text-ink-3" : "text-ink-2 hover:text-ink",
            )}
          >
            {active && (
              <m.span
                layoutId={`status-tab-${id}`}
                className="absolute inset-0 rounded-full bg-ink"
                transition={reduce ? { duration: 0 } : { type: "spring", duration: 0.35, bounce: 0.18 }}
              />
            )}
            <span className="relative">{b.label}</span>
            {counts && (
              <span className={clsx("relative min-w-5 shrink-0 rounded-full px-1.5 text-center text-xs tabular-nums leading-5", active ? "bg-paper/20" : "bg-sunken text-ink-3")}>
                {n}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Filters items into status buckets. Default tab: first non-empty of
 * decided → shortlisted → suggested. Keeps selection in ?<param>= (default "tab").
 */
export function useStatusTabs<T extends { status: ItemStatus }>(items: T[], param = "tab") {
  const [params, setParams] = useSearchParams();
  const counts = useMemo(() => {
    const c: Record<StatusBucket, number> = { decided: 0, shortlisted: 0, suggested: 0, rejected: 0 };
    items.forEach((i) => c[statusBucket(i.status)]++);
    return c;
  }, [items]);
  const fromUrl = params.get(param) as StatusBucket | null;
  const fallback: StatusBucket = counts.decided ? "decided" : counts.shortlisted ? "shortlisted" : counts.suggested ? "suggested" : "decided";
  const tab: StatusBucket = fromUrl && fromUrl in counts ? fromUrl : fallback;
  const filtered = useMemo(() => items.filter((i) => statusBucket(i.status) === tab).sort(byStatus), [items, tab]);
  const setTab = (b: StatusBucket) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        n.set(param, b);
        return n;
      },
      { replace: true, preventScrollReset: true },
    );
  return { tab, setTab, counts, items: filtered };
}

// ------------------------------------------------------------------ lanes
/** The simplified two-lane model: Chosen (chosen/booked/confirmed) and Options (shortlisted/suggested). */
export type Lane = "chosen" | "options";
// Labels are getters so they follow the current language.
export const LANE_TABS: readonly TabDef<Lane>[] = [
  {
    id: "chosen",
    get label() {
      return t.explore.lanes.chosen;
    },
  },
  {
    id: "options",
    get label() {
      return t.explore.lanes.options;
    },
  },
];
/** Lane for a status; rejected sits outside the lanes. */
export const laneOf = (s: ItemStatus): Lane | "rejected" => (s === "rejected" ? "rejected" : isDecided(s) ? "chosen" : "options");

/** Split once, sorted by status (chosen before booked…, shortlisted before suggested). For pages that show both lanes at once. */
export function splitLanes<T extends { status: ItemStatus }>(items: T[]) {
  const out = { chosen: [] as T[], options: [] as T[], rejected: [] as T[] };
  [...items].sort(byStatus).forEach((i) => out[laneOf(i.status)].push(i));
  return out;
}

/**
 * Two-lane filter kept in ?<param>= (default "lane"). Default lane: Chosen if
 * anything is chosen, else Options. `rejected` is returned separately.
 */
export function useLaneTabs<T extends { status: ItemStatus }>(items: T[], param = "lane") {
  const [params, setParams] = useSearchParams();
  const split = useMemo(() => splitLanes(items), [items]);
  const counts: Record<Lane, number> = { chosen: split.chosen.length, options: split.options.length };
  const fromUrl = params.get(param);
  const lane: Lane = fromUrl === "chosen" || fromUrl === "options" ? fromUrl : counts.chosen ? "chosen" : "options";
  const setLane = (l: Lane) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        n.set(param, l);
        return n;
      },
      { replace: true, preventScrollReset: true },
    );
  return { lane, setLane, counts, items: split[lane], chosen: split.chosen, options: split.options, rejected: split.rejected };
}
