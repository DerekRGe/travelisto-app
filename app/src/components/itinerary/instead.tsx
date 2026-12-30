/**
 * "Didn't go" on a stop (roadmap E.5, switch `day-in-place`): it is marked at once, then the day asks "Did you go somewhere else instead?".
 *
 *   const didntGo = useDidntGo(date);  didntGo(view)   // any "Didn't go" (or, without the switch, Skip) button
 *   <InsteadHere view={v} date={date} />                // the question, under the stop it is about; nothing otherwise
 */
import { type FormEvent, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { fmtDistance } from "@/components/collab/ItemPicker";
import { t } from "@/i18n";
import { useCanEditDay } from "@/lib/day-plan";
import { useItemIndex } from "@/lib/items";
import { usePeople } from "@/lib/people";
import { distanceKm } from "@/shared/blocks";
import { addedStopKey } from "@/shared/stop-edits";
import { hhmm, idsOf, isAddedKind, made, useDayChange, useDayInPlace } from "./DayInPlace";
import { KIND_OF } from "./StopEdits";
import type { StopView } from "./Timeline";

const w = () => t.itinerary.inPlace;

/** The stop being asked about: one at a time, kept outside the components because the stop's card is drawn anew once it is marked. */
let asking: MissedStop | null = null;
const listeners = new Set<() => void>();
const ask = (m: MissedStop | null) => {
  asking = m;
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** Mark a stop as not visited, and ask where people went instead when this day can be changed. */
export function useDidntGo(date: string) {
  const people = usePeople();
  const inPlace = useDayInPlace();
  const can = useCanEditDay(date);
  return (v: StopView) => {
    const missed = missedOf(v);
    if (!missed.key) return;
    void people.setStopOutcome(missed.key, "skipped", { toast: inPlace ? w().markedDidntGo : t.people.done.skipped }).catch(() => {});
    // A place inside a block is one of many: the block's own places say where people went.
    ask(inPlace && can && !v.member && !v.block ? missed : null);
  };
}

/** The question under the stop it is about, while that stop is marked as not visited. */
export function InsteadHere({ view: v, date }: { view: StopView; date: string }) {
  const now = useSyncExternalStore(subscribe, () => asking, () => null);
  if (!now || now.key !== (v.detour?.key ?? v.key) || (v.detour?.outcome ?? v.outcome) !== "skipped") return null;
  return <InsteadForm stop={now} date={date} onClose={() => ask(null)} />;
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
 * "Did you go somewhere else instead?" (the maintainer's words, 2026-12-31: never assume they did). The answer takes the stop's time and is
 * marked Went; the stop itself stays, crossed out. One Undo puts both back.
 */
function InsteadForm({ stop, date, onClose }: { stop: MissedStop; date: string; onClose: () => void }) {
  const change = useDayChange();
  const index = useItemIndex();
  const people = usePeople();
  const [name, setName] = useState("");
  const box = useRef<HTMLFormElement>(null);
  useEffect(() => {
    // In braces: newer browsers give back a promise, and React would call it as this effect's clean-up.
    box.current?.scrollIntoView?.({ block: "nearest" });
  }, []);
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

  const went = (title: string, item?: { id: string; name_local?: string; kind: string }) => {
    const time = hhmm(stop.time);
    const end = hhmm(stop.end);
    const kind = item ? KIND_OF[item.kind] : isAddedKind(stop.kind) ? stop.kind : "free";
    const add = made({
      date,
      action: "add",
      title: title.slice(0, 120),
      kind,
      ...(item ? { item_id: item.id, ...(item.name_local ? { title_local: item.name_local.slice(0, 60) } : {}) } : {}),
      ...(time ? { time, ...(end > time ? { end_time: end } : {}) } : {}),
      ...(stop.group ? { stop_group: stop.group, stop_group_ids: stop.group_ids } : {}),
    });
    const other = addedStopKey(add);
    // Undo puts the first stop back to not marked, not to Didn't go: it takes back the whole answer.
    change({ edits: [add], marks: [{ stop_key: stop.key, outcome: "skipped" }, { stop_key: other, outcome: "done" }], before: [{ stop_key: stop.key, outcome: null }] }, w().wentInstead(title));
    onClose();
  };
  if (!people.isTraveler || people.readOnly) return null;
  return (
    <form
      ref={box}
      onSubmit={(ev: FormEvent) => {
        ev.preventDefault();
        if (name.trim()) went(name.trim());
      }}
      className="my-2 w-full rounded-2xl bg-accent-soft p-4"
    >
      <label className="block font-display text-xl leading-snug font-medium text-ink">
        {w().insteadTitle}
        <input className="field mt-2.5 min-h-11 font-sans text-base font-normal" value={name} maxLength={120} placeholder={w().insteadPlaceholder} autoComplete="off" onChange={(x) => setName(x.target.value)} />
      </label>
      {name.trim() ? (
        <button type="submit" className="btn btn-primary mt-2 min-h-11 w-full">
          {w().insteadAdd}
        </button>
      ) : (
        near.length > 0 && (
          <>
            <p className="mt-3 text-sm text-ink-2">{w().insteadNear}</p>
            <ul className="divide-y divide-accent/20">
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
        )
      )}
      <button type="button" className="btn btn-ghost mt-1 -ml-2 min-h-11" onClick={onClose}>
        {w().insteadNo}
      </button>
    </form>
  );
}
