import { useEffect, useId, useRef, useState } from "react";
import { useNavigate } from "react-router";
import type { AdminTripDetail } from "@/shared/portal";
import { AdminSectionTitle } from "./AdminTitles";
import { ApiError, portalApi } from "./api";
import { adminText, formatDate } from "./text";

type Message = { kind: "ok" | "error"; text: string } | null;

function Note({ message }: { message: Message }) {
  if (!message) return null;
  return (
    <p role={message.kind === "error" ? "alert" : "status"} className={message.kind === "error" ? "text-sm problem" : "text-sm text-ink-2"}>
      {message.text}
    </p>
  );
}

/**
 * A trip's life after it ends (roadmap U.5c), on its admin page: when it is archived (the platform's default number of days after its
 * last day, or the trip's own), archive now or restore, and, kept apart below and only for an archived trip, deleting it.
 */
export function TripLife({ trip, onChanged }: { trip: AdminTripDetail; onChanged: (t: AdminTripDetail) => void }) {
  const a = adminText().life;
  const uid = useId();
  const [days, setDays] = useState(trip.archive_after_days === null ? "" : String(trip.archive_after_days));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const [confirming, setConfirming] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirming) cancelRef.current?.focus();
  }, [confirming]);
  const run = async (action: () => Promise<AdminTripDetail>, done: string) => {
    setBusy(true);
    setMessage(null);
    try {
      onChanged(await action());
      setMessage({ kind: "ok", text: done });
    } catch {
      setMessage({ kind: "error", text: a.failed });
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };
  const saveDays = (e: React.FormEvent) => {
    e.preventDefault();
    const n = days.trim() === "" ? null : Number(days);
    if (n !== null && (!Number.isInteger(n) || n < 0 || n > 3650)) {
      setMessage({ kind: "error", text: a.daysHelp(trip.archive_default_days) });
      return;
    }
    void run(() => portalApi.setArchiveAfter(trip.id, n), a.daysSaved);
  };
  return (
    <section aria-labelledby={`${uid}-h`} className="space-y-3">
      <AdminSectionTitle id={`${uid}-h`} className="">
        {a.heading}
      </AdminSectionTitle>
      <div className="card grid gap-4 p-4">
        <p className="text-sm text-ink">{trip.life === "archived" ? a.archivedSince(trip.archived_at ? formatDate(trip.archived_at) : "—") : a.activeUntil(trip.archive_due ? formatDate(`${trip.archive_due}T00:00:00Z`) : "—")}</p>
        <form onSubmit={saveDays} className="flex flex-wrap items-end gap-3">
          <div className="w-40">
            <label className="label" htmlFor={`${uid}-days`}>
              {a.days}
            </label>
            <input id={`${uid}-days`} className="field" type="number" inputMode="numeric" min={0} max={3650} placeholder={String(trip.archive_default_days)} value={days} onChange={(e) => setDays(e.target.value)} aria-describedby={`${uid}-days-help`} />
          </div>
          <button type="submit" className="btn btn-secondary" disabled={busy}>
            {a.saveDays}
          </button>
          <p id={`${uid}-days-help`} className="w-full text-meta text-ink-3">
            {a.daysHelp(trip.archive_default_days)}
          </p>
        </form>
        {trip.life === "active" && !confirming && (
          <div>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setConfirming(true)}>
              {a.archiveNow}
            </button>
          </div>
        )}
        {trip.life === "active" && confirming && (
          <div role="group" aria-label={a.archiveTitle} className="rounded-xl bg-sunken p-3">
            <p className="text-sm font-medium text-ink">{a.archiveTitle}</p>
            <p className="mt-0.5 text-meta text-ink-2">{a.archiveBody}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button ref={cancelRef} type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setConfirming(false)}>
                {a.cancel}
              </button>
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void run(() => portalApi.archiveTrip(trip.id), a.archived)}>
                {a.archiveConfirm}
              </button>
            </div>
          </div>
        )}
        {trip.life === "archived" && !trip.deletion && (
          <div>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void run(() => portalApi.restoreTrip(trip.id), a.restored)}>
              {a.restore}
            </button>
          </div>
        )}
        {/* A delete is under way: the Worker refuses a restore until it ends (roadmap Q.2), so it is not offered. */}
        {trip.life === "archived" && trip.deletion && <p className="text-sm text-ink-2">{a.restoreBlocked}</p>}
        <Note message={message} />
      </div>
      {trip.life === "archived" && <DeleteTrip trip={trip} />}
    </section>
  );
}

/** Deleting: kept apart, only for an archived trip, only after the trip's name is typed (the Worker checks it again). */
function DeleteTrip({ trip }: { trip: AdminTripDetail }) {
  const a = adminText().life;
  const uid = useId();
  const navigate = useNavigate();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(trip.deletion && trip.deletion.stage !== "done" ? { kind: "error", text: a.deleteUnfinished } : null);
  const matches = typed.trim() === trip.settings.name.trim();
  const remove = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!matches) return;
    setBusy(true);
    setMessage(null);
    try {
      const r = await portalApi.deleteTrip(trip.id, typed);
      if (r.stage === "done") {
        setMessage({ kind: "ok", text: a.deleted(r.export_expires_at ? formatDate(r.export_expires_at) : "—") });
        setTimeout(() => navigate("/admin/trips"), 4000);
      } else setMessage({ kind: "error", text: a.deleteUnfinished });
    } catch (err) {
      const why = err instanceof ApiError ? (err.status === 400 ? a.nameMismatch : err.code === "archive_settling" ? a.deleteSettling : a.failed) : a.failed;
      setMessage({ kind: "error", text: why });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={remove} aria-labelledby={`${uid}-h`} className="problem-box grid gap-3 p-4">
      <h3 id={`${uid}-h`} className="problem font-display text-lead">
        {a.deleteHeading}
      </h3>
      <p className="text-meta text-ink-2">{a.deleteBody}</p>
      <div>
        <label className="label" htmlFor={`${uid}-name`}>
          {a.typeName(trip.settings.name)}
        </label>
        <input id={`${uid}-name`} className="field" value={typed} autoComplete="off" spellCheck={false} onChange={(e) => setTyped(e.target.value)} />
      </div>
      <div>
        <button type="submit" className="btn btn-primary" disabled={busy || !matches}>
          {busy ? a.deleting : a.deleteConfirm}
        </button>
      </div>
      <Note message={message} />
    </form>
  );
}
