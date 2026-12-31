/**
 * Unavailable hours (issue 73; redesigned 2026-12-09, docs/decisions.md): the hours each traveler can't join (work, a concert, another
 * commitment). Only a trip that turns them on has them (`hoursOn`, the trip's setting), and only travelers see them.
 *
 *   <DayHours date>   the day page: one bordered button to add hours on that day, and the day's hours as slim chips with a
 *                     button to the hours page (nothing else when there are none). A chip opens its form for whoever may change it.
 *   <HoursLink>       the itinerary's way to the hours page (/itinerary/hours, pages/HoursPage.tsx).
 *   <HoursForm>       add (one day or several at once, each saved as its own block) or change one block. An owner picks whose
 *                     hours they are; a traveler enters their own. Times are trip time, said in words with the zone, and when this
 *                     device is in another zone the same hours on its own clock are shown beside the fields.
 *   <BlockRow>        one block on the hours page, with change and remove for those allowed.
 *
 * It is the person's live state, so it needs no approval and never touches the published plan. Written through the write queue
 * (lib/availability-writes.ts), so it works offline. The Worker enforces who may write what (worker/availability.ts).
 */
import clsx from "clsx";
import { ArrowRight, Clock, Pencil, Plus, Trash2 } from "lucide-react";
import { type FormEvent, useId, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { AutoTextarea } from "@/components/AutoTextarea";
import { Avatar } from "@/components/Avatar";
import { Dialog, DialogCancel } from "@/components/Dialog";
import { iconOnly } from "@/components/ui/iconOnly";
import { t } from "@/i18n";
import { addAvailabilityWrite, deleteAvailabilityWrite, tempBlock, updateAvailabilityWrite } from "@/lib/availability-writes";
import { dateRange, fmtDay } from "@/lib/dates";
import { usePeople } from "@/lib/people";
import { useRoster } from "@/lib/roster";
import { toast } from "@/lib/toast";
import { AVAILABILITY_PICKS, AVAILABILITY_REASON_MAX, type Availability, canManageBlock, cleanReason, hoursOn, inZone, intervalProblem, onDay, sameClock } from "@/shared/availability";
import { tripSettings } from "@/shared/trip-settings";

/** The hours page's address. A static segment, so it never reads as a day (`/itinerary/:date`). */
export const HOURS_PAGE = "/itinerary/hours";

/** "09:00–17:00": the range as the rows and the buttons' names say it. */
export const rangeOf = (b: Pick<Availability, "start" | "end">) => `${b.start}–${b.end}`;

/** What this viewer may do with unavailable hours on this trip. `shown`: the trip has them on and the viewer is a traveler. */
export function useHours() {
  const people = usePeople();
  const shown = hoursOn() && people.isTraveler;
  const owner = !!people.viewer?.admin;
  const me = { id: people.viewer?.id ?? "", name: people.myName ?? people.viewer?.name ?? "" };
  return {
    shown,
    canWrite: shown && !people.readOnly,
    owner,
    me,
    blocks: shown ? (people.state?.availability ?? []) : [],
    mayManage: (b: Availability) => shown && !people.readOnly && canManageBlock(b, { id: me.id, owner }),
  };
}

/** The trip's days, the ones the form offers (its first to last day), plus `extra` when a block sits on a day outside them. */
const tripDays = (extra?: string): string[] => {
  const { start, end } = tripSettings().dates;
  const days = dateRange(start, end);
  return extra && !days.includes(extra) ? [...days, extra].sort() : days;
};

/** A zone as people say it: its city ("Lisbon") and, when the browser has one, its short name ("WET"). */
function zoneWords(zone: string, date: string): string {
  const city = (zone.split("/").pop() ?? zone).replaceAll("_", " ");
  try {
    const short = new Intl.DateTimeFormat("en", { timeZone: zone, timeZoneName: "short" }).formatToParts(new Date(`${date}T12:00:00Z`)).find((p) => p.type === "timeZoneName")?.value;
    return short && short !== city ? `${city}, ${short}` : city;
  } catch {
    return city;
  }
}

/** This device's zone, or null when the browser does not say. */
function deviceZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/**
 * The zone line under the time fields: hours are trip time, named; and when this device's clock reads differently that day, the
 * same hours on it, so nobody enters work hours in the wrong zone. Exported for its unit test.
 */
export function zoneNote(date: string, start: string, end: string, device: string | null = deviceZone()): { trip: string; here: string | null } {
  const tz = tripSettings().timeZone;
  const trip = t.availability.form.zone(zoneWords(tz, date));
  if (!device || sameClock(date, tz, device)) return { trip, here: null };
  const f = t.availability.form;
  const at = (hhmm: string) => {
    const x = inZone(date, hhmm, tz, device);
    if (!x) return null;
    return x.dayShift === 0 ? x.time : `${x.time} (${x.dayShift > 0 ? f.nextDay : f.dayBefore})`;
  };
  const a = start ? at(start) : null;
  const b = end ? at(end) : null;
  const range = a && b ? `${a}–${b}` : a ? `${a}–` : b ? `–${b}` : null;
  return { trip, here: range ? f.zoneHere(range, zoneWords(device, date)) : null };
}

/**
 * The day page's control (decided 2026-12-09): no section and no empty state, only a bordered button to add hours on this day, and
 * the day's hours as slim chips beside it. A chip opens the form for whoever may change that block; for anyone else it is plain text.
 */
export function DayHours({ date, className, only }: { date: string; className?: string; /** Just the hours already there, or just the button to add some (in Edit day). */ only?: "hours" | "add" }) {
  const h = useHours();
  const [form, setForm] = useState<{ edit?: Availability } | null>(null);
  if (!h.shown) return null;
  const blocks = onDay(h.blocks, date);
  if (!blocks.length && !h.canWrite) return null;
  if (only === "hours" && !blocks.length) return null;
  if (only === "add" && !h.canWrite) return null;
  return (
    <div className={clsx("flex flex-wrap items-center gap-2", className)} data-testid="day-hours">
      {only !== "add" && blocks.length > 0 && (
        <ul className="contents" aria-label={t.availability.title}>
          {blocks.map((b) => (
            <li key={b.id} className="min-w-0 max-w-full" data-availability={b.id}>
              <HoursChip block={b} onEdit={h.mayManage(b) ? () => setForm({ edit: b }) : undefined} />
            </li>
          ))}
        </ul>
      )}
      {only !== "hours" && h.canWrite && (
        // A bordered button (2026-12-09): a ghost one read as a line of text. Secondary, so the day's plan stays first.
        <button type="button" onClick={() => setForm({})} className="btn btn-secondary btn-sm min-h-11" aria-label={t.availability.dayAddLabel(fmtDay(date))}>
          <Clock size={14} aria-hidden /> {t.availability.dayAdd}
        </button>
      )}
      {only !== "add" && blocks.length > 0 && (
        <Link to={HOURS_PAGE} className="btn btn-secondary btn-sm min-h-11">
          {t.availability.allHours} <ArrowRight size={14} aria-hidden />
        </Link>
      )}
      {form && <HoursForm date={date} edit={form.edit} onClose={() => setForm(null)} />}
    </div>
  );
}

/** One block as a slim chip: who, the range, the reason (cut short, whole in its name), and "added by" when someone else entered it. */
function HoursChip({ block: b, onEdit }: { block: Availability; onEdit?: () => void }) {
  const words = [b.user, rangeOf(b), b.reason || null, b.entered_by_name ? t.availability.addedBy(b.entered_by_name) : null].filter(Boolean).join(" · ");
  const inner = (
    <>
      <Clock size={14} aria-hidden className="shrink-0 text-ink-3" />
      <span className="font-semibold text-ink">{b.user}</span>
      <span className="font-medium tabular-nums text-ink">{rangeOf(b)}</span>
      {b.reason && <span className="min-w-0 max-w-[28ch] truncate text-ink-2">{b.reason}</span>}
      <span className="sr-only">
        {t.availability.unavailable}
        {b.entered_by_name ? `, ${t.availability.addedBy(b.entered_by_name)}` : ""}
      </span>
    </>
  );
  const shape = "chip max-w-full min-w-0 gap-1.5 border-dashed";
  return onEdit ? (
    <button type="button" onClick={onEdit} className={clsx(shape, "hit press")} title={words} aria-label={`${t.availability.editLabel(b.user, rangeOf(b))}. ${words}`}>
      {inner}
    </button>
  ) : (
    <span className={shape} title={words}>
      {inner}
    </span>
  );
}

/**
 * The itinerary's way to the hours page, with how many there are: a bordered button among the page's actions (2026-12-09),
 * the same in the list and the calendar. Nothing when the trip has them off.
 */
export function HoursLink({ className }: { className?: string }) {
  const h = useHours();
  if (!h.shown) return null;
  return (
    <Link
      to={HOURS_PAGE}
      className={clsx("btn btn-secondary btn-sm relative", className)}
      aria-label={t.availability.itineraryLink(h.blocks.length)}
      title={t.availability.itineraryLink(h.blocks.length)}
      {...iconOnly("hours")}
    >
      <Clock size={14} aria-hidden />
      {/* A phone: the clock with its count as a badge. From 640px: the words, count included. */}
      {h.blocks.length > 0 && (
        <span aria-hidden className="absolute -top-1.5 -right-1.5 grid h-[1.125rem] min-w-[1.125rem] place-items-center rounded-full bg-(--accent-fill) px-1 text-xs leading-none font-semibold text-on-accent tabular-nums sm:hidden">
          {h.blocks.length}
        </span>
      )}
      <span className="hidden sm:inline">{t.availability.itineraryLink(h.blocks.length)}</span>
    </Link>
  );
}

/** One block on the hours page: avatar, who, the range and the reason, "added by" when someone else entered it, and its buttons. */
export function BlockRow({ block: b, onEdit }: { block: Availability; onEdit: (b: Availability) => void }) {
  const h = useHours();
  const people = usePeople();
  const remove = () => void people.write(deleteAvailabilityWrite, { id: b.id }, { toast: t.availability.removed }).catch(() => {});
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3" data-availability={b.id}>
      <Avatar name={b.user} id={b.user_id} size={28} decorative />
      {/* At least 13rem for the words: on a phone the buttons drop to their own line rather than squeeze them. */}
      <div className="min-w-[min(13rem,100%)] flex-1">
        <p className="text-sm text-ink">
          <span className="font-semibold">{b.user}</span> <span className="font-medium tabular-nums">{rangeOf(b)}</span>
          <span className="sr-only"> {t.availability.unavailable}</span>
        </p>
        <p className="text-sm text-ink-2 [overflow-wrap:anywhere]">
          {b.reason || <span className="text-ink-3">{t.availability.noReason}</span>}
          {b.entered_by_name && <span className="text-ink-3"> · {t.availability.addedBy(b.entered_by_name)}</span>}
        </p>
      </div>
      {h.mayManage(b) && (
        <span className="-mr-2 ml-auto flex items-center">
          <button type="button" onClick={() => onEdit(b)} className="btn btn-ghost btn-sm min-h-11" aria-label={t.availability.editLabel(b.user, rangeOf(b))}>
            <Pencil size={14} aria-hidden /> {t.availability.edit}
          </button>
          <button type="button" onClick={remove} className="btn btn-ghost btn-sm min-h-11" aria-label={t.availability.removeLabel(b.user, rangeOf(b))}>
            <Trash2 size={14} aria-hidden /> {t.availability.remove}
          </button>
        </span>
      )}
    </li>
  );
}

/** The add button of the hours page (no day chosen: the person picks the days in the form). */
export function AddHoursButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="btn btn-secondary btn-sm min-h-11">
      <Plus size={14} aria-hidden className="text-accent" /> {t.availability.add}
    </button>
  );
}

/**
 * Add hours (on `date`, or on days the person picks: several at once, each its own block) or change one block (`edit`).
 * The time fields stack on a phone and sit side by side from 640px, so they never touch; the reason grows with its text.
 */
export function HoursForm({ date, edit, onClose }: { date?: string; edit?: Availability; onClose: () => void }) {
  const people = usePeople();
  const h = useHours();
  const roster = useRoster();
  const f = t.availability.form;
  const id = useId();
  const startRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLInputElement>(null);
  const daysRef = useRef<HTMLDivElement>(null);
  const [who, setWho] = useState(edit?.user_id ?? h.me.id);
  const [days, setDays] = useState<string[]>(edit ? [edit.date] : date ? [date] : []);
  const [start, setStart] = useState(edit?.start ?? "");
  const [end, setEnd] = useState(edit?.end ?? "");
  const [reason, setReason] = useState(edit?.reason ?? "");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const offered = useMemo(() => tripDays(edit?.date ?? date), [edit?.date, date]);
  // An owner picks whose hours (the travelers on the roster, themself first); anyone else enters their own.
  const choices = useMemo(() => {
    const list = roster.filter((p): p is { id: string; name: string } => !!p.id);
    const mine = list.find((p) => p.id === h.me.id) ?? (h.me.id ? { id: h.me.id, name: h.me.name } : null);
    return [...(mine ? [mine] : []), ...list.filter((p) => p.id !== h.me.id)];
  }, [roster, h.me.id, h.me.name]);

  const problem = intervalProblem(start, end);
  const noDays = days.length === 0;
  const words = noDays ? f.daysProblem : problem === "start" ? f.startProblem : problem === "end" ? f.endProblem : problem === "order" ? f.orderProblem : null;
  const startBad = !noDays && problem === "start";
  const endBad = !noDays && (problem === "end" || problem === "order");
  const zone = zoneNote(days[0] ?? offered[0] ?? tripSettings().dates.start, start, end);

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    setTried(true);
    if (noDays) return daysRef.current?.querySelector<HTMLElement>("button")?.focus();
    if (problem) return (startBad ? startRef : endRef).current?.focus();
    setBusy(true);
    try {
      const text = cleanReason(reason);
      if (edit) {
        const day = days[0];
        const patch = { ...(day !== edit.date ? { date: day } : {}), ...(start !== edit.start ? { start } : {}), ...(end !== edit.end ? { end } : {}), ...(text !== edit.reason ? { reason: text } : {}) };
        if (Object.keys(patch).length) await people.write(updateAvailabilityWrite, { id: edit.id, patch }, { toast: t.availability.changed });
      } else {
        const person = choices.find((p) => p.id === who) ?? h.me;
        const forOther = person.id !== h.me.id;
        // One block per day, each its own queued write (and its own retry key): a work week is five blocks, entered once.
        for (const day of [...days].sort()) {
          const input = { date: day, start, end, reason: text, ...(forOther ? { user_id: person.id } : {}) };
          await people.write(addAvailabilityWrite, { input, temp: tempBlock(input, person, h.me) }, days.length === 1 ? { toast: t.availability.added } : undefined);
        }
        if (days.length > 1) toast.success(t.availability.addedDays(days.length));
      }
      onClose();
    } catch {
      // The write queue already said why it was refused.
    } finally {
      setBusy(false);
    }
  };

  const toggleDay = (d: string) => setDays((x) => (edit ? [d] : x.includes(d) ? x.filter((v) => v !== d) : [...x, d]));
  const dirty = (edit ? start !== edit.start || end !== edit.end || reason !== edit.reason || days[0] !== edit.date : !!(start || end || reason));

  return (
    <Dialog
      open
      onClose={onClose}
      dirty={dirty}
      title={edit ? f.editTitle(fmtDay(edit.date)) : f.addTitle}
      footer={
        <>
          <DialogCancel />
          <button type="submit" form={id} className="btn btn-primary min-h-11" disabled={busy}>
            {edit ? f.saveChanges : f.saveDays(Math.max(1, days.length))}
          </button>
        </>
      }
    >
      <form id={id} onSubmit={submit} noValidate className="grid gap-5">
        {h.owner && !edit && choices.length > 1 && (
          <div className="grid gap-1.5">
            <label className="label" htmlFor={`${id}-who`}>
              {f.person}
            </label>
            <select id={`${id}-who`} className="field min-h-11" value={who} onChange={(e) => setWho(e.target.value)}>
              {choices.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.id === h.me.id ? f.you(p.name) : p.name}
                </option>
              ))}
            </select>
          </div>
        )}

        {edit ? (
          <div className="grid gap-1.5">
            <label className="label" htmlFor={`${id}-day`}>
              {f.day}
            </label>
            <select id={`${id}-day`} className="field min-h-11" value={days[0]} onChange={(e) => toggleDay(e.target.value)}>
              {offered.map((d) => (
                <option key={d} value={d}>
                  {fmtDay(d)}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <fieldset className="grid gap-1.5" aria-describedby={`${id}-days-hint${tried && noDays ? ` ${id}-problem` : ""}`}>
            <legend className="label">{f.days}</legend>
            <p id={`${id}-days-hint`} className="text-meta text-ink-2">
              {f.daysHint}
            </p>
            <div ref={daysRef} className="mt-1 flex flex-wrap gap-2">
              {offered.map((d) => (
                <button key={d} type="button" className="btn btn-secondary btn-sm min-h-11 tabular-nums" aria-pressed={days.includes(d)} onClick={() => toggleDay(d)}>
                  {fmtDay(d)}
                </button>
              ))}
            </div>
            {offered.length > 2 && (
              <div className="flex flex-wrap gap-x-4">
                <button type="button" className="hit text-sm font-medium text-ink-2 underline decoration-line underline-offset-2 hover:text-ink" onClick={() => setDays(offered)}>
                  {f.allDays}
                </button>
                {days.length > 0 && (
                  <button type="button" className="hit text-sm font-medium text-ink-2 underline decoration-line underline-offset-2 hover:text-ink" onClick={() => setDays([])}>
                    {f.clearDays}
                  </button>
                )}
              </div>
            )}
          </fieldset>
        )}

        <div className="grid gap-2">
          {/* Stacked on a phone, side by side from 640px: a time field's own width never pushes into its neighbour. */}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid min-w-0 gap-1.5">
              <label className="label" htmlFor={`${id}-start`}>
                {f.start}
              </label>
              <input ref={startRef} id={`${id}-start`} type="time" required className="field min-h-11 w-full min-w-0" value={start} onChange={(e) => setStart(e.target.value)} aria-invalid={tried && startBad ? true : undefined} aria-describedby={`${id}-zone${tried && startBad ? ` ${id}-problem` : ""}`} />
            </div>
            <div className="grid min-w-0 gap-1.5">
              <label className="label" htmlFor={`${id}-end`}>
                {f.end}
              </label>
              <input ref={endRef} id={`${id}-end`} type="time" required className="field min-h-11 w-full min-w-0" value={end} onChange={(e) => setEnd(e.target.value)} aria-invalid={tried && endBad ? true : undefined} aria-describedby={`${id}-zone${tried && endBad ? ` ${id}-problem` : ""}`} />
            </div>
          </div>
          <div id={`${id}-zone`} className="text-meta text-ink-2" data-testid="hours-zone">
            <p>{zone.trip}</p>
            {zone.here && <p className="font-medium text-ink">{zone.here}</p>}
          </div>
        </div>
        {tried && words && (
          <p id={`${id}-problem`} role="alert" className="problem text-sm">
            {words}
          </p>
        )}

        <div className="grid gap-1.5">
          <label className="label" htmlFor={`${id}-reason`}>
            {f.reason}
          </label>
          <AutoTextarea id={`${id}-reason`} rows={1} className="field min-h-11 py-2.5 leading-snug [overflow-wrap:anywhere]" value={reason} maxLength={AVAILABILITY_REASON_MAX} 
            onChange={(e) => setReason(e.target.value.replace(/\n/g, " "))}
            onKeyDown={(e) => {
              // One line of words that wraps: Enter saves, as it would in a single-line box.
              if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }}
            autoComplete="off"
            aria-describedby={`${id}-reason-hint`}
          />
          <p id={`${id}-reason-hint`} className="flex justify-between gap-3 text-xs text-ink-3">
            <span>{f.reasonHint}</span>
            <span className="shrink-0 tabular-nums">{f.reasonCount(reason.length, AVAILABILITY_REASON_MAX)}</span>
          </p>
          <div role="group" aria-label={f.picks} className="mt-1 flex flex-wrap gap-2">
            {AVAILABILITY_PICKS.map((k) => (
              <button key={k} type="button" className="btn btn-secondary btn-sm min-h-11" aria-pressed={reason === t.availability.picks[k]} onClick={() => setReason(t.availability.picks[k])}>
                {t.availability.picks[k]}
              </button>
            ))}
          </div>
        </div>
      </form>
    </Dialog>
  );
}
