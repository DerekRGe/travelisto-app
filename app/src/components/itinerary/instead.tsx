/**
 * "Didn't go" on a stop (roadmap E.5, switch `day-in-place`): a small dialog asks what happened: "We went somewhere else" or "Just skip it".
 *
 *   const [didntGo, question] = useDidntGo(date);   // any "Didn't go" (or, without the switch, Skip) button; draw `question` beside it
 *   const undo = useUndoDidntGo();                  // takes the whole answer back, whenever
 */
import { type FormEvent, type ReactNode, useId, useMemo, useState } from "react";
import { fmtDistance } from "@/components/collab/ItemPicker";
import { Dialog } from "@/components/Dialog";
import { t } from "@/i18n";
import { useCanEditDay } from "@/lib/day-plan";
import { type IndexedItem, useItemIndex } from "@/lib/items";
import { usePeople } from "@/lib/people";
import { distanceKm } from "@/shared/blocks";
import { type AddedStopKind, addedStopKey, keyDate } from "@/shared/stop-edits";
import { hhmm, idsOf, isAddedKind, made, useDayChange, useDayInPlace } from "./DayInPlace";
import { KindPicker } from "./KindPicker";
import { stopKindOf } from "./StopEdits";
import type { StopView } from "./Timeline";

const w = () => t.itinerary.inPlace;

/**
 * "Didn't go" on a stop: the button's action, and the question it opens. Nothing is stored until it is answered, so closing it changes
 * nothing. Where the day cannot be changed, and for a block of places or one of them (the block's own places say where people went), it
 * is marked at once.
 */
export function useDidntGo(date: string): [ask: (v: StopView) => void, question: ReactNode] {
  const people = usePeople();
  const inPlace = useDayInPlace();
  const can = useCanEditDay(date);
  const [stop, setStop] = useState<MissedStop | null>(null);
  const skip = (key: string) => void people.setStopOutcome(key, "skipped", { toast: inPlace ? w().markedDidntGo : t.people.done.skipped }).catch(() => {});
  const ask = (v: StopView) => {
    const missed = missedOf(v);
    if (!missed.key) return;
    if (inPlace && can && !v.member && !v.block) setStop(missed);
    else skip(missed.key);
  };
  return [ask, stop && <InsteadDialog stop={stop} date={date} onNo={() => skip(stop.key)} onClose={() => setStop(null)} />];
}

/**
 * Where people went instead of a stop marked Didn't go, while that is still a change of its own. The two are known by being stored in one
 * change (`POST /api/stops/changes`), which gives both marks one time.
 */
export function useInsteadOf() {
  const people = usePeople();
  return (key?: string): { id: string; key: string; name: string } | undefined => {
    const mark = key ? people.stopOutcomes?.get(key) : undefined;
    // A place inside a block (`memberKey`) is never swapped for somewhere else, so a stop marked at the same moment is not its answer.
    if (mark?.outcome !== "skipped" || key!.includes("#")) return undefined;
    for (const e of people.stopEdits ?? []) {
      if (e.action !== "add" || e.applied_at || e.date !== keyDate(key!)) continue;
      const other = addedStopKey(e);
      const went = people.stopOutcomes.get(other);
      if (went?.outcome === "done" && went.set_at === mark.set_at) return { id: e.id, key: other, name: people.stopEdits.filter((r) => r.action === "rename" && !r.same_name && r.stop_key === other).sort((a, b) => (a.set_at < b.set_at || (a.set_at === b.set_at && a.id < b.id) ? -1 : 1)).at(-1)?.title ?? e.title ?? "" };
    }
    return undefined;
  };
}

/** Undo of "Didn't go", at any time: the stop is unmarked, and the place people went to instead leaves the day with it. */
export function useUndoDidntGo() {
  const people = usePeople();
  const change = useDayChange();
  const insteadOf = useInsteadOf();
  return (key: string) => {
    const other = insteadOf(key);
    if (other) change({ undo: [other.id], marks: [{ stop_key: key, outcome: null }, { stop_key: other.key, outcome: null }] }, t.people.done.undecided);
    else void people.setStopOutcome(key, null, { toast: t.people.done.undecided }).catch(() => {});
  };
}

/** The stop that did not happen, as it was when it was marked. */
interface MissedStop {
  key: string;
  name: string;
  time?: string;
  end?: string;
  kind?: string;
  ref?: string;
  group?: string;
  group_ids?: string[];
}
const missedOf = (v: StopView): MissedStop => ({ key: v.detour?.key ?? v.key ?? "", name: v.name, time: v.stop.time, end: v.stop.end, kind: v.stop.kind, ref: v.stop.ref, group: v.stop.group, group_ids: idsOf(v.stop) });

const NEAR_KINDS = new Set(["restaurant", "experience", "place"]);
/** How far "near here" reaches, and how many are offered. */
const NEAR_KM = 5;
const NEAR_ROWS = 4;

/**
 * "Didn't go to <stop>", with two buttons that each say what happens (the maintainer, 2026-12-31). "Just skip it" marks the stop. "We went
 * somewhere else" asks where: that place takes the stop's time and is marked Went; the stop itself stays, crossed out. One Undo puts both back.
 */
function InsteadDialog({ stop, date, onNo, onClose }: { stop: MissedStop; date: string; onNo: () => void; onClose: () => void }) {
  const change = useDayChange();
  const index = useItemIndex();
  const id = useId();
  const [where, setWhere] = useState(false);
  const [name, setName] = useState("");
  // Most often the same sort of place; a word typed can be anything, so it is asked beside the name.
  const [kind, setKind] = useState<AddedStopKind>(isAddedKind(stop.kind) ? stop.kind : "free");
  const near = useMemo(() => {
    const here = stop.ref ? index.get(stop.ref) : undefined;
    if (here?.lat == null || here.lng == null) return [];
    const from = { lat: here.lat, lng: here.lng };
    const meal = stop.kind === "meal";
    return [...index.values()]
      .flatMap((i) => (NEAR_KINDS.has(i.kind) && i.id !== stop.ref && i.status !== "rejected" && i.lat != null && i.lng != null ? [{ item: i, km: distanceKm(from, { lat: i.lat, lng: i.lng }) }] : []))
      .filter((x) => x.km <= NEAR_KM)
      .sort((a, b) => Number((b.item.kind === "restaurant") === meal) - Number((a.item.kind === "restaurant") === meal) || a.km - b.km)
      .slice(0, NEAR_ROWS);
  }, [index, stop.ref, stop.kind]);

  const went = (title: string, item?: IndexedItem) => {
    const time = hhmm(stop.time);
    const end = hhmm(stop.end);
    const add = made({
      date,
      action: "add",
      title: title.slice(0, 120),
      kind: item ? stopKindOf(item) : kind,
      ...(item ? { item_id: item.id, ...(item.name_local ? { title_local: item.name_local.slice(0, 60) } : {}) } : {}),
      ...(time ? { time, ...(end > time ? { end_time: end } : {}) } : {}),
      ...(stop.group ? { stop_group: stop.group, stop_group_ids: stop.group_ids } : {}),
    });
    const other = addedStopKey(add);
    change({ edits: [add], marks: [{ stop_key: stop.key, outcome: "skipped" }, { stop_key: other, outcome: "done" }] }, w().wentInstead(title));
    onClose();
  };
  if (!where)
    return (
      <Dialog open onClose={onClose} title={w().insteadTitle(stop.name)}>
        <div className="grid gap-2.5 pb-1">
          <button type="button" className="btn btn-secondary min-h-12" onClick={() => setWhere(true)}>
            {w().insteadYes}
          </button>
          <button
            type="button"
            className="btn btn-secondary min-h-12"
            onClick={() => {
              onNo();
              onClose();
            }}
          >
            {w().insteadNo}
          </button>
        </div>
      </Dialog>
    );
  return (
    <Dialog
      open
      onClose={onClose}
      title={w().insteadWhere}
      dirty={!!name.trim()}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={() => setWhere(false)}>
            {t.common.back}
          </button>
          <button type="submit" form={id} className="btn btn-primary" disabled={!name.trim()}>
            {w().insteadAdd}
          </button>
        </>
      }
    >
      <form
        id={id}
        onSubmit={(ev: FormEvent) => {
          ev.preventDefault();
          if (name.trim()) went(name.trim());
        }}
      >
        <label className="block text-sm font-medium text-ink">
          {w().insteadName}
          {/* biome-ignore lint/a11y/noAutofocus: opened by "We went somewhere else", which asks for exactly this */}
          <input className="field mt-1.5 min-h-11" value={name} maxLength={120} autoFocus autoComplete="off" onChange={(x) => setName(x.target.value)} />
        </label>
        {name.trim() && (
          <div className="mt-4">
            <KindPicker value={kind} onChange={setKind} />
          </div>
        )}
        {near.length > 0 && !name.trim() && (
          <>
            <p className="mt-4 text-sm text-ink-2">{w().insteadNear}</p>
            <ul className="divide-y divide-line">
              {near.map(({ item, km }) => (
                <li key={item.id}>
                  <button type="button" onClick={() => went(item.name_en, item)} className="press flex min-h-11 w-full items-center justify-between gap-3 py-2 text-left text-copy text-ink hover:text-accent">
                    <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{item.name_en}</span>
                    <span className="shrink-0 text-meta tabular-nums text-ink-2">{fmtDistance(km)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </form>
    </Dialog>
  );
}
