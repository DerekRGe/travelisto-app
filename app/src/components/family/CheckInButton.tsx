/**
 * "Tell family where you are": the one explicit check-in of the day (Went on a stop already tells family, see
 * components/itinerary/went.ts). A quiet row that opens a short form: an optional "Note for family", then "At <stop>"
 * when there's a stop happening now (or "At <stop> now?" when its time is more than an hour away), or "Somewhere
 * else". Once sent, "Checked in 11:00 · Undo" stays for the rest of that day. Travelers only; nothing for family or
 * a preview. Written through the write queue, so it works offline.
 *
 *   <CheckInButton date={today} stop={{ key, name, time, now: true }} />  // under Home's Now card
 *   <CheckInButton date={today} startOpen onDone={close} />                // the Add sheet's "Tell family where you are"
 *
 * The note is shown to family: at most 140 characters, no coordinates.
 */
import clsx from "clsx";
import { MapPin, Undo2 } from "lucide-react";
import { useId, useState } from "react";
import { newCheckInId } from "@/components/itinerary/went";
import { t } from "@/i18n";
import { useNow } from "@/lib/clock";
import { tripMinutes } from "@/lib/now-next";
import { usePeople } from "@/lib/people";
import { checkInWrite, deleteCheckInWrite } from "@/lib/people-writes";
import { clockTime24 } from "@/lib/time-format";
import { CHECKIN_NOTE_MAX } from "@/shared/api";
import { tripSettings } from "@/shared/trip-settings";
import { timeMinutes } from "@/shared/stop-edits";
import { tripReadOnly } from "@/shared/api";

/** A stop more than this far from now gets "At X now?" rather than a plain "At X". */
const NEAR_MIN = 60;

export interface CheckInStop {
  key: string;
  name: string;
  time?: string;
  /** Its start in minutes after the trip's midnight, when it is written in another place's clock (lib/stop-clock.ts). */
  minutes?: number;
  /** It's the stop happening now (lib/now-next.ts). */
  now?: boolean;
}

export function CheckInButton({ date, stop, startOpen = false, onDone, className }: { date: string; stop?: CheckInStop; startOpen?: boolean; onDone?: () => void; className?: string }) {
  const people = usePeople();
  const now = useNow();
  const [open, setOpen] = useState(startOpen);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const id = useId();
  const c = t.family.checkin;
  if (!people.isTraveler || tripReadOnly(people.me)) return null;
  const me = people.myName;
  const mine = (people.state?.checkins ?? []).filter((x) => x.date === date && (!me || people.isMe(x.user_id, x.user))).at(-1);
  const at = stop?.minutes ?? timeMinutes(stop?.time);
  const far = !!stop && !stop.now && at != null && Math.abs(at - tripMinutes(now)) > NEAR_MIN;

  const send = async (stopKey: string | null) => {
    setBusy(true);
    try {
      await people.write(checkInWrite, { id: newCheckInId(), date, stop_key: stopKey, note: note.trim() || null, at: new Date().toISOString() }, { toast: c.toast });
      setNote("");
      setOpen(false);
      onDone?.();
    } catch {
      // The write queue already showed why it was refused.
    } finally {
      setBusy(false);
    }
  };
  const undo = (checkinId: string) => void people.write(deleteCheckInWrite, { id: checkinId }, { toast: c.undone }).catch(() => {});

  const done = mine && (
    <p className="flex flex-wrap items-center gap-x-1 text-sm text-ink-2">
      <MapPin size={14} className="shrink-0 text-ink-3" aria-hidden />
      <span className="tabular-nums">{c.done(clockTime24(Date.parse(mine.at), tripSettings().timeZone))}</span>
      <span aria-hidden>·</span>
      <button type="button" onClick={() => undo(mine.id)} className="hit inline-flex min-h-11 items-center gap-1 px-1 font-semibold text-ink underline decoration-line-strong underline-offset-2" aria-label={c.undoLabel}>
        <Undo2 size={14} aria-hidden /> {t.common.undo}
      </button>
    </p>
  );

  if (!open)
    return (
      <div className={clsx("flex flex-wrap items-center justify-between gap-x-3", className)}>
        <button type="button" onClick={() => setOpen(true)} className="btn btn-ghost btn-sm -ml-2 min-h-11">
          <MapPin size={16} className="text-ink-3" aria-hidden /> {c.tellFamily}
        </button>
        {done}
      </div>
    );

  return (
    <div className={clsx("grid gap-2", className)}>
      {stop && far && <p className="text-sm font-medium text-ink">{c.atNowQuestion(stop.name)}</p>}
      <div className="grid gap-1.5">
        <label className="label" htmlFor={`note-${id}`}>
          {c.noteLabel}
        </label>
        <input id={`note-${id}`} className="field" value={note} maxLength={CHECKIN_NOTE_MAX} placeholder={c.notePlaceholder} onChange={(e) => setNote(e.target.value)} autoComplete="off" />
        <p className="flex justify-between gap-3 text-xs text-ink-3">
          <span>{c.noteHint}</span>
          <span className="tabular-nums">{c.noteCount(note.length, CHECKIN_NOTE_MAX)}</span>
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {stop ? (
          <>
            <button type="button" className="btn btn-secondary min-h-11" disabled={busy} onClick={() => send(stop.key)}>
              <MapPin size={16} aria-hidden /> {far ? c.yesAt(stop.name) : c.at(stop.name)}
            </button>
            <button type="button" className="btn btn-ghost min-h-11" disabled={busy} onClick={() => send(null)}>
              {c.elsewhere}
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-secondary min-h-11" disabled={busy} onClick={() => send(null)}>
            <MapPin size={16} aria-hidden /> {c.send}
          </button>
        )}
        {!startOpen && (
          <button type="button" className="btn btn-ghost min-h-11" onClick={() => setOpen(false)}>
            {t.common.cancel}
          </button>
        )}
      </div>
      {done}
    </div>
  );
}
