import { ChevronRight } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import type { AdminTrip } from "@/shared/portal";
import { AdminGate, AdminHeading } from "./AdminPage";
import { ADMIN_CARD_TITLE, AdminSectionTitle } from "./AdminTitles";
import { portalApi } from "./api";
import { adminText, formatDate, text } from "./text";

/** Admin → Trips (roadmap 2.4, 4.4, U.5): every trip, each opening its own admin page, and the trips waiting for their address. */
export function AdminTripsPage() {
  return (
    <AdminGate>
      <Trips />
    </AdminGate>
  );
}

const DAY_MS = 86_400_000;

/** Is a trip's backup late? Its last one is over two days old, or it has none and the trip is over a day old (the daily backup runs one trip per tick, worker/backup.ts). */
export function backupOverdue(x: Pick<AdminTrip, "last_backup_at" | "created_at">, now = Date.now()): boolean {
  const at = Date.parse(x.last_backup_at ?? x.created_at);
  if (Number.isNaN(at)) return false;
  return now - at > (x.last_backup_at ? 2 * DAY_MS : DAY_MS);
}

/** The last backup's date, or "Not yet", with the word "overdue" after it when it is late (a word, not only a colour). */
export function BackupDd({ trip: x, now }: { trip: Pick<AdminTrip, "last_backup_at" | "created_at">; now?: number }) {
  const t = text().admin;
  const late = backupOverdue(x, now);
  return (
    <dd>
      {x.last_backup_at ? formatDate(x.last_backup_at) : t.neverBackedUp}
      {late && <span className="problem"> · {t.backupOverdue}</span>}
    </dd>
  );
}

function Trips() {
  const t = text().admin;
  const a = adminText().trips;
  const [trips, setTrips] = useState<AdminTrip[] | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    portalApi.adminTrips().then(setTrips, () => setFailed(true));
  }, []);
  useEffect(load, [load]);
  return (
    <div className="space-y-8">
      <AdminHeading title={a.title} lede={a.lede} />
      {failed && (
        <p role="alert" className="text-sm problem">
          {t.loadFailed}
        </p>
      )}
      <section aria-labelledby="trips-h">
        <AdminSectionTitle id="trips-h" aside={trips && t.tripsCount(trips.length)}>
          {t.trips}
        </AdminSectionTitle>
        {trips && !trips.length && <p className="text-meta text-ink-3">{a.none}</p>}
        <ul className="grid gap-2">
          {trips?.map((x) => (
            <li key={x.id} data-trip={x.id}>
              <Link to={`/admin/trips/${encodeURIComponent(x.id)}`} aria-label={a.open(x.name)} className="card flex min-h-11 items-center gap-3 p-4 text-ink transition-colors hover:bg-sunken">
                <span className="min-w-0 flex-1">
                  <span className={`block ${ADMIN_CARD_TITLE} [overflow-wrap:anywhere]`}>{x.name}</span>
                  <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-meta text-ink-2">
                    <dt className="text-ink-3">{t.tripId}</dt>
                    <dd className="[overflow-wrap:anywhere]">{x.id}</dd>
                    <dt className="text-ink-3">{t.hostname}</dt>
                    <dd className="[overflow-wrap:anywhere]">{x.hostname}</dd>
                    <dt className="text-ink-3">{t.members}</dt>
                    <dd>{x.members}</dd>
                    <dt className="text-ink-3">{t.lastBackup}</dt>
                    <BackupDd trip={x} />
                  </dl>
                </span>
                <ChevronRight size={18} aria-hidden className="shrink-0 text-ink-3" />
              </Link>
            </li>
          ))}
        </ul>
      </section>
      {trips && <WaitingTrips trips={trips} onChanged={load} />}
    </div>
  );
}

/**
 * Trips whose address is waiting for the hostname to be attached by hand (roadmap 4.4, docs/hosting/trip-addresses.md): the address, how long
 * it has waited, "Check the address" (the engine asks the address for its proof; the trip goes live when it is right) and, behind a
 * confirmation, "Mark as attached" for when that check cannot pass from inside Cloudflare.
 */
function WaitingTrips({ trips, onChanged }: { trips: AdminTrip[]; onChanged: () => void }) {
  const t = text().admin;
  const waiting = trips.filter((x) => x.status === "pending_address");
  return (
    <section aria-labelledby="wait-h">
      <AdminSectionTitle id="wait-h" aside={t.tripsCount(waiting.length)} className="mb-1">
        {t.waitingHeading}
      </AdminSectionTitle>
      <p className="mb-2 max-w-2xl text-meta text-ink-3">{waiting.length ? t.waitingLede : t.waitingNone}</p>
      <ul className="grid gap-2">
        {waiting.map((x) => (
          <WaitingTrip key={x.id} trip={x} onChanged={onChanged} />
        ))}
      </ul>
    </section>
  );
}

export function WaitingTrip({ trip: x, onChanged, as: Tag = "li" }: { trip: Pick<AdminTrip, "id" | "hostname" | "name" | "created_at">; onChanged: () => void; as?: "li" | "div" }) {
  const t = text().admin;
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirming) cancelRef.current?.focus();
  }, [confirming]);
  const hours = Math.max(0, Math.floor((Date.now() - new Date(x.created_at).getTime()) / 3_600_000));
  const run = async (action: () => Promise<{ status: "live" | "pending_address" }>, done: string) => {
    setBusy(true);
    setMessage(null);
    try {
      const r = await action();
      if (r.status === "live") {
        setMessage({ kind: "ok", text: done });
        onChanged();
      } else setMessage({ kind: "error", text: t.checkNotYet });
    } catch {
      setMessage({ kind: "error", text: t.failed });
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };
  return (
    <Tag data-trip={x.id} className="card p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1">
          <div className={`${ADMIN_CARD_TITLE} [overflow-wrap:anywhere]`}>{x.hostname}</div>
          <div className="text-meta text-ink-3">
            {x.name} · {t.waitingAge(hours)}
          </div>
        </div>
        {!confirming && (
          <span className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void run(() => portalApi.checkAddress(x.id), t.checkLive)}>
              {busy ? t.checking : t.checkAddress}
            </button>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setConfirming(true)}>
              {t.markAttached}
            </button>
          </span>
        )}
      </div>
      {confirming && (
        <div role="group" aria-label={t.markTitle} className="mt-3 rounded-xl bg-sunken p-3">
          <p className="text-sm font-medium text-ink">{t.markTitle}</p>
          <p className="mt-0.5 text-meta text-ink-2">{t.markBody}</p>
          <div className="mt-2 flex gap-2">
            <button ref={cancelRef} type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setConfirming(false)}>
              {t.cancel}
            </button>
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void run(() => portalApi.markAttached(x.id), t.markDone)}>
              {t.markConfirm}
            </button>
          </div>
        </div>
      )}
      {message && (
        <p role={message.kind === "error" ? "alert" : "status"} className={message.kind === "error" ? "mt-2 text-sm problem" : "mt-2 text-sm text-ink-2"}>
          {message.text}
        </p>
      )}
    </Tag>
  );
}
