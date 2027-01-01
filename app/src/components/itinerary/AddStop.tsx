/**
 * Add a stop to an editable day (C1; src/shared/stop-edits.ts): an item from our list, a typed name, or a shopping
 * block (src/shared/blocks.ts). From our list it is two taps: the list is open under the type chips and the search,
 * ordered by distance from the stop it follows, and tapping a row adds the stop at once, with its recommended length
 * when the place has one; the toast offers Change time next to Undo. A shop never becomes a timed stop: it joins the
 * day's nearest shopping block within a walk, else starts one (useAddShop, StopEdits.tsx). A block takes a start and an end (the free gap between its neighbours) and its shops,
 * picked one by one or as a walkable group near the day's other stops.
 *
 *   <AddStopDialog open onClose date city groups at={{ time, from, above, below, near }} blocks={dayBlocks} onChangeTime={setRetiming} />
 */
import clsx from "clsx";
import { tripSettings } from "@/shared/trip-settings";
import { Check } from "lucide-react";
import { type FormEvent, useId, useMemo, useState } from "react";
import { Dialog, DialogCancel, useDirtyForm } from "@/components/Dialog";
import { fmtDistance, ItemPicker } from "@/components/collab/ItemPicker";
import { Segmented } from "@/components/ui/Segmented";
import { t } from "@/i18n";
import { usePlannedOn } from "@/lib/day-plan";
import { type IndexedItem, useItemIndex } from "@/lib/items";
import { useStopPhoto } from "@/lib/own-photo";
import type { NewStopEdit } from "@/lib/stop-edit-writes";
import { useSwitch } from "@/lib/switches";
import { type DayBlockSpots, distanceKm, freeGap, type LatLng, nearbyFor } from "@/shared/blocks";
import { type AddedStopKind, addedStopKey, newStopEditId } from "@/shared/stop-edits";
import { blockName, shopGroups } from "./blockView";
import { endFor, HowLong, type Length } from "./HowLong";
import { StopNameFields } from "./StopFields";
import { StopPhotoField } from "./StopPhotoField";
import { recommendedFor, stopKindOf, type TimedStop, useAddShop, useEditWriter } from "./StopEdits";

const e = () => t.itinerary.edits;
const HHMM = /^\d{2}:\d{2}$/;

type Source = "plan" | "own" | "block";

/** Where in the day the new stop goes: a time between its neighbours, the place it follows, and the stops either side. */
export interface AddAt {
  time?: string;
  from?: LatLng;
  /** The stop above and the one below: a block's default range is the free gap between them. */
  above?: { time?: string; end?: string };
  below?: { time?: string };
  /** Where the day's other stops are: walkable groups of shops near them come first. */
  near?: LatLng[];
}


/** How many shops the block tab lists before a search. */
const SHOP_ROWS = 14;

export function AddStopDialog({
  open,
  onClose,
  date,
  city,
  groups = [],
  at,
  blocks = [],
  onChangeTime,
}: {
  open: boolean;
  onClose: () => void;
  date: string;
  city?: string;
  groups?: string[];
  at?: AddAt;
  /** The day's shopping blocks as planned now (dayBlocksOf): a shop goes into the nearest one within a walk. */
  blocks?: DayBlockSpots[];
  /** The toast's "Change time" after an add: open the time dialog for the stop just added. */
  onChangeTime?: (stop: TimedStop) => void;
}) {
  const send = useEditWriter();
  const addShop = useAddShop();
  const planned = usePlannedOn();
  const index = useItemIndex();
  const formId = useId();
  const pickId = useId();
  const [source, setSource] = useState<Source>("plan");
  const [title, setTitle] = useState("");
  const [zh, setZh] = useState("");
  const [kind, setKind] = useState<AddedStopKind>("sight");
  const [time, setTime] = useState(at?.time ?? "");
  const [planLen, setPlanLen] = useState<Length>({ kind: "rec" });
  const [ownLen, setOwnLen] = useState<Length>({ kind: "none" });
  const [note, setNote] = useState("");
  const inPlace = useSwitch("day-in-place");
  const addPhoto = useStopPhoto();
  const [photo, setPhoto] = useState<File>();
  const [group, setGroup] = useState<string>("");
  // the block tab
  const gap = useMemo(() => freeGap(at?.above, at?.below), [at?.above, at?.below]);
  const [bStart, setBStart] = useState(gap.start);
  const [bEnd, setBEnd] = useState(gap.end);
  const [bTitle, setBTitle] = useState(() => e().blockTitle);
  const [picked, setPicked] = useState<string[]>([]);
  const [anchor, setAnchor] = useState<string | undefined>();
  const [cluster, setCluster] = useState<number | null>(null);
  const dirty = useDirtyForm([source, title, zh, kind, note, group, photo?.name, picked.join(), bStart, bEnd]);
  const ready = !!title.trim();

  const base = () => ({ id: newStopEditId(), date, action: "add" as const, time: time || undefined, stop_group: group || undefined });
  /** The toast's "Change time" for the stop an edit adds. */
  const changeTime = (edit: NewStopEdit, name: string, recommended?: number) =>
    onChangeTime && { label: e().changeTime, onClick: () => onChangeTime({ key: addedStopKey(edit), name, time: edit.time ?? undefined, end: edit.end_time ?? undefined, recommended }) };

  /** A row of our list was tapped: the stop is added now (or the shop goes into the day's block). */
  const addItem = (item: IndexedItem) => {
    if (item.kind === "shop") {
      addShop(item, { date, blocks, above: at?.above, below: at?.below, group: group || undefined, onChangeTime });
      onClose();
      return;
    }
    const rec = recommendedFor(item);
    const end = time ? endFor(planLen, time, rec) : undefined;
    const edit: NewStopEdit = {
      ...base(),
      item_id: item.id,
      title: item.name_en.slice(0, 120),
      ...(item.name_local ? { title_local: item.name_local.slice(0, 60) } : {}),
      kind: stopKindOf(item),
      ...(end ? { end_time: end } : {}),
    };
    send.edit(edit, e().added, changeTime(edit, item.name_en, rec));
    onClose();
  };

  const ownEnd = time ? endFor(ownLen, time) : undefined;
  const blockOk = HHMM.test(bStart) && HHMM.test(bEnd) && bEnd > bStart && picked.length > 0;

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (source === "block") {
      if (!blockOk) return;
      const edit: NewStopEdit = {
        id: newStopEditId(),
        date,
        action: "add",
        time: bStart,
        end_time: bEnd,
        title: (bTitle.trim() || e().blockTitle).slice(0, 120),
        kind: "shopping",
        refs: picked,
        ...(anchor ? { item_id: anchor } : {}),
        ...(group ? { stop_group: group } : {}),
      };
      send.edit(edit, e().blockAdded);
      onClose();
      return;
    }
    if (source === "plan" || !ready) return;
    const edit: NewStopEdit = { ...base(), note: note.trim() || undefined, title: title.trim(), title_local: zh.trim() || undefined, kind, ...(ownEnd ? { end_time: ownEnd } : {}) };
    send.edit(edit, e().added, changeTime(edit, title.trim()));
    addPhoto(edit, photo);
    onClose();
  };

  // ---- the block tab: walkable groups near the day, then shops to tick
  const near = useMemo(() => at?.near ?? (at?.from ? [at.from] : []), [at?.near, at?.from]);
  const suggestions = useMemo(() => (source === "block" ? shopGroups(index, city, near) : []), [source, index, city, near]);
  const shopRows = useMemo((): { item: IndexedItem; km?: number }[] => {
    if (source !== "block") return [];
    const shops = [...index.values()].filter((i) => i.kind === "shop" && i.status !== "rejected" && (!city || i.city === city) && i.id !== anchor);
    const g = cluster != null ? suggestions[cluster] : undefined;
    let list: { item: IndexedItem; km?: number }[];
    if (g) list = [...g.members.map((item) => ({ item })), ...nearbyFor(shops, g.members)];
    else {
      const from = at?.from;
      list = shops
        .map((item) => ({ item, km: from && item.lat != null && item.lng != null ? distanceKm(from, { lat: item.lat, lng: item.lng }) : undefined }))
        .sort((a, b) => (a.km ?? 99) - (b.km ?? 99) || a.item.name_en.localeCompare(b.item.name_en))
        .slice(0, SHOP_ROWS);
    }
    // Ticked shops stay in the list whatever was picked after them.
    const seen = new Set(list.map((x) => x.item.id));
    const extra = picked.filter((id) => !seen.has(id)).flatMap((id): { item: IndexedItem; km?: number }[] => (index.get(id) ? [{ item: index.get(id)! }] : []));
    return [...extra, ...list];
  }, [source, index, city, anchor, cluster, suggestions, at?.from, picked]);
  const pickGroup = (i: number) => {
    const g = suggestions[i];
    setCluster(i);
    setPicked(g.members.map((m) => m.id));
    setAnchor(g.anchor?.id);
    setBTitle(e().blockArea(g.near ? e().near(blockName(g.name)) : blockName(g.name)));
  };
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  const timeField = (
    <label className="block text-sm font-medium text-ink">
      {e().timeLabel}
      <input type="time" className="field mt-1.5 min-h-11" value={time} onChange={(x) => setTime(x.target.value)} />
    </label>
  );
  const whoField = groups.length > 0 && (
    <div>
      <p className="mb-1.5 text-sm font-medium text-ink">{e().whoLabel}</p>
      <Segmented<string> label={e().whoLabel} value={group} onChange={setGroup} size="sm" options={[{ id: "", label: e().everyone }, ...groups.map((g) => ({ id: g, label: g }))]} />
      <p className="mt-1 text-xs text-ink-3">{e().splitNote}</p>
    </div>
  );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={e().addTitle}
      dirty={dirty.dirty}
      footer={
        <>
          <DialogCancel />
          {source === "own" && (
            <button type="submit" form={formId} className="btn btn-primary" disabled={!ready}>
              {e().save}
            </button>
          )}
          {source === "block" && (
            <button type="submit" form={formId} className="btn btn-primary" disabled={!blockOk}>
              {e().saveBlock}
            </button>
          )}
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="space-y-4">
        <Segmented<Source>
          label={e().addTitle}
          value={source}
          onChange={setSource}
          fill
          options={[
            { id: "plan", label: e().fromPlan },
            { id: "own", label: e().ownName },
            { id: "block", label: e().block },
          ]}
        />
        {source === "plan" && (
          <>
            {timeField}
            <HowLong value={planLen} onChange={setPlanLen} start={time} recommendedAny />
            {whoField}
            <div>
              <p id={pickId} className="mb-1.5 text-sm font-medium text-ink">
                {e().pickLabel}
              </p>
              <ItemPicker mode="stop" inline onChange={() => {}} onPick={addItem} city={city} date={date} from={at?.from} plannedOn={planned} labelledBy={pickId} />
              <p className="mt-1.5 text-xs text-ink-3">{e().pickHint}</p>
              <p className="mt-1 text-xs text-ink-3">{e().shopsGoInBlock}</p>
            </div>
          </>
        )}
        {source === "own" && (
          <>
            <StopNameFields title={title} onTitle={setTitle} zh={zh} onZh={setZh} kind={kind} onKind={setKind} />
            {inPlace && <StopPhotoField value={photo} onChange={setPhoto} />}
            {timeField}
            <HowLong value={ownLen} onChange={setOwnLen} start={time} />
            {whoField}
            <label className="block text-sm font-medium text-ink">
              {e().noteLabel}
              <input className="field mt-1.5 min-h-11" value={note} maxLength={300} onChange={(x) => setNote(x.target.value)} />
            </label>
          </>
        )}
        {source === "block" && (
          <>
            <p className="text-sm text-ink-2">{e().blockHint}</p>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-sm font-medium text-ink">
                {e().startLabel}
                <input type="time" required className="field mt-1.5 min-h-11" value={bStart} onChange={(x) => setBStart(x.target.value)} />
              </label>
              <label className="block text-sm font-medium text-ink">
                {e().endLabel}
                <input type="time" required className="field mt-1.5 min-h-11" value={bEnd} onChange={(x) => setBEnd(x.target.value)} />
              </label>
            </div>
            {HHMM.test(bStart) && HHMM.test(bEnd) && bEnd <= bStart && <p className="text-xs text-accent">{e().needEnd}</p>}
            {suggestions.length > 0 && (
              <div role="group" aria-label={e().suggestions}>
                <p className="text-sm font-medium text-ink">{e().suggestions}</p>
                <p className="mb-1.5 text-xs text-ink-3">{e().suggestionsHint}</p>
                <div className="flex flex-wrap gap-1.5">
                  {suggestions.map((g, i) => (
                    <button
                      key={g.anchor?.id ?? g.members[0].id}
                      type="button"
                      aria-pressed={cluster === i}
                      onClick={() => pickGroup(i)}
                      className={clsx("chip press min-w-0 max-w-full", cluster === i ? "border-ink bg-ink text-paper" : "bg-paper text-ink-2 hover:border-ink-3")}
                    >
                      <span className="truncate">{e().cluster(g.near ? e().nearStart(blockName(g.name)) : blockName(g.name), g.members.length)}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            <label className="block text-sm font-medium text-ink">
              {e().nameLabel}
              <input className="field mt-1.5 min-h-11" value={bTitle} maxLength={120} onChange={(x) => setBTitle(x.target.value)} />
            </label>
            <fieldset>
              <legend className="mb-1 text-sm font-medium text-ink">{cluster != null ? e().shopsLabel : e().nearbyShops}</legend>
              {shopRows.length === 0 ? (
                <p className="text-sm text-ink-3">{e().noShopsNear}</p>
              ) : (
                <ul className="divide-y divide-line">
                  {shopRows.map(({ item, km }) => {
                    const on = picked.includes(item.id);
                    return (
                      <li key={item.id}>
                        <label className="flex min-h-11 cursor-pointer items-center gap-3 py-1.5">
                          <input type="checkbox" className="sr-only" checked={on} onChange={() => toggle(item.id)} />
                          <span
                            className={clsx("grid size-6 shrink-0 place-items-center rounded-md border-2 transition-colors duration-(--motion-fast)", on ? "border-ink bg-ink text-paper" : "border-line-strong bg-card text-transparent")}
                            aria-hidden
                          >
                            <Check size={14} strokeWidth={3} />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium text-ink">{item.name_en}</span>
                            {item.name_local && (
                              <span lang={tripSettings().localScript?.lang} className="zh block truncate text-xs text-ink-3">
                                {item.name_local}
                              </span>
                            )}
                          </span>
                          {km !== undefined && <span className="shrink-0 text-xs tabular-nums text-ink-3">{fmtDistance(km)}</span>}
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
              {picked.length === 0 && <p className="mt-1 text-xs text-ink-3">{e().needShops}</p>}
            </fieldset>
            {whoField}
          </>
        )}
      </form>
    </Dialog>
  );
}
