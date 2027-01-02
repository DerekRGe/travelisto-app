/**
 * Changing the days' stops at once (C1; src/shared/stop-edits.ts): the days the group rule allows (Settings → Group
 * rules): today and tomorrow (any day to the last one while the trip is under way), or any trip day from today on. Self-contained pieces the Day page, its timeline and the stop sheet
 * place where they like:
 *
 *   <StopChangeMenu view={v} date={date} />                  // "Change…": Skip · Change time · Move · Note for us · Optional · Drop
 *   <PutBack view={v} date={date} />                         // on a dropped or moved-away stop
 *   <EditedLine view={v} />                                  // "Added by Blair", "Dropped by Casey"
 *   <RetimeStop stop={{ key, name, time, end }} date onClose />  // "Change time" from a toast, for a stop just added
 *   <AddHereButton onClick={…} />                            // the "+" between stops: "Add a stop here"
 *   <DayEditNote date={date} />                              // why a later day goes to the group instead
 *   const member = useBlockMember(); member(date, blockKey, itemId, "in")   // a place into a block, or "out"
 *
 * The add dialog is ./AddStop.tsx. Every change goes through the write queue (lib/stop-edit-writes.ts): shown at once,
 * kept offline, Undo in the toast. Nothing renders for family, in a preview, or on a day outside the edit window.
 */
import clsx from "clsx";
import { MoreHorizontal, PencilLine, Plus, SkipForward, Undo2 } from "lucide-react";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { Link, useNavigate } from "react-router";
import { editHref } from "@/lib/plan-links";
import { Dialog, DialogCancel } from "@/components/Dialog";
import { RowMenu, type RowMenuItem } from "@/components/ui/RowMenu";
import { t } from "@/i18n";
import { useToday } from "@/lib/clock";
import { useContent } from "@/lib/content";
import { fmtDay } from "@/lib/dates";
import { useCanEditDay } from "@/lib/day-plan";
import { usePastDays } from "@/lib/past-days";
import { useGroupRules } from "@/lib/group-rules";
import { useSwitch } from "@/lib/switches";
import { type IndexedItem, useItemIndex } from "@/lib/items";
import { usePeople } from "@/lib/people";
import { type NewStopEdit, stopEditRevertWrite, stopEditWrite } from "@/lib/stop-edit-writes";
import { type AreaSpot, type DayBlockSpots, placeShop } from "@/shared/blocks";
import { durationMinutes } from "@/shared/duration";
import type { Shop } from "@/shared/schema";
import { type AddedStopKind, addDays, addedStopKey, editableNow, isOptionalStop, keyDate, keepsName, lastChange, moveTargets, newStopEditId, type StopEdit } from "@/shared/stop-edits";
import { endFor, HowLong, initialLength, type Length } from "./HowLong";
import { StopNameFields } from "./StopFields";
import { EditStopDialog, useDayInPlace } from "./DayInPlace";
import { useDidntGo, useUndoDidntGo } from "./instead";
import { isGhost, type StopView } from "./Timeline";
import { tripReadOnly } from "@/shared/api";

const e = () => t.itinerary.edits;
/** The kinds of shop row a block is named after. */
const AREA_KINDS = new Set(["street", "market", "mall"]);
/** "today" / "tomorrow", or the day's name further out, for a date in the edit window. */
const dayWord = (date: string, today: string) => (date === today ? e().today : date === addDays(today, 1) ? e().tomorrow : fmtDay(date));

/** Send one edit (or an Undo) through the write queue. `also`: a second button on the toast ("Change time"). */
function useEditWriter() {
  const people = usePeople();
  return {
    /** Resolves with whether the change was taken (or waits on this phone): a refused one has said so itself. */
    edit: (edit: NewStopEdit, toast: string, also?: { label: string; onClick: () => void }): Promise<boolean> => people.write(stopEditWrite, { edit }, { toast, ...(also ? { toastAlso: also } : {}) }).then(() => true, () => false),
    revert: (id: string) => void people.write(stopEditRevertWrite, { id }, { toast: e().undone }).catch(() => {}),
  };
}

/** A place's usual visit length in minutes, from its row's `duration` (src/shared/duration.ts). A shop has none: it goes into a shopping block. */
export const recommendedFor = (item?: IndexedItem) => (item?.kind === "shop" ? undefined : durationMinutes((item?.item as { duration?: string } | undefined)?.duration));

/** What the time dialog needs about a stop: its key, name, times, whether it's a block, and its place's usual length. */
export interface TimedStop {
  key: string;
  name: string;
  time?: string;
  end?: string;
  block?: boolean;
  recommended?: number;
}

/** "Change time" for a stop that isn't on screen as a card any more: the toast after an add. Sends the retime itself. */
export function RetimeStop({ stop, date, onClose }: { stop: TimedStop; date: string; onClose: () => void }) {
  const send = useEditWriter();
  return (
    <TimeDialog
      stop={stop}
      onClose={onClose}
      onSave={(time, end) => {
        onClose();
        send.edit({ id: newStopEditId(), date, action: "retime", stop_key: stop.key, time, end_time: end }, e().retimed);
      }}
    />
  );
}

/** Take a place out of a block, or put one in (one edit per place; the latest wins). */
export function useBlockMember() {
  const send = useEditWriter();
  return (date: string, blockKey: string, itemId: string, member: "in" | "out", toast?: string) =>
    send.edit({ id: newStopEditId(), date, action: "block", stop_key: blockKey, item_id: itemId, member }, toast ?? (member === "in" ? t.itinerary.blocks.added : t.itinerary.blocks.removed));
}

/**
 * Adding a shop (or a shopping street or area) to a day: it never becomes a timed stop of its own. It joins the day's
 * nearest shopping block within a walk, else starts a new one over the free gap around `above` and `below` (placeShop,
 * src/shared/blocks.ts). The toast says which, with Undo, and for a new block Change time.
 *
 *   const addShop = useAddShop();
 *   addShop(item, { date, blocks: dayBlocksOf(plan.stops, lookup), above, below, group, onChangeTime })
 */
export function useAddShop() {
  const send = useEditWriter();
  const index = useItemIndex();
  return (
    item: IndexedItem,
    o: { date: string; blocks: DayBlockSpots[]; above?: { time?: string; end?: string }; below?: { time?: string }; group?: string; onChangeTime?: (stop: TimedStop) => void },
  ) => {
    const areas: AreaSpot[] = [...index.values()].filter((i) => i.kind === "shop" && i.status !== "rejected" && i.city === item.city && AREA_KINDS.has((i.item as Shop | undefined)?.kind ?? "")).map((i) => ({ id: i.id, lat: i.lat, lng: i.lng, name: i.name_en }));
    const place = placeShop({ id: item.id, lat: item.lat, lng: item.lng, name: item.name_en, isArea: AREA_KINDS.has((item.item as Shop | undefined)?.kind ?? "") }, o.blocks, { above: o.above, below: o.below, areas });
    if (place.kind === "join") {
      send.edit({ id: newStopEditId(), date: o.date, action: "block", stop_key: place.blockKey, item_id: item.id, member: "in" }, e().shopJoined);
      return;
    }
    const title = e().blockArea(place.area?.name ?? item.name_en).slice(0, 120);
    const edit: NewStopEdit = {
      id: newStopEditId(),
      date: o.date,
      action: "add",
      time: place.start,
      end_time: place.end,
      title,
      kind: "shopping",
      refs: [item.id],
      ...(place.area && !place.area.self ? { item_id: place.area.id } : {}),
      ...(o.group ? { stop_group: o.group } : {}),
    };
    const stop: TimedStop = { key: addedStopKey(edit), name: title, time: place.start, end: place.end, block: true };
    send.edit(edit, e().shopStarted(`${place.start}–${place.end}`), o.onChangeTime && { label: e().changeTime, onClick: () => o.onChangeTime!(stop) });
  };
}

/** The ghost's or the last change's edit, which Undo reverts. */
function undoable(v: StopView): StopEdit | undefined {
  const p = v.plan;
  if (!p) return undefined;
  if (p.dropped) return p.dropped;
  if (p.movedOut) return p.movedOut;
  const last = lastChange(p)?.edit;
  return last && !last.applied_at ? last : undefined;
}

/**
 * "Added by Blair" / "Changed by Alex" / "Dropped by Casey": who changed the stop last. Nothing for an untouched stop. A stop added in
 * the app says so with a small mark whatever happened to it since ("+ Added by Blair · Changed by Alex"), so it can be told from the
 * plan's own stops at a glance (#131 follow-up); it becomes one of them once its day is folded into the plan.
 */
export function EditedLine({ view: v, className }: { view: StopView; className?: string }) {
  const today = useToday();
  const people = usePeople();
  const p = v.plan;
  const last = p && lastChange(p);
  const added = p?.added && !p.added.applied_at ? p.added : undefined;
  if (!last && !added) return null;
  const review = [p?.added, p?.movedIn].find((x) => x?.review_changeset)?.review_changeset;
  const later = last && last.action !== "add" ? lastText(last, p!, today, [...(p!.added ? [p!.added] : []), ...(people.stopEdits ?? [])]) : undefined;
  if (added)
    return (
      <span className={clsx("block text-meta text-ink-2", className)}>
        <span className="inline-flex items-center gap-1 font-medium">
          <Plus size={13} strokeWidth={2.5} className="text-accent" aria-hidden />
          {e().addedBy(added.set_by)}
        </span>
        {later && <span className="text-ink-3"> · {later}</span>}
        {review && <ReviewLine id={review} />}
      </span>
    );
  return (
    <span className={clsx("block text-xs text-ink-3", className)}>
      {later}
      {review && <ReviewLine id={review} />}
    </span>
  );
}

/** The words for one change, as EditedLine shows it. */
function lastText(last: NonNullable<ReturnType<typeof lastChange>>, p: NonNullable<StopView["plan"]>, today: string, edits: readonly StopEdit[]): string {
  const who = last.edit.set_by;
  return last.action === "drop"
      ? e().droppedBy(who)
      : last.action === "add"
        ? e().addedBy(who)
        : last.action === "move"
          ? p.movedOut
            ? e().movedBy(who, last.edit.to_date && editableNow(last.edit.to_date, today, "near") ? dayWord(last.edit.to_date, today) : fmtDay(last.edit.to_date ?? ""))
            : e().movedInBy(who)
          : last.action === "optional"
            ? last.edit.optional
              ? e().optionalBy(who)
              : e().notOptionalBy(who)
            : last.action === "rename" && !keepsName(last.edit, edits)
              ? e().renamedBy(who)
              : e().changedBy(who);
}

/** Under a stop that triage asked the group about (it was put on a day far ahead and didn't fit): a quiet link to the proposal while it's open. */
function ReviewLine({ id }: { id: string }) {
  const { data } = useContent();
  const open = data?.changesets?.find((c) => c.id === id);
  if (!open || open.accepted_on) return null;
  return (
    <span className="block">
      {e().reviewAsked}{" "}
      <Link to={`/approvals#${id}`} className="hit underline decoration-line-strong underline-offset-2 hover:text-ink">
        {e().reviewLink}
      </Link>
    </span>
  );
}

/** The "+" between two stops (and after the last one): "Add a stop here". Opens the add dialog for that place in the day. */
export function AddHereButton({ onClick, className }: { onClick: () => void; className?: string }) {
  return (
    <button type="button" onClick={onClick} aria-label={e().addHere} title={e().addHere} className={clsx("flex min-h-9 w-full items-center gap-2 text-ink-3 hover:text-ink", className)}>
      <span className="h-px flex-1 bg-line" aria-hidden />
      <span className="grid size-8 shrink-0 place-items-center rounded-full border border-line-strong bg-paper">
        <Plus size={14} aria-hidden />
      </span>
      <span className="h-px flex-1 bg-line" aria-hidden />
    </button>
  );
}

/** A stop that's costly to lose: booked (or a ticket reported), priced in the plan, or added by someone else. */
function dropRisk(v: StopView, bookings: number, me: string | null): "booked" | "cost" | "added" | undefined {
  if (v.booking?.state === "booked" || bookings > 0) return "booked";
  const it = v.ref?.item as Record<string, unknown> | undefined;
  const priced = ["price_local_pp", "price_local", "est_local_night", "cost_local"].some((f) => {
    const x = it?.[f];
    return (typeof x === "number" && x > 0) || (typeof x === "string" && x.trim() !== "" && !/^(0|free)\b/i.test(x.trim()));
  });
  if (priced) return "cost";
  const by = v.plan?.added?.set_by;
  if (by && by !== me) return "added";
  return undefined;
}

/**
 * Everything you can change about one stop, behind one "Change…" button (post-trip UX U3): Skip, Change time, Move to
 * the day before or after (inside the edit window), Note for us, Drop, and Undo of the last change. Each takes effect
 * for everyone at once with Undo in the toast. Dropping a booked, priced or someone else's stop asks first. A dropped
 * or moved-away stop gets "Put back" instead (<PutBack />).
 */
export function StopChangeMenu({ view: v, date, className, noSkip = false, row }: { view: StopView; date: string; className?: string; /** "Didn't go" is already beside it. */ noSkip?: boolean; /** Edit day's list, changing a day in place: the stop's words are the way to its form, and one small menu holds the rest. */ row?: { words: ReactNode; up?: () => void; down?: () => void } }) {
  const inPlace = useDayInPlace();
  const [didntGo, question] = useDidntGo(date);
  const undoDidntGo = useUndoDidntGo();
  const [open, setOpen] = useState(false);
  const people = usePeople();
  const today = useToday();
  const can = useCanEditDay(date);
  const rules = useGroupRules();
  const scope = rules.stop_edits;
  const past = usePastDays();
  const send = useEditWriter();
  const [timing, setTiming] = useState(false);
  const [noting, setNoting] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const renameOn = useSwitch("stop-rename");
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState<"booked" | "cost" | "added" | null>(null);
  const member = useBlockMember();
  const markKey = v.detour?.key ?? v.key;
  const did = v.detour?.outcome ?? v.outcome;
  const canSkip = !!markKey && !isGhost(v) && people.isTraveler && !people.readOnly && !tripReadOnly(people.me) && date <= today && !did;
  const editable = can && !!v.key && !isGhost(v);
  const canUndoSkip = inPlace && did === "skipped" && !!markKey && !isGhost(v) && people.isTraveler && !people.readOnly && !tripReadOnly(people.me);
  // Edit day's row always has its words, whatever can be changed about it.
  const words = row && <span className="min-w-0 flex-1">{row.words}</span>;
  if (!canSkip && !editable && !canUndoSkip) return words ?? null;
  const skip: RowMenuItem = { id: "skip", label: inPlace ? t.itinerary.inPlace.didntGo : t.itinerary.day.detour.skip, onSelect: () => didntGo(v) };
  // A place inside a block: Skip, or take it out of the block. Its time is the block's.
  if (v.member) {
    const m = v.member;
    const own: RowMenuItem[] = [
      ...(canSkip ? [skip] : []),
      ...(canUndoSkip ? [{ id: "undo-skip", label: t.itinerary.inPlace.undoDidntGo, onSelect: () => undoDidntGo(markKey!) }] : []),
      ...(can ? [{ id: "out", label: t.itinerary.blocks.removeName(v.name), onSelect: () => member(date, m.blockKey, m.itemId, "out") }] : []),
    ];
    if (!own.length) return words ?? null;
    return (
      <>
      {question}
      {words}
      <RowMenu
        label={e().changeName(v.name)}
        trigger={
          <>
            <PencilLine size={14} aria-hidden /> {e().change}
          </>
        }
        buttonClassName="btn btn-ghost btn-sm min-h-11"
        className={className}
        items={own}
      />
      </>
    );
  }
  const key = v.key ?? "";
  const p = v.plan;
  const targets = moveTargets(date, today, scope, past);
  // A detour (optional) or part of the day: the latest edit wins, and it shows on the timeline at once.
  const optional = isOptionalStop(v.stop);
  const undo = undoable(v);
  const move = (to: string) => {
    // Back to the day it came from: undo the move rather than stacking another.
    if (p?.movedIn && keyDate(key) === to) send.revert(p.movedIn.id);
    else send.edit({ id: newStopEditId(), date, action: "move", stop_key: key, to_date: to }, e().moved(dayWord(to, today)));
  };
  const drop = () => {
    // A stop added in the app just goes: Undo of the add.
    if (p?.added && keyDate(key) === date && !p.movedIn) send.revert(p.added.id);
    else send.edit({ id: newStopEditId(), date, action: "drop", stop_key: key }, e().dropped);
  };
  const askDrop = () => {
    const risk = dropRisk(v, v.ref ? people.bookingsFor(v.ref.id).length : 0, people.myName);
    if (risk) setConfirm(risk);
    else drop();
  };
  // Only a stop added in the app (not a block, not one already in the day file) can be renamed.
  const added = p?.added;
  const canRename = renameOn && !!added && !added.refs && !added.applied_at && key === addedStopKey(added) && !p?.movedIn;
  // A stop of the plan itself changes in the plan: its day's form in Edit plan (its name and place belong to the plan's rows, not to a
  // quick change). For the trip's owners and travelers, as the editor is; the stop's key names the day file it is in.
  const canEditInPlan = renameOn && !added && people.isTraveler && !people.readOnly;
  const items: RowMenuItem[] = [
    ...(canSkip ? [skip] : []),
    ...(editable
      ? [
          { id: "time", label: e().time, onSelect: () => setTiming(true) },
          ...targets.map((to) => ({ id: `move-${to}`, label: e().moveTo(dayWord(to, today)), onSelect: () => move(to) })),
          { id: "note", label: e().noteForUs, onSelect: () => setNoting(true) },
          ...(canRename ? [{ id: "rename", label: e().rename, onSelect: () => setRenaming(true) }] : []),
          {
            id: "optional",
            label: optional ? e().makeNotOptional : e().makeOptional,
            onSelect: () => send.edit({ id: newStopEditId(), date, action: "optional", stop_key: key, optional: !optional }, optional ? e().madeNotOptional : e().madeOptional),
          },
          { id: "drop", label: e().drop, onSelect: askDrop },
          ...(undo && undo.action !== "add" ? [{ id: "undo", label: e().undoLast, onSelect: () => send.revert(undo.id) }] : []),
          ...(canEditInPlan ? [{ id: "edit-plan", label: e().editInPlan, onSelect: () => navigate(editHref("days", keyDate(key))) }] : []),
        ]
      : []),
  ];
  return (
    <>
      {question}
      {row ? (
        <>
          {editable ? <button type="button" onClick={() => setOpen(true)} className="press group/edit flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left">
            <span className="min-w-0 flex-1">
              <span className="sr-only">{t.itinerary.inPlace.edit} </span>
              {row.words}
            </span>
            <PencilLine size={14} className="edit-in shrink-0 text-ink-3 group-hover/edit:text-ink" aria-hidden />
          </button> : words}
          <RowMenu
            label={t.itinerary.inPlace.moreFor(v.name)}
            trigger={<MoreHorizontal size={18} aria-hidden />}
            className="size-11"
            items={[
              ...(canSkip ? [skip] : []),
              ...(canUndoSkip ? [{ id: "undo-skip", label: t.itinerary.inPlace.undoDidntGo, onSelect: () => undoDidntGo(markKey!) }] : []),
              ...(row.up ? [{ id: "up", label: t.itinerary.inPlace.moveUp, onSelect: row.up }] : []),
              ...(row.down ? [{ id: "down", label: t.itinerary.inPlace.moveDown, onSelect: row.down }] : []),
              ...(editable ? [{ id: "drop", label: t.itinerary.inPlace.takeOff, onSelect: askDrop }] : []),
            ]}
          />
        </>
      ) : inPlace && (editable || canUndoSkip) ? (
        // Changing a day in place: one form for the whole stop instead of a menu of small ones.
        <span className={clsx("flex flex-wrap items-center gap-1", className)}>
          {canSkip && !noSkip && (
            <button type="button" className="btn btn-ghost btn-sm min-h-11" onClick={() => didntGo(v)} aria-label={t.itinerary.inPlace.didntGoTo(v.name)}>
              <SkipForward size={14} aria-hidden /> {t.itinerary.inPlace.didntGo}
            </button>
          )}
          {canUndoSkip && !noSkip && (
            <button type="button" className="btn btn-ghost btn-sm min-h-11" onClick={() => undoDidntGo(markKey!)}>
              <Undo2 size={14} aria-hidden /> {t.itinerary.inPlace.undoDidntGo}
            </button>
          )}
          {editable && (
            <button type="button" className="btn btn-ghost btn-sm min-h-11" onClick={() => setOpen(true)} aria-label={t.itinerary.inPlace.editName(v.name)}>
              <PencilLine size={14} aria-hidden /> {t.itinerary.inPlace.edit}
            </button>
          )}
        </span>
      ) : (
        <RowMenu
          label={e().changeName(v.name)}
          trigger={
            <>
              <PencilLine size={14} aria-hidden /> {e().change}
            </>
          }
          buttonClassName="btn btn-ghost btn-sm min-h-11"
          className={className}
          items={items}
        />
      )}
      {open && <EditStopDialog view={v} date={date} onClose={() => setOpen(false)} onDrop={askDrop} />}
      {timing && (
        <TimeDialog
          stop={{ key, name: v.name, time: v.stop.time, end: v.stop.end, block: !!v.block, recommended: recommendedFor(v.ref) }}
          onClose={() => setTiming(false)}
          onSave={(time, end) => {
            setTiming(false);
            send.edit({ id: newStopEditId(), date, action: "retime", stop_key: key, time, end_time: end }, e().retimed);
          }}
        />
      )}
      {renaming && added && (
        <RenameDialog
          added={added}
          renamed={p?.renamed}
          onClose={() => setRenaming(false)}
          onSave={(edit) => {
            setRenaming(false);
            send.edit({ id: newStopEditId(), date, action: "rename", stop_key: key, ...edit }, edit.same_name ? t.itinerary.inPlace.stopSaved : e().renamedToast);
          }}
        />
      )}
      {noting && (
        <NoteDialog
          name={v.name}
          note={p?.noted?.note ?? ""}
          onClose={() => setNoting(false)}
          onSave={(note) => {
            setNoting(false);
            send.edit({ id: newStopEditId(), date, action: "note", stop_key: key, note }, e().noted);
          }}
        />
      )}
      {confirm && (
        <Dialog
          open
          onClose={() => setConfirm(null)}
          title={confirm === "booked" ? e().dropBookedTitle : e().dropTitle(v.name)}
          footer={
            <>
              <button type="button" className="btn btn-ghost" onClick={() => setConfirm(null)}>
                {e().keep}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setConfirm(null);
                  drop();
                }}
              >
                {e().dropForEveryone}
              </button>
            </>
          }
        >
          <p className="text-sm text-ink-2">
            {confirm === "booked" ? e().dropBookedBody(v.name) : confirm === "cost" ? e().dropCostBody : e().dropAddedBody(v.plan?.added?.set_by ?? "")} {e().dropFamily}
          </p>
        </Dialog>
      )}
    </>
  );
}

/** On a dropped or moved-away stop of an editable day: "Put back", which reverts that change for everyone. */
export function PutBack({ view: v, date, className }: { view: StopView; date: string; className?: string }) {
  const can = useCanEditDay(date);
  const send = useEditWriter();
  const undo = undoable(v);
  if (!can || !isGhost(v) || !undo) return null;
  return (
    <button type="button" className={clsx("btn btn-secondary btn-sm min-h-11", className)} onClick={() => send.revert(undo.id)} aria-label={e().putBackName(v.name)}>
      <Undo2 size={14} aria-hidden /> {e().putBack}
    </button>
  );
}

/** The stop's name, local name, kind and "Where" as the add dialog has them, starting from what the add and its latest rename say. */
function RenameDialog({ added, renamed, onClose, onSave }: { added: StopEdit; renamed?: StopEdit; onClose: () => void; onSave: (edit: Pick<NewStopEdit, "title" | "title_local" | "same_name" | "kind" | "address">) => void }) {
  // As it was when this opened: the page reads other people's changes meanwhile, and a field left alone is not one this person changed.
  const [now] = useState(() => ({ ...added, ...Object.fromEntries(Object.entries(renamed ?? {}).filter(([k, v]) => ["title", "title_local", "kind", "address"].includes(k) && v != null)) }) as StopEdit);
  const [title, setTitle] = useState(now.title ?? "");
  const [zh, setZh] = useState(now.title_local ?? "");
  const [kind, setKind] = useState<AddedStopKind>(now.kind ?? "free");
  const [address, setAddress] = useState(now.address ?? "");
  // A place from our list keeps its own address: "Where" is for a typed-in stop or an event.
  const typedPlace = !added.item_id || !!added.address;
  const id = useId();
  const ok = !!title.trim();
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    // Only the kind or "Where" that was changed, and whether the name was: someone else may have changed the rest since this opened. "" takes away a local name or "Where" it had.
    const cleared = (v: string, had?: string | null) => v.trim() || (had ? "" : undefined);
    if (ok) onSave({ title: title.trim(), title_local: cleared(zh, now.title_local), same_name: title.trim() === (now.title ?? "") && zh.trim() === (now.title_local ?? ""), ...(kind !== (now.kind ?? "free") ? { kind } : {}), ...(typedPlace && address.trim() !== (now.address ?? "") ? { address: cleared(address, now.address) } : {}) });
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={e().renameTitle(now.title ?? "")}
      footer={
        <>
          <DialogCancel />
          <button type="submit" form={id} className="btn btn-primary" disabled={!ok}>
            {e().saveRename}
          </button>
        </>
      }
    >
      <form id={id} onSubmit={submit} className="space-y-4">
        <StopNameFields title={title} onTitle={setTitle} zh={zh} onZh={setZh} kind={kind} onKind={setKind} {...(typedPlace ? { where: address, onWhere: setAddress } : {})} />
      </form>
    </Dialog>
  );
}

function NoteDialog({ name, note, onClose, onSave }: { name: string; note: string; onClose: () => void; onSave: (note: string) => void }) {
  const [value, setValue] = useState(note);
  const id = useId();
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (value.trim()) onSave(value.trim());
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={e().noteTitle(name)}
      footer={
        <>
          <DialogCancel />
          <button type="submit" form={id} className="btn btn-primary" disabled={!value.trim()}>
            {e().saveNote}
          </button>
        </>
      }
    >
      <form id={id} onSubmit={submit}>
        <label className="block text-sm font-medium text-ink">
          {e().noteForUs}
          <input className="field mt-1.5 min-h-11" value={value} maxLength={300} onChange={(x) => setValue(x.target.value)} autoComplete="off" />
        </label>
        <p className="mt-1.5 text-xs text-ink-3">{e().noteForUsHint}</p>
      </form>
    </Dialog>
  );
}

/**
 * A stop's start and how long it takes ("Change time"). The end is sent with the start: an "HH:MM", or "" for no set
 * end. A block keeps a start and an end, both needed.
 */
function TimeDialog({ stop, onClose, onSave }: { stop: TimedStop; onClose: () => void; onSave: (time: string, end: string) => void }) {
  const [value, setValue] = useState(HHMM.test(stop.time ?? "") ? stop.time! : "");
  const [len, setLen] = useState<Length>(() => initialLength(stop.time, stop.end, stop.recommended, stop.block));
  const id = useId();
  const end = endFor(len, value, stop.recommended);
  const endOk = end === "" ? !stop.block : !!end && end > value;
  const ok = HHMM.test(value) && endOk;
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (ok) onSave(value, end ?? "");
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={e().timeTitle(stop.name)}
      footer={
        <>
          <DialogCancel />
          <button type="submit" form={id} className="btn btn-primary" disabled={!ok}>
            {e().saveTime}
          </button>
        </>
      }
    >
      <form id={id} onSubmit={submit} className="space-y-4">
        <label className="block text-sm font-medium text-ink">
          {stop.block ? e().startLabel : e().newTime}
          <input type="time" required className="field mt-1.5 min-h-11" value={value} onChange={(x) => setValue(x.target.value)} />
        </label>
        <HowLong value={len} onChange={setLen} start={value} recommended={stop.recommended} required={stop.block} />
        {HHMM.test(value) && end && !endOk && <p className="text-xs text-accent">{e().needEnd}</p>}
      </form>
    </Dialog>
  );
}

const HHMM = /^\d{2}:\d{2}$/;

/** What kind of stop an item of our list makes. */
export function stopKindOf({ kind, item }: Pick<IndexedItem, "kind" | "item">): AddedStopKind {
  if (kind === "restaurant") return "meal";
  if (kind === "shop") return "shopping";
  if (kind === "hotel") return "hotel";
  if (kind === "place" || kind === "destination") return "sight";
  if (kind !== "experience") return "free";
  const what = (item as { kind?: string }).kind;
  return what === "sight" || what === "show" ? what : "activity";
}

/** Under a day's stops: why a later day's changes go to the group rather than straight in, or that past days are locked. Nothing for a day that can be changed. */
export function DayEditNote({ date, className }: { date: string; className?: string }) {
  const today = useToday();
  const people = usePeople();
  const { stop_edits: scope } = useGroupRules();
  const open = useSwitch("past-days-open");
  const past = usePastDays();
  if (!people.isTraveler || editableNow(date, today, scope, past) || (date < today && !open)) return null;
  return <p className={clsx("text-xs text-ink-3", className)}>{date < today ? e().pastLocked : e().laterDays}</p>;
}

/** The writer, for a page that needs to revert an edit itself (a ghost's Undo on the timeline). */
export { useEditWriter };
