/**
 * A block on the Day page's timeline (src/shared/blocks.ts): one card for an afternoon of shopping (or a food street).
 * Its head reads "13:00–18:00 · Shopping" over the block's name and opens the block's own sheet; under a hairline its
 * places are quiet rows in a walking order, with no times and no numbers: name, 中文, how far from the row above, and a
 * Went tick of their own. Tapping a row opens that place's sheet. "Also nearby" lists researched places within a short
 * walk that aren't in it, each with "Add to block" while the day can be changed.
 *
 *   <BlockCard view={v} n={3} selected={false} onOpen={() => …} onOpenPlace={(i) => …} canTick />
 */
import clsx from "clsx";
import { tripSettings } from "@/shared/trip-settings";
import { Check, ChevronRight, Plus } from "lucide-react";
import { fmtDistance } from "@/components/collab/ItemPicker";
import { t } from "@/i18n";
import { useCanEditDay } from "@/lib/day-plan";
import { usePeople } from "@/lib/people";
import { keyDate } from "@/shared/stop-edits";
import { blockName, NEARBY_ROWS, timeRange } from "./blockView";
import { stopIcon } from "./helpers";
import { EditedLine, useBlockMember } from "./StopEdits";
import type { StopView } from "./Timeline";
import { useMarkStop } from "./went";

export function BlockCard({
  view: v,
  n,
  selected,
  onOpen,
  onOpenPlace,
  mark,
  canTick,
}: {
  view: StopView;
  n?: number;
  selected: boolean;
  onOpen: () => void;
  onOpenPlace: (i: number) => void;
  mark?: "now" | "next";
  /** Went ticks on the places (today and past trip days, travelers only). */
  canTick: boolean;
}) {
  const people = usePeople();
  const markStop = useMarkStop();
  const member = useBlockMember();
  const date = v.key ? keyDate(v.key) : "";
  const canEdit = useCanEditDay(date);
  const b = v.block!;
  const Icon = stopIcon(v.stop.kind);
  // The kind, unless the name already says it ("Shopping · Anfu Road area").
  const kindWord = v.stop.kind && (t.itinerary.day.stopKinds[v.stop.kind] ?? v.stop.kind);
  const kind = kindWord && !v.name.toLowerCase().startsWith(kindWord.toLowerCase()) ? kindWord : undefined;
  const range = timeRange(v.stop);
  const done = v.outcome === "done";
  const tick = canTick && people.isTraveler && !people.readOnly;
  // The street or area, without a bracketed note ("Jellycat staircase (LOOKNOW & FLOW)" reads "Jellycat staircase").
  const anchorName = b.anchor && blockName(b.anchor.name_en);
  const nearby = b.nearby.slice(0, NEARBY_ROWS);
  return (
    <div className="flex items-start gap-1">
      {/* number on the rail (matches the map pins) */}
      <span className="flex w-11 shrink-0 justify-center pt-3">
        <span
          className={clsx("relative grid size-6 place-items-center rounded-full bg-accent text-xs font-semibold tabular-nums text-on-accent", mark === "now" && "ring-2 ring-accent/30 ring-offset-2 ring-offset-paper")}
          aria-hidden
        >
          {n ?? ""}
        </span>
      </span>
      <section aria-label={v.name} className={clsx("card min-w-0 flex-1 overflow-hidden", done && "bg-transparent shadow-none", selected && "border-accent/60 shadow-float")}>
        <button type="button" onClick={onOpen} aria-haspopup="dialog" className="press group flex w-full items-center gap-3 px-3 py-2.5 text-left">
          <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-sunken text-ink-2" aria-hidden>
            <Icon size={18} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="sr-only">{t.itinerary.blocks.label}: </span>
            <span className="block text-meta font-semibold tabular-nums text-ink-2">
              {mark && (
                <span className="mr-1.5 inline-flex items-center gap-1 font-bold text-accent">
                  <span className="size-1.5 rounded-full bg-accent" aria-hidden />
                  {t.itinerary.day.marks[mark]}
                  <span aria-hidden> ·</span>
                </span>
              )}
              {range}
              {kind && <span className="font-normal text-ink-3"> · {kind}</span>}
              {done && (
                <span className="ml-1.5 inline-flex items-center gap-0.5 font-semibold text-positive">
                  · <Check size={12} strokeWidth={2.5} aria-hidden /> {t.itinerary.day.detour.went}
                </span>
              )}
            </span>
            <span className={clsx("mt-0.5 line-clamp-2 block text-copy leading-snug", mark ? "font-bold" : "font-semibold", done ? "text-ink-2" : "text-ink")}>{v.name}</span>
            <span className="mt-0.5 block text-xs text-ink-3">{t.itinerary.blocks.places(b.rows.length)}</span>
            <EditedLine view={v} className="mt-0.5" />
          </span>
          <ChevronRight size={16} className="shrink-0 text-ink-3 transition-transform duration-(--motion-fast) group-hover:translate-x-0.5" aria-hidden />
        </button>
        {b.rows.length === 0 ? (
          <p className="border-t border-line px-3 py-2.5 text-sm text-ink-3">{t.itinerary.blocks.noPlaces}</p>
        ) : (
          <ul className="border-t border-line">
            {b.rows.map((r, i) => {
              const name = r.item?.name_en ?? r.id;
              const went = r.outcome === "done";
              const skipped = r.outcome === "skipped";
              // On foot, in minutes (streets add ~30% to the straight line, 4.5 km/h: lib/geo estimateTravel).
              const min = r.km !== undefined && r.km >= 0.05 ? Math.max(2, Math.round(((r.km * 1.3) / 4.5) * 60)) : undefined;
              const dist = min === undefined ? undefined : r.fromAnchor && anchorName ? t.itinerary.blocks.fromName(min, anchorName) : t.itinerary.blocks.walkMin(min);
              return (
                <li key={r.id} className={clsx("flex items-center gap-1 pr-1", i > 0 && "border-t border-line/70")}>
                  <button type="button" onClick={() => onOpenPlace(i)} aria-haspopup="dialog" aria-label={t.itinerary.blocks.openName(name)} className="press flex min-h-12 min-w-0 flex-1 items-center gap-2 py-2 pl-3 text-left">
                    <span className="min-w-0 flex-1">
                      <span className={clsx("block truncate text-sm font-medium", skipped ? "text-ink-3 line-through decoration-ink-3/60" : went ? "text-ink-2" : "text-ink")}>{name}</span>
                      {(r.item?.name_local || dist) && (
                        <span className="block truncate text-xs text-ink-3">
                          {r.item?.name_local && (
                            <span lang={tripSettings().localScript?.lang} className="zh">
                              {r.item.name_local}
                            </span>
                          )}
                          {r.item?.name_local && dist && " · "}
                          {dist}
                        </span>
                      )}
                    </span>
                  </button>
                  {tick && !skipped && (
                    <button
                      type="button"
                      aria-pressed={went}
                      aria-label={went ? t.itinerary.day.undoWent(name) : t.itinerary.day.detour.wentTo(name)}
                      title={t.itinerary.day.detour.went}
                      onClick={() => markStop({ key: r.key, date, time: v.stop.time }, went ? null : "done")}
                      className="press group/went grid size-11 shrink-0 place-items-center rounded-full"
                    >
                      <span
                        className={clsx(
                          "grid size-7 place-items-center rounded-full border-2 transition-colors duration-(--motion-fast)",
                          went ? "border-positive bg-positive text-on-accent" : "border-line-strong bg-card text-ink-3 group-hover/went:border-positive group-hover/went:text-positive",
                        )}
                      >
                        <Check size={14} strokeWidth={2.5} aria-hidden />
                      </span>
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {nearby.length > 0 && v.key && (
          <div className="border-t border-line px-3 pt-2 pb-1">
            <h4 className="subhead">{t.itinerary.blocks.alsoNearby}</h4>
            <ul>
              {nearby.map(({ item, km }) => (
                <li key={item.id} className="flex min-h-11 items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-sm text-ink-2">
                    {item.name_en}
                    <span className="text-xs text-ink-3"> · {fmtDistance(km)}</span>
                  </span>
                  {canEdit && (
                    <button type="button" onClick={() => member(date, v.key!, item.id, "in")} aria-label={t.itinerary.blocks.addNameToBlock(item.name_en)} className="btn btn-ghost btn-sm -mr-2 shrink-0">
                      <Plus size={14} aria-hidden className="text-accent" /> {t.itinerary.blocks.addToBlock}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
    </div>
  );
}
