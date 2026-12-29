import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { AdminPeople, AdminPerson, PortalGrant } from "@/shared/portal";
import { AccountSwitch, InviteForm, Membership } from "./AdminPeopleActions";
import { AdminGate, AdminHeading } from "./AdminPage";
import { ADMIN_CARD_TITLE, AdminSectionTitle } from "./AdminTitles";
import { usePortal } from "./PortalApp";
import { ApiError, portalApi } from "./api";
import { adminText, text } from "./text";

type GrantName = PortalGrant["grant"];
const GRANT_NAMES: GrantName[] = ["trips.create", "platform.admin"];

/**
 * Admin → People (roadmap 2.4, U.5b): every account, its permissions, the trips it belongs to and its role on each; change a role,
 * remove someone from a trip, invite to a trip, turn an account off or on. The Worker keeps the last owner and the last admin.
 */
export function AdminPeoplePage() {
  const { state } = usePortal();
  return <AdminGate>{state.status === "ready" && <People me={state.data.email} />}</AdminGate>;
}

function People({ me }: { me: string }) {
  const t = text().admin;
  const a = adminText().people;
  const [people, setPeople] = useState<AdminPeople | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    portalApi.people().then(setPeople, () => setFailed(true));
  }, []);
  useEffect(load, [load]);
  const setGrants = (id: string, grants: PortalGrant[]) => setPeople((p) => (p ? { ...p, accounts: p.accounts.map((x) => (x.id === id ? { ...x, grants } : x)) } : p));
  return (
    <div className="space-y-8">
      <AdminHeading title={a.title} lede={a.lede} />
      {failed && (
        <p role="alert" className="text-sm problem">
          {t.loadFailed}
        </p>
      )}
      {people && people.trips.length > 0 && <InviteForm trips={people.trips} onSent={load} />}
      <section aria-labelledby="acc-h">
        <AdminSectionTitle id="acc-h" aside={people && t.accountsCount(people.accounts.length)}>
          {t.accounts}
        </AdminSectionTitle>
        <ul className="grid gap-2">
          {people?.accounts.map((x) => (
            <AccountRow key={x.id} account={x} mine={x.email.toLowerCase() === me.toLowerCase()} onGrants={(g) => setGrants(x.id, g)} onChanged={load} />
          ))}
        </ul>
      </section>
    </div>
  );
}

const roleWord = (r: AdminPerson["trips"][number]["role"]) => adminText().trip.roles[r];

function AccountRow({ account: a, mine, onGrants, onChanged }: { account: AdminPerson; mine: boolean; onGrants: (g: PortalGrant[]) => void; onChanged: () => void }) {
  const t = text().admin;
  const p = adminText().people;
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const names = (g: GrantName) => t.grantNames[g];
  return (
    <li className="card p-4" data-account={a.id}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1">
          <div className={`${ADMIN_CARD_TITLE} break-all`}>
            {a.email}
            {mine && <span className="ml-2 font-sans text-meta font-normal text-ink-3">({t.you})</span>}
            {a.off && <span className="ml-2 font-sans text-meta font-medium text-accent">{p.off}</span>}
          </div>
          {/* Its trips with its role on each, and its permissions in words: never a bare "None" (roadmap D.14, P-F28). */}
          <div className="text-meta text-ink-2 [overflow-wrap:anywhere]">{a.trips.length ? a.trips.map((m) => p.tripRole(m.trip_name, roleWord(m.role))).join(", ") : p.noTrips}</div>
          <div className="text-meta text-ink-3">{a.grants.length ? a.grants.map((g) => names(g.grant) + (g.max_trips ? ` (${g.max_trips})` : "")).join(", ") : p.noGrants}</div>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" aria-expanded={open} aria-controls={panelId} aria-label={t.manage(a.email)} onClick={() => setOpen((o) => !o)}>
          {t.grants}
        </button>
      </div>
      {open && (
        <div id={panelId} className="mt-3 grid gap-3 border-t border-line pt-3">
          {GRANT_NAMES.map((g) => (
            <GrantRow key={g} account={a} grant={g} onGrants={onGrants} />
          ))}
          <div className="border-t border-line pt-3">
            <h3 className={ADMIN_CARD_TITLE}>{p.tripsHeading}</h3>
            {a.trips.length ? (
              <ul className="divide-y divide-line">
                {a.trips.map((m) => (
                  <Membership key={m.trip_id} person={a} trip={m} onChanged={onChanged} />
                ))}
              </ul>
            ) : (
              <p className="text-meta text-ink-3">{p.noTrips}</p>
            )}
          </div>
          {!mine && (
            <div className="border-t border-line pt-3">
              <AccountSwitch person={a} onChanged={onChanged} />
            </div>
          )}
        </div>
      )}
    </li>
  );
}

function GrantRow({ account: a, grant, onGrants }: { account: AdminPerson; grant: GrantName; onGrants: (g: PortalGrant[]) => void }) {
  const t = text().admin;
  const held = a.grants.find((g) => g.grant === grant);
  const uid = useId();
  const [max, setMax] = useState(held?.max_trips ? String(held.max_trips) : "");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const revokeRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const label = t.grantNames[grant];

  useEffect(() => {
    if (confirming) cancelRef.current?.focus();
  }, [confirming]);

  const fail = (e: unknown) => {
    const refused = e instanceof ApiError && e.status === 409 ? t.lastAdmin : e instanceof ApiError && e.status === 403 ? t.forbidden : t.failed;
    setMessage({ kind: "error", text: refused });
  };
  const grantIt = async () => {
    const n = max.trim() === "" ? null : Number(max);
    if (grant === "trips.create" && n !== null && (!Number.isInteger(n) || n < 1)) {
      setMessage({ kind: "error", text: t.maxTripsHelp });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const r = await portalApi.grant(a.id, grant, grant === "trips.create" ? n : null);
      onGrants(r.grants.map((x) => ({ grant: x.grant, max_trips: x.max_trips })));
      setMessage({ kind: "ok", text: t.granted(label, a.email) });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const revokeIt = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const r = await portalApi.revoke(a.id, grant);
      onGrants(r.grants.map((x) => ({ grant: x.grant, max_trips: x.max_trips })));
      setMessage({ kind: "ok", text: t.revoked(label, a.email) });
      setConfirming(false);
    } catch (e) {
      fail(e);
      setConfirming(false);
      setTimeout(() => revokeRef.current?.focus(), 0);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-ink">{label}</div>
          <div className="text-meta text-ink-3">{t.grantHelp[grant]}</div>
        </div>
        {grant === "trips.create" && (
          <div className="w-28">
            <label className="label" htmlFor={`${uid}-max`}>
              {t.maxTrips}
            </label>
            <input id={`${uid}-max`} className="field" type="number" inputMode="numeric" min={1} max={1000} value={max} onChange={(e) => setMax(e.target.value)} aria-describedby={`${uid}-help`} />
          </div>
        )}
        {!confirming && (
          <span className="flex items-center gap-2">
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={grantIt}>
              {held ? t.save : t.grant}
            </button>
            {held && (
              <button ref={revokeRef} type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setConfirming(true)}>
                {t.revoke}
              </button>
            )}
          </span>
        )}
      </div>
      {grant === "trips.create" && (
        <p id={`${uid}-help`} className="text-meta text-ink-3">
          {t.maxTripsHelp}
        </p>
      )}
      {confirming && (
        <div role="group" aria-label={t.confirmRevoke(label, a.email)} className="rounded-xl bg-sunken p-3">
          <p className="text-sm font-medium text-ink">{t.confirmRevoke(label, a.email)}</p>
          <p className="mt-0.5 text-meta text-ink-2">{t.confirmRevokeBody}</p>
          <div className="mt-2 flex gap-2">
            <button
              ref={cancelRef}
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setConfirming(false);
                setTimeout(() => revokeRef.current?.focus(), 0);
              }}
              disabled={busy}
            >
              {t.cancel}
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={revokeIt} disabled={busy}>
              {t.revoke}
            </button>
          </div>
        </div>
      )}
      {message && (
        <p role={message.kind === "error" ? "alert" : "status"} className={message.kind === "error" ? "text-sm problem" : "text-sm text-ink-2"}>
          {message.text}
        </p>
      )}
    </div>
  );
}
