/**
 * Changing a day on the day itself (roadmap E.4 to E.6, switch `day-in-place`; docs/development/architecture.md section 6). No separate form
 * and no publish ("Didn't go" is in ./instead.tsx): each Save is one change for everyone, with one Undo (dayChangeWrite, lib/stop-edit-writes.ts).
 *
 *   <DayWordsForm date title summary focus onClose />   // the day's title and summary, open in their place
 *   <EditStopDialog view={v} date onClose onDrop />     // everything about one stop: name, times, note, and the rest under More
 *   <QuickAddStop date time onList />                   // a new stop: a name is enough
 *   <DayHistory date name />                            // who changed what and when, and putting one change back
 */
import clsx from "clsx";
import { ChevronDown, Plus } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useEffect, useId, useMemo, useState } from "react";
import { Dialog, DialogCancel, useDirtyForm } from "@/components/Dialog";
import { Segmented } from "@/components/ui/Segmented";
import { locale, t } from "@/i18n";
import { useToday } from "@/lib/clock";
import { fmtDay } from "@/lib/dates";
import { zonedDate } from "@/lib/family-time";
import { useGroupRules } from "@/lib/group-rules";
import { usePastDays } from "@/lib/past-days";
import { usePeople } from "@/lib/people";
import { api } from "@/lib/people-api";
import { type DayChange, dayChangeWrite, type NewStopEdit } from "@/lib/stop-edit-writes";
import { useSwitch } from "@/lib/switches";
import { useTripDays } from "@/lib/trip";
import { ADDED_STOP_KINDS, type AddedStopKind, addedStopKey, editableNow, isOptionalStop, keyDate, newStopEditId, notesOf, STOP_TIME, type StopEdit } from "@/shared/stop-edits";
import { withoutOptionalMark } from "@/shared/stops";
import { tripSettings } from "@/shared/trip-settings";
import type { StopView } from "./Timeline";

const w = () => t.itinerary.inPlace;
const LABEL = "block text-sm font-medium text-ink";
const FIELD = "field mt-1.5 min-h-11";

export const useDayInPlace = () => useSwitch("day-in-place");

/** Send one change (or one Undo) through the write queue: shown at once, kept offline, one Undo in the toast. */
export function useDayChange() {
  const people = usePeople();
  return (change: DayChange, toast: string) => void people.write(dayChangeWrite, change, { toast }).catch(() => {});
}

/** Who a stop is for, as account ids (lib/plan-people.ts puts them beside the names); none is everyone. */
export const idsOf = (s: { group?: string }): string[] => (s.group ? [...((s as { group_ids?: readonly string[] }).group_ids ?? [])] : []);

export const made = (e: Omit<NewStopEdit, "id">): NewStopEdit => ({ id: newStopEditId(), ...e });

// ---------------------------------------------------------------- the day's own words

export function DayWordsForm({ date, title, summary, focus, onClose }: { date: string; title: string; summary: string; focus: "title" | "summary"; onClose: () => void }) {
  const change = useDayChange();
  const [name, setName] = useState(title);
  const [line, setLine] = useState(summary);
  // A day keeps a title once it has one.
  const ok = !!name.trim() || !title;
  const submit = (ev?: FormEvent) => {
    ev?.preventDefault();
    if (!ok) return;
    const edits: NewStopEdit[] = [
      ...(name.trim() !== title ? [made({ date, action: "day_title", title: name.trim() })] : []),
      ...(line.trim() !== summary ? [made({ date, action: "day_summary", summary: line.trim() })] : []),
    ];
    if (edits.length) change({ edits }, w().daySaved);
    onClose();
  };
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key === "Escape") onClose();
    // One line, not a letter: Enter saves in both.
    if (ev.key === "Enter" && !ev.nativeEvent.isComposing) {
      ev.preventDefault();
      submit();
    }
  };
  return (
    <form onSubmit={submit} onKeyDown={(ev) => (ev.target as HTMLElement).tagName !== "BUTTON" && onKey(ev)} className="mb-4 max-w-xl space-y-3">
      <label className={LABEL}>
        {w().dayTitle}
        {/* biome-ignore lint/a11y/noAutofocus: opened by a tap on these very words */}
        <input className={FIELD} value={name} maxLength={120} required={!!title} autoFocus={focus === "title"} autoComplete="off" onChange={(x) => setName(x.target.value)} />
      </label>
      <label className={LABEL}>
        {w().daySummary}
        {/* biome-ignore lint/a11y/noAutofocus: opened by a tap on these very words */}
        <textarea className={clsx(FIELD, "resize-y")} rows={2} value={line} maxLength={300} autoFocus={focus === "summary"} onChange={(x) => setLine(x.target.value)} />
      </label>
      <div className="flex items-center gap-2">
        <button type="submit" className="btn btn-primary min-h-11" disabled={!ok}>
          {w().save}
        </button>
        <button type="button" className="btn btn-ghost min-h-11" onClick={onClose}>
          {w().cancel}
        </button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- one stop

export const hhmm = (s?: string | null) => (s && STOP_TIME.test(s) ? s : "");
export const isAddedKind = (k?: string): k is AddedStopKind => (ADDED_STOP_KINDS as readonly string[]).includes(k ?? "");

/** Everything about one stop, planned or added. Only what changed is sent, as one change. */
export function EditStopDialog({ view: v, date, onClose, onDrop }: { view: StopView; date: string; onClose: () => void; /** "Take off the day": asks first where that loses something. */ onDrop: () => void }) {
  const people = usePeople();
  const change = useDayChange();
  const today = useToday();
  const rules = useGroupRules();
  const past = usePastDays();
  const days = useTripDays();
  const id = useId();
  const key = v.key!;
  const p = v.plan!;
  // A stop added in the app and not yet in the plan also has a local name and, when typed, an address.
  const added = p.added && !p.added.applied_at ? p.added : undefined;
  const renamed = p.renamed;
  const was = useMemo(
    () => ({
      name: added ? (renamed?.title ?? added.title ?? "") : withoutOptionalMark(v.stop.title),
      local: added ? (renamed?.title_local ?? added.title_local ?? "") : "",
      where: added ? (renamed?.address ?? added.address ?? "") : "",
      start: hhmm(v.stop.time),
      end: hhmm(v.stop.end),
      note: notesOf(p),
      travel: p.travelKept ? (v.stop.travel ?? "") : "",
      optional: isOptionalStop(v.stop),
      kind: v.stop.kind,
      who: idsOf(v.stop),
      day: date,
    }),
    [added, renamed, v, p, date],
  );
  const [f, setF] = useState(was);
  const [more, setMore] = useState(false);
  const set = <K extends keyof typeof f>(k: K, value: (typeof f)[K]) => setF((x) => ({ ...x, [k]: value }));
  const dirty = useDirtyForm([JSON.stringify(f)]);
  const block = !!v.block;
  const typed = !!added && !added.refs && (!added.item_id || !!added.address);
  const travelers = people.roster.filter((r): r is { id: string; name: string } => !!r.id);
  const open = days.map((d) => d.date).filter((d) => d === date || editableNow(d, today, rules.stop_edits, past));
  const canKind = !v.ref && !block && v.stop.kind !== "transport" && v.stop.kind !== "hotel";
  const timeOk = block ? !!f.start && f.end > f.start : !f.end || (!!f.start && f.end > f.start);
  const ok = !!f.name.trim() && timeOk;

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (!ok) return;
    const edits: NewStopEdit[] = [];
    const undo: string[] = [];
    const put = (e: Omit<NewStopEdit, "id" | "date">) => edits.push(made({ date, stop_key: key, ...e }));
    if (f.name.trim() !== was.name || f.local.trim() !== was.local || f.where.trim() !== was.where || f.kind !== was.kind)
      // The latest name counts as a whole, so it says everything the stop has; "" takes a local name or an address away.
      put({ action: "rename", title: f.name.trim(), ...(isAddedKind(f.kind) ? { kind: f.kind } : {}), ...(added ? { title_local: f.local.trim() } : {}), ...(typed && (f.where.trim() || was.where) ? { address: f.where.trim() } : {}) });
    if (f.start !== was.start || f.end !== was.end) put({ action: "retime", time: f.start, end_time: f.start ? f.end : "" });
    if (f.note.trim() !== was.note) put({ action: "notes", note: f.note.trim() });
    if (f.travel.trim() !== was.travel) put({ action: "travel", travel: f.travel.trim() });
    if (f.optional !== was.optional) put({ action: "optional", optional: f.optional });
    if ([...f.who].sort().join() !== [...was.who].sort().join()) put({ action: "people", stop_group: travelers.filter((r) => f.who.includes(r.id)).map((r) => r.name).join(", "), stop_group_ids: f.who });
    if (f.day !== date) {
      // Back to the day it came from: undo the move rather than stacking another.
      if (p.movedIn && !p.movedIn.applied_at && keyDate(key) === f.day) undo.push(p.movedIn.id);
      else put({ action: "move", to_date: f.day });
    }
    if (edits.length || undo.length) change({ edits, undo }, w().stopSaved);
    onClose();
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={w().editStop}
      dirty={dirty.dirty}
      footer={
        <>
          <DialogCancel />
          <button type="submit" form={id} className="btn btn-primary" disabled={!ok}>
            {w().save}
          </button>
        </>
      }
    >
      <form id={id} onSubmit={submit} className="space-y-4">
        <label className={LABEL}>
          {w().name}
          <input className={FIELD} value={f.name} maxLength={120} required autoComplete="off" onChange={(x) => set("name", x.target.value)} />
        </label>
        <div>
          <div className="grid grid-cols-2 gap-3">
            <label className={LABEL}>
              {w().starts}
              <input type="time" className={FIELD} value={f.start} required={block} onChange={(x) => set("start", x.target.value)} />
            </label>
            <label className={LABEL}>
              {w().ends}
              <input type="time" className={FIELD} value={f.end} required={block} onChange={(x) => set("end", x.target.value)} />
            </label>
          </div>
          {/* A time in words ("evening") cannot be shown in a clock field: it stays unless a time is picked. */}
          {v.stop.time && !was.start && !f.start && <p className="mt-1.5 text-meta text-ink-3">{w().timeInWords(v.stop.time)}</p>}
          {!timeOk && (
            <p role="alert" className="mt-1.5 text-meta text-danger">
              {block && !(f.start && f.end) ? w().blockNeedsBoth : !f.start ? w().endNeedsStart : t.itinerary.edits.needEnd}
            </p>
          )}
        </div>
        <label className={LABEL}>
          {w().note}
          <textarea className={clsx(FIELD, "resize-y")} rows={2} value={f.note} maxLength={1000} onChange={(x) => set("note", x.target.value)} />
          <span className="mt-1 block text-meta font-normal text-ink-3">{t.itinerary.edits.noteForUsHint}</span>
        </label>
        {!more ? (
          <button type="button" className="btn btn-ghost -ml-4 min-h-11 text-left whitespace-normal" aria-expanded={false} onClick={() => setMore(true)}>
            <ChevronDown size={16} className="shrink-0" aria-hidden /> {travelers.length > 1 ? w().more : w().moreAlone}
          </button>
        ) : (
          <>
            <label className={LABEL}>
              {w().travel}
              <input className={FIELD} value={f.travel} maxLength={500} placeholder={w().travelPlaceholder} autoComplete="off" onChange={(x) => set("travel", x.target.value)} />
            </label>
            {open.length > 1 && (
              <label className={LABEL}>
                {w().day}
                <select className={FIELD} value={f.day} onChange={(x) => set("day", x.target.value)}>
                  {open.map((d) => (
                    <option key={d} value={d}>
                      {fmtDay(d)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {travelers.length > 1 && (
              <fieldset>
                <legend className="text-sm font-medium text-ink">{w().who}</legend>
                <p className="text-meta text-ink-3">{w().whoHint}</p>
                <div className="mt-1 flex flex-wrap gap-x-5">
                  {travelers.map((r) => (
                    <label key={r.id} className="flex min-h-11 items-center gap-2 text-copy text-ink">
                      <input type="checkbox" className="size-5" checked={f.who.includes(r.id)} onChange={(x) => set("who", x.target.checked ? [...f.who, r.id] : f.who.filter((i) => i !== r.id))} />
                      {r.name}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            {canKind && (
              <div>
                <p className="mb-1.5 text-sm font-medium text-ink">{t.itinerary.edits.kindLabel}</p>
                <Segmented<AddedStopKind> label={t.itinerary.edits.kindLabel} value={(isAddedKind(f.kind) ? f.kind : "") as AddedStopKind} onChange={(k) => set("kind", k)} options={ADDED_STOP_KINDS.map((k) => ({ id: k, label: t.itinerary.edits.kinds[k] }))} />
              </div>
            )}
            {typed && (
              <>
                <label className={LABEL}>
                  {t.capture.event.where}
                  <input className={FIELD} value={f.where} maxLength={200} autoComplete="off" onChange={(x) => set("where", x.target.value)} />
                </label>
                <label className={LABEL}>
                  {t.itinerary.edits.zhLabel}
                  <input className={FIELD} value={f.local} maxLength={60} autoComplete="off" onChange={(x) => set("local", x.target.value)} />
                </label>
              </>
            )}
            {!block && (
              <label className="flex min-h-11 items-center gap-2 text-copy text-ink">
                <input type="checkbox" className="size-5" checked={f.optional} onChange={(x) => set("optional", x.target.checked)} />
                {w().optional}
              </label>
            )}
          </>
        )}
        <div className="border-t border-line pt-3">
          <button
            type="button"
            className="btn btn-ghost -ml-4 min-h-11"
            onClick={() => {
              onClose();
              onDrop();
            }}
          >
            {w().takeOff}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------- a new stop

/** "Add a stop", open under the day's stops: a name is enough. `onList`: the full picker, with our list and shopping blocks. */
export function QuickAddStop({ date, time: suggested, onList }: { date: string; time?: string; onList: () => void }) {
  const change = useDayChange();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [time, setTime] = useState("");
  const start = () => {
    setName("");
    setTime(suggested ?? "");
    setOpen(true);
  };
  if (!open)
    return (
      <button type="button" onClick={start} className="press flex min-h-12 w-full items-center gap-2.5 rounded-xl border border-dashed border-line-strong px-3.5 text-copy font-semibold text-accent hover:border-accent">
        <Plus size={18} strokeWidth={2.25} aria-hidden /> {t.itinerary.edits.add}
      </button>
    );
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (!name.trim()) return;
    change({ edits: [made({ date, action: "add", title: name.trim(), kind: "free", ...(time ? { time } : {}) })] }, t.itinerary.edits.added);
    setOpen(false);
  };
  return (
    <form onSubmit={submit} onKeyDown={(ev) => ev.key === "Escape" && setOpen(false)} className="card space-y-3 p-4" aria-label={t.itinerary.edits.add}>
      <div className="grid grid-cols-[minmax(0,1fr)_8.75rem] gap-3">
        <label className={LABEL}>
          {w().what}
          {/* biome-ignore lint/a11y/noAutofocus: opened by a tap on "Add a stop" */}
          <input className={FIELD} value={name} maxLength={120} required autoFocus autoComplete="off" onChange={(x) => setName(x.target.value)} />
        </label>
        <label className={LABEL}>
          {w().time}
          <input type="time" className={FIELD} value={time} onChange={(x) => setTime(x.target.value)} />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" className="btn btn-primary min-h-11" disabled={!name.trim()}>
          {t.itinerary.edits.save}
        </button>
        <button type="button" className="btn btn-ghost min-h-11" onClick={() => setOpen(false)}>
          {w().cancel}
        </button>
        <button
          type="button"
          className="btn btn-ghost min-h-11 sm:ml-auto"
          onClick={() => {
            setOpen(false);
            onList();
          }}
        >
          {w().fromList}
        </button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- history

interface HistoryRow {
  edit: StopEdit;
  /** It is what the day shows now: not undone, not overtaken by a later change of the same thing. */
  holds: boolean;
}

/** Which of a day's changes still hold: the latest of each kind on each stop, and each place in or out of a block. */
export function historyRows(edits: readonly StopEdit[]): HistoryRow[] {
  const sorted = [...edits].sort((a, b) => (a.set_at < b.set_at ? 1 : a.set_at > b.set_at ? -1 : a.id < b.id ? 1 : -1));
  const seen = new Set<string>();
  return sorted.map((edit) => {
    if (edit.reverted_at) return { edit, holds: false };
    const what = edit.action === "add" ? edit.id : `${edit.action}|${edit.stop_key ?? edit.date}|${edit.action === "block" ? edit.item_id : ""}`;
    const holds = !seen.has(what);
    seen.add(what);
    return { edit, holds };
  });
}

/** "11 Feb, 14:05", on the trip's clock. */
const when = (at: string) => zonedDate(Date.parse(at), tripSettings().timeZone, locale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** One change in words, naming the stop: "Renamed Lunch to Lunch at the market". */
export function changeWords(e: StopEdit, name: string): string {
  const h = w().did;
  switch (e.action) {
    case "add":
      return h.add(e.title ?? name);
    case "drop":
      return h.drop(name);
    case "move":
      return h.move(name, fmtDay(e.to_date ?? e.date));
    case "retime":
      return e.time ? h.retime(name, e.end_time ? `${e.time}–${e.end_time}` : e.time) : h.noTime(name);
    case "rename":
      return h.rename(e.title ?? name);
    case "note":
    case "notes":
      return h.note(name);
    case "travel":
      return h.travel(name);
    case "people":
      return e.stop_group ? h.people(name, e.stop_group) : h.everyone(name);
    case "optional":
      return e.optional ? h.optional(name) : h.notOptional(name);
    case "block":
      return h.block(name);
    case "day_title":
      return h.dayTitle(e.title ?? "");
    case "day_summary":
      return e.summary ? h.daySummary(e.summary) : h.noSummary;
  }
}

/** The day's changes, newest first. Read when opened, and again after each change made here. */
export function DayHistory({ date, nameOf }: { date: string; nameOf: (key: string) => string | undefined }) {
  const people = usePeople();
  const change = useDayChange();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<StopEdit[] | "error">();
  const [again, setAgain] = useState(0);
  const pending = people.pendingWrites;
  const edits = people.stopEdits;
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again when the day's changes, or what waits to be sent, change
  useEffect(() => {
    if (!open || pending) return;
    let on = true;
    api<{ edits: StopEdit[] }>("GET", `/api/stops/history/${date}`).then(
      (r) => on && setRows(r.edits),
      () => on && setRows((had) => (Array.isArray(had) ? had : "error")),
    );
    return () => {
      on = false;
    };
  }, [open, date, edits, pending, again]);
  const list = Array.isArray(rows) ? historyRows(rows) : [];
  /** The stop's name now, or what it was added as. */
  const name = (e: StopEdit) => (e.stop_key && (nameOf(e.stop_key) ?? (Array.isArray(rows) ? rows.find((a) => a.action === "add" && addedStopKey(a) === e.stop_key)?.title : undefined))) || w().aStop;
  return (
    <>
      <button type="button" className="btn btn-ghost btn-sm min-h-11" onClick={() => setOpen(true)}>
        {w().history}
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title={w().historyTitle(fmtDay(date))}>
        {rows === undefined ? (
          <p className="text-copy text-ink-2">{t.common.loading}</p>
        ) : rows === "error" ? (
          <div className="space-y-2">
            <p className="text-copy text-ink-2">{w().historyFailed}</p>
            <button
              type="button"
              className="btn btn-secondary min-h-11"
              onClick={() => {
                setRows(undefined);
                setAgain((n) => n + 1);
              }}
            >
              {t.common.retry}
            </button>
          </div>
        ) : !list.length ? (
          <p className="text-copy text-ink-2">{w().noHistory}</p>
        ) : (
          <ul className="divide-y divide-line">
            {list.map(({ edit: e, holds }) => (
              <li key={e.id} className="flex items-center gap-3 py-2.5">
                <span className="min-w-0 flex-1">
                  <span className={clsx("block text-copy [overflow-wrap:anywhere]", holds ? "text-ink" : "text-ink-3")}>{changeWords(e, name(e))}</span>
                  <span className="block text-meta text-ink-3">
                    {[w().byAt(e.set_by, when(e.set_at)), e.reverted_at ? w().takenBack(e.reverted_by ?? "") : !holds ? w().overtaken : e.applied_at ? w().inPlan : ""].filter(Boolean).join(" · ")}
                  </span>
                </span>
                {holds && !e.applied_at && (
                  <button type="button" className="btn btn-ghost btn-sm min-h-11 shrink-0" onClick={() => change({ undo: [e.id] }, t.itinerary.edits.undone)} aria-label={`${w().putBack}: ${changeWords(e, name(e))}`}>
                    {w().putBack}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Dialog>
    </>
  );
}
