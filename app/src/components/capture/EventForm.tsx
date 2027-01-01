/**
 * "Event on a day" from the Add sheet (decided 2026-12-14): a potluck, a party, a dinner with friends, put straight onto a
 * day of the plan. What, which day, start and end; where and a note under More. It sends the same stop edit as Edit
 * day's typed-in stop (AddStop.tsx), through the write queue, with Undo in the toast.
 *
 * Only the days the group rule "Who can change a day's stops directly" opens now are offered (useCanEditDay's rule); for
 * the others the form says to suggest a change from the day instead. A typed "Where" travels as the edit's `address`:
 * the triage run finds it and puts the place on the map (.claude/skills/trip-triage/references/days.md).
 *
 *   <EventForm onDone={close} />
 */
import { type FormEvent, useId, useMemo, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { Disclosure } from "@/components/Disclosure";
import { KindPicker } from "@/components/itinerary/KindPicker";
import { useEditWriter } from "@/components/itinerary/StopEdits";
import { StopPhotoField } from "@/components/itinerary/StopPhotoField";
import { t } from "@/i18n";
import { useToday } from "@/lib/clock";
import { fmtDay } from "@/lib/dates";
import { useGroupRules } from "@/lib/group-rules";
import { noAssistant } from "@/lib/assistant";
import { useStopPhoto } from "@/lib/own-photo";
import { usePastDays } from "@/lib/past-days";
import { useOptionalPeople } from "@/lib/people";
import { useSwitch } from "@/lib/switches";
import { useTripDays } from "@/lib/trip";
import { type AddedStopKind, editableNow, newStopEditId } from "@/shared/stop-edits";

const HHMM = /^\d{2}:\d{2}$/;

/** The days an event can go on now, by the group rule; the day open on screen first when it is one of them. */
export function useEventDays(): { date: string; label: string }[] {
  const days = useTripDays();
  const today = useToday();
  const rules = useGroupRules();
  const past = usePastDays();
  return useMemo(
    () => days.filter((d) => editableNow(d.date, today, rules.stop_edits, past)).map((d) => ({ date: d.date, label: d.title ? `${fmtDay(d.date)} · ${d.title}` : fmtDay(d.date) })),
    [days, today, rules.stop_edits, past],
  );
}

export function EventForm({ onDone }: { onDone: () => void }) {
  const w = t.capture.event;
  const byHand = noAssistant(useOptionalPeople()?.state?.triage);
  const send = useEditWriter();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const days = useEventDays();
  const today = useToday();
  const onScreen = pathname.match(/^\/itinerary\/(\d{4}-\d{2}-\d{2})/)?.[1];
  const [date, setDate] = useState(() => (days.find((d) => d.date === onScreen) ?? days.find((d) => d.date >= today) ?? days.at(-1))?.date ?? "");
  const [title, setTitle] = useState("");
  // What it shows as, and a photo of it: a dinner is a meal, a night at friends' is a hotel.
  const pick = useSwitch("day-in-place");
  const [kind, setKind] = useState<AddedStopKind>("show");
  const [photo, setPhoto] = useState<File>();
  const addPhoto = useStopPhoto();
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [address, setAddress] = useState("");
  const [note, setNote] = useState("");
  const ids = { what: useId(), day: useId(), dayHint: useId(), start: useId(), end: useId(), where: useId(), whereHint: useId(), note: useId(), endErr: useId(), dayErr: useId() };

  if (!days.length)
    return (
      <div className="grid gap-3 pb-2">
        <p className="text-copy text-ink-2">{w.noDays}</p>
        <Link to="/itinerary" onClick={onDone} className="btn btn-secondary min-h-11 justify-self-start">
          {w.openDays}
        </Link>
      </div>
    );

  // The day chosen can close while the form is open (midnight, or the group rule changed): then it asks for another,
  // keeping everything else typed.
  const dayOpen = days.some((d) => d.date === date);
  const endWrong = !!end && (!HHMM.test(start) || end <= start);
  const ready = !!title.trim() && dayOpen && HHMM.test(start) && !endWrong;
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (!ready) return;
    const name = title.trim();
    const id = newStopEditId();
    const saved = send.edit(
      {
        id,
        date,
        action: "add",
        title: name,
        kind,
        time: start,
        ...(end ? { end_time: end } : {}),
        ...(address.trim() ? { address: address.trim() } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      },
      w.added(fmtDay(date)),
      { label: w.openDay, onClick: () => navigate(`/itinerary/${date}`) },
    );
    addPhoto({ id }, photo, saved);
    onDone();
  };

  return (
    <form onSubmit={submit} className="grid gap-4 pb-2" noValidate>
      <label className="block text-sm font-medium text-ink" htmlFor={ids.what}>
        {w.what}
        <input id={ids.what} className="field mt-1.5 min-h-11" value={title} maxLength={120} placeholder={w.whatPlaceholder} autoComplete="off" autoFocus onChange={(x) => setTitle(x.target.value)} />
      </label>
      {pick && <KindPicker value={kind} onChange={setKind} />}
      <div>
        <label className="block text-sm font-medium text-ink" htmlFor={ids.day}>
          {w.day}
          <select id={ids.day} className="field mt-1.5 min-h-11" value={dayOpen ? date : ""} aria-invalid={!dayOpen || undefined} aria-describedby={dayOpen ? ids.dayHint : `${ids.dayErr} ${ids.dayHint}`} onChange={(x) => setDate(x.target.value)}>
            {!dayOpen && (
              <option value="" disabled>
                {w.pickDay}
              </option>
            )}
            {days.map((d) => (
              <option key={d.date} value={d.date}>
                {d.label}
              </option>
            ))}
          </select>
        </label>
        {!dayOpen && (
          <p id={ids.dayErr} role="alert" className="mt-1 text-sm problem">
            {w.dayClosed}
          </p>
        )}
        <p id={ids.dayHint} className="mt-1 text-xs text-ink-3">
          {w.dayHint}
        </p>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <label className="block text-sm font-medium text-ink" htmlFor={ids.start}>
          {w.start}
          <input id={ids.start} type="time" required className="field mt-1.5 min-h-11" value={start} onChange={(x) => setStart(x.target.value)} />
        </label>
        <label className="block text-sm font-medium text-ink" htmlFor={ids.end}>
          {w.end}
          <input id={ids.end} type="time" className="field mt-1.5 min-h-11" value={end} aria-invalid={endWrong || undefined} aria-describedby={endWrong ? ids.endErr : undefined} onChange={(x) => setEnd(x.target.value)} />
        </label>
      </div>
      {endWrong && (
        <p id={ids.endErr} role="alert" className="-mt-2 text-sm problem">
          {HHMM.test(start) ? w.endBeforeStart : w.endNeedsStart}
        </p>
      )}
      {pick && <StopPhotoField value={photo} onChange={setPhoto} />}
      <Disclosure title={w.more}>
        <div className="grid gap-4">
          <div>
            <label className="block text-sm font-medium text-ink" htmlFor={ids.where}>
              {w.where}
              <input id={ids.where} className="field mt-1.5 min-h-11" value={address} maxLength={200} placeholder={w.wherePlaceholder} autoComplete="off" aria-describedby={ids.whereHint} onChange={(x) => setAddress(x.target.value)} />
            </label>
            <p id={ids.whereHint} className="mt-1 text-xs text-ink-3">
              {byHand ? t.byHand.whereHint : w.whereHint}
            </p>
          </div>
          <label className="block text-sm font-medium text-ink" htmlFor={ids.note}>
            {w.note}
            <input id={ids.note} className="field mt-1.5 min-h-11" value={note} maxLength={300} placeholder={w.notePlaceholder} autoComplete="off" onChange={(x) => setNote(x.target.value)} />
          </label>
        </div>
      </Disclosure>
      <button type="submit" className="btn btn-primary min-h-11" disabled={!ready}>
        {w.save}
      </button>
    </form>
  );
}
