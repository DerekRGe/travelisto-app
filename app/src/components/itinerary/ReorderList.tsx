/**
 * The Day page's stops in "Reorder" mode: one compact row per stop with a drag handle and earlier / later arrows.
 * Dragging works with a finger or a mouse (pointer events on the handle only, so the page still scrolls); the
 * other rows slide aside to show where the stop will land. Each drop calls `onMove(from, to)` right away, so the
 * new order is saved and everyone sees it (src/shared/stop-order.ts).
 *
 *   <ReorderList views={views} onMove={(from, to) => save(move(order, from, to))} actions={(v) => <StopChangeMenu view={v} date={date} />} />
 */
import clsx from "clsx";
import { Check, ChevronDown, ChevronUp, GripVertical } from "lucide-react";
import { Fragment, type ReactNode, useRef, useState } from "react";
import { Photo } from "@/components/Photo";
import { t } from "@/i18n";
import { iconOnly } from "@/components/ui/iconOnly";
import { stopIcon } from "./helpers";
import { AddHereButton } from "./StopEdits";
import { DidntGoWords, stopTone, type StopView } from "./Timeline";

/** `list` with the item at `from` moved to `to`. */
export function moved<T>(list: readonly T[], from: number, to: number): T[] {
  const out = [...list];
  const [x] = out.splice(from, 1);
  out.splice(to, 0, x);
  return out;
}

interface Drag {
  from: number;
  over: number;
  dy: number;
}

/** Dragging towards the top (under the pinned bars) or bottom of the screen scrolls the page by this much per move. */
const TOP_EDGE = 160;
const BOTTOM_EDGE = 110;
const STEP = 14;

export function ReorderList({ views, onMove, actions, onAdd, edit }: { views: StopView[]; /** Left out: the stops cannot be put in another order (a split day), so there is no handle. */ onMove?: (from: number, to: number) => void; /** Changing a day in place: draws the row from its words (tap for the form) and its menu, which has the moves in place of the arrows. */ edit?: (v: StopView, row: { words: ReactNode; up?: () => void; down?: () => void }) => ReactNode; /** Under each name (Edit day: the stop's "Change…" menu). */ actions?: (v: StopView, k: number) => ReactNode; /** Edit day: a "+" after each stop ("Add a stop here"); `after` is the stop it follows. */ onAdd?: (after: number) => void }) {
  const r = t.itinerary.day.reorder;
  const rows = useRef<(HTMLLIElement | null)[]>([]);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [said, setSaid] = useState("");
  // Measured when a drag starts, in page coordinates, so scrolling during the drag doesn't move the targets.
  const start = useRef<{ y: number; last: number; scroll: number; tops: number[]; heights: number[]; gap: number } | null>(null);

  const move = (from: number, to: number) => {
    if (!onMove || to < 0 || to >= views.length || to === from) return;
    onMove(from, to);
    setSaid(r.movedTo(views[from].name, to + 1, views.length));
  };

  const onDown = (k: number) => (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const rects = rows.current.map((el) => el?.getBoundingClientRect());
    const tops = rects.map((x) => (x?.top ?? 0) + window.scrollY);
    const heights = rects.map((x) => x?.height ?? 0);
    const gap = rects.length > 1 && rects[0] && rects[1] ? Math.max(0, rects[1].top - rects[0].bottom) : 0;
    start.current = { y: e.clientY, last: e.clientY, scroll: window.scrollY, tops, heights, gap };
    setDrag({ from: k, over: k, dy: 0 });
  };

  const onMoveEvent = (e: React.PointerEvent<HTMLButtonElement>) => {
    const s = start.current;
    if (!drag || !s) return;
    // Only in the direction of the drag, so starting near an edge doesn't scroll the stop away from the finger.
    if (e.clientY < TOP_EDGE && e.clientY < s.last) window.scrollBy(0, -STEP);
    else if (e.clientY > window.innerHeight - BOTTOM_EDGE && e.clientY > s.last) window.scrollBy(0, STEP);
    s.last = e.clientY;
    const dy = e.clientY - s.y + (window.scrollY - s.scroll);
    const centre = s.tops[drag.from] + s.heights[drag.from] / 2 + dy;
    let over = drag.from;
    s.tops.forEach((top, i) => {
      const mid = top + s.heights[i] / 2;
      if (i < drag.from && centre < mid) over = Math.min(over, i);
      if (i > drag.from && centre > mid) over = Math.max(over, i);
    });
    setDrag({ ...drag, over, dy });
  };

  const onUp = () => {
    const d = drag;
    setDrag(null);
    start.current = null;
    if (d && d.over !== d.from) move(d.from, d.over);
  };

  // While dragging, the rows between where the stop was and where it'll land slide over by its height.
  const shift = (i: number) => {
    const s = start.current;
    if (!drag || !s || i === drag.from) return 0;
    const h = s.heights[drag.from] + s.gap;
    if (drag.from < drag.over && i > drag.from && i <= drag.over) return -h;
    if (drag.over < drag.from && i >= drag.over && i < drag.from) return h;
    return 0;
  };

  return (
    <>
      <ol className="space-y-2" data-reorder>
        {views.map((v, k) => {
          const dragging = drag?.from === k;
          const n = drag ? (dragging ? drag.over : k + Math.sign(shift(k))) + 1 : k + 1;
          const Icon = stopIcon(v.stop.kind);
          return (
            <Fragment key={v.key ?? `${k}-${v.name}`}>
            <li
              data-stop-key={v.key}
              ref={(el) => {
                rows.current[k] = el;
              }}
              style={{ transform: `translateY(${dragging ? drag.dy : shift(k)}px)` }}
              className={clsx(
                "card relative flex items-center gap-2 pr-1.5 select-none",
                edit ? "py-1" : "py-1.5",
                onMove ? "pl-1" : "pl-3",
                dragging ? "z-10 border-accent/60 shadow-float" : drag && "transition-transform duration-(--motion-fast)",
                v.detour && "border-dashed",
              )}
            >
              {onMove && <button
                type="button"
                aria-label={r.handle(v.name)}
                title={r.handle(v.name)}
                {...iconOnly("move")}
                onPointerDown={onDown(k)}
                onPointerMove={onMoveEvent}
                onPointerUp={onUp}
                onPointerCancel={onUp}
                onKeyDown={(e) => {
                  if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
                  e.preventDefault();
                  move(k, e.key === "ArrowUp" ? k - 1 : k + 1);
                }}
                className={clsx("edit-in grid min-h-11 w-9 shrink-0 touch-none place-items-center rounded text-ink-3 hover:text-ink", dragging ? "cursor-grabbing" : "cursor-grab")}
              >
                <GripVertical size={18} aria-hidden />
              </button>}
              <span
                className={clsx(
                  "grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold tabular-nums",
                  v.detour ? "border-[1.5px] border-dashed border-accent bg-paper text-accent" : "bg-accent text-on-accent",
                )}
                aria-hidden
              >
                {n}
              </span>
              {edit ? (
                edit(v, { words: <RowWords view={v} />, ...(onMove && k > 0 ? { up: () => move(k, k - 1) } : {}), ...(onMove && k < views.length - 1 ? { down: () => move(k, k + 1) } : {}) })
              ) : (
              <>
              <Photo photo={v.photo} icon={Icon} tone={stopTone(v.stop.kind)} className="size-10 shrink-0 rounded-lg" />
              <span className="min-w-0 flex-1">
                {v.stop.time && <span className="block text-xs font-semibold tabular-nums text-ink-3">{v.stop.time}</span>}
                <span className="line-clamp-2 block text-sm leading-snug font-semibold text-ink">{v.name}</span>
                {actions && <span className="-ml-2 block">{actions(v, k)}</span>}
              </span>
              <span className="flex shrink-0 flex-col">
                <button type="button" onClick={() => move(k, k - 1)} disabled={k === 0} aria-label={r.up(v.name)} title={r.up(v.name)} {...iconOnly("move")} className="btn btn-ghost size-9 rounded-full p-0 disabled:opacity-30">
                  <ChevronUp size={16} aria-hidden />
                </button>
                <button type="button" onClick={() => move(k, k + 1)} disabled={k === views.length - 1} aria-label={r.down(v.name)} title={r.down(v.name)} {...iconOnly("move")} className="btn btn-ghost size-9 rounded-full p-0 disabled:opacity-30">
                  <ChevronDown size={16} aria-hidden />
                </button>
              </span>
              </>
              )}
            </li>
            {onAdd && (
              <li className={clsx("-my-0.5", drag && "invisible")}>
                <AddHereButton onClick={() => onAdd(k)} />
              </li>
            )}
            </Fragment>
          );
        })}
      </ol>
      <p className="sr-only" aria-live="polite">
        {said}
      </p>
    </>
  );
}

/** A stop on one short row: its time and name, and what it was marked. */
function RowWords({ view: v }: { view: StopView }) {
  const did = v.detour?.outcome ?? v.outcome;
  return (
    <>
      {v.stop.time && <span className="block text-xs font-semibold tabular-nums text-ink-3">{v.stop.end ? `${v.stop.time}–${v.stop.end}` : v.stop.time}</span>}
      <span className={clsx("line-clamp-2 block text-sm leading-snug font-semibold", did === "skipped" ? "text-ink-2 line-through decoration-ink-3/60" : "text-ink")}>
        {v.name}
        {did === "done" && <Check size={13} strokeWidth={2.5} className="ml-1 inline text-positive" aria-label={t.itinerary.day.detour.went} />}
      </span>
      {did === "skipped" && (
        <span className="block text-xs text-ink-3">
          <DidntGoWords view={v} />
        </span>
      )}
    </>
  );
}
