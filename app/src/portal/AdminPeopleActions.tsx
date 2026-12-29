import { useEffect, useId, useRef, useState } from "react";
import { LANGS, nativeName, type Lang } from "@/shared/languages";
import type { AdminPerson, AdminPeople, PortalRole } from "@/shared/portal";
import { AdminSectionTitle } from "./AdminTitles";
import { ApiError, portalApi } from "./api";
import { adminText, portalLang } from "./text";

type Message = { kind: "ok" | "error"; text: string } | null;
const ROLES: PortalRole[] = ["owner", "traveler", "follower"];

function Note({ message }: { message: Message }) {
  if (!message) return null;
  return (
    <p role={message.kind === "error" ? "alert" : "status"} className={message.kind === "error" ? "text-sm problem" : "text-sm text-ink-2"}>
      {message.text}
    </p>
  );
}

/** A yes-or-no question before something that cannot simply be pressed again: Cancel takes the focus, so Enter never confirms by accident. */
function Confirm({ title, body, yes, busy, onYes, onNo }: { title: string; body: string; yes: string; busy: boolean; onYes: () => void; onNo: () => void }) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => cancelRef.current?.focus(), []);
  return (
    <div role="group" aria-label={title} className="rounded-xl bg-sunken p-3">
      <p className="text-sm font-medium text-ink">{title}</p>
      <p className="mt-0.5 text-meta text-ink-2">{body}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button ref={cancelRef} type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={onNo}>
          {adminText().people.cancel}
        </button>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={onYes}>
          {yes}
        </button>
      </div>
    </div>
  );
}

/** One trip an account is on: its role (changed at once) and, behind a question, removing it from the trip. */
export function Membership({ person, trip, onChanged }: { person: AdminPerson; trip: AdminPerson["trips"][number]; onChanged: () => void }) {
  const a = adminText().people;
  const roles = adminText().trip.roles;
  const uid = useId();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const fail = (e: unknown) => setMessage({ kind: "error", text: e instanceof ApiError && e.status === 409 ? a.lastOwner : a.failed });
  const setRole = async (role: PortalRole) => {
    setBusy(true);
    setMessage(null);
    try {
      await portalApi.setMemberRole(trip.trip_id, person.id, role);
      setMessage({ kind: "ok", text: a.roleSaved });
      onChanged();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await portalApi.removeMember(trip.trip_id, person.id);
      setAsking(false);
      onChanged();
    } catch (e) {
      setAsking(false);
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="grid gap-2 py-2" data-membership={trip.trip_id}>
      <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1">
          <label className="label" htmlFor={`${uid}-role`}>
            {a.roleOn(trip.trip_name)}
          </label>
          <select id={`${uid}-role`} className="field" value={trip.role} disabled={busy} onChange={(e) => void setRole(e.target.value as PortalRole)}>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {roles[r]}
              </option>
            ))}
          </select>
        </div>
        {!asking && (
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} aria-label={a.removeFrom(trip.trip_name)} onClick={() => setAsking(true)}>
            {a.remove}
          </button>
        )}
      </div>
      {asking && <Confirm title={a.removeTitle(person.email, trip.trip_name)} body={a.removeBody} yes={a.remove} busy={busy} onYes={() => void remove()} onNo={() => setAsking(false)} />}
      <Note message={message} />
    </li>
  );
}

/** Turning an account off (behind a question) or on again. */
export function AccountSwitch({ person, onChanged }: { person: AdminPerson; onChanged: () => void }) {
  const a = adminText().people;
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const turn = async (off: boolean) => {
    setBusy(true);
    setMessage(null);
    try {
      await (off ? portalApi.turnOff(person.id) : portalApi.turnOn(person.id));
      setMessage({ kind: "ok", text: off ? a.offDone : a.onDone });
      onChanged();
    } catch (e) {
      const code = e instanceof ApiError ? e.code : undefined;
      setMessage({ kind: "error", text: code === "last_admin" ? a.lastAdminOff : code === "last_owner" ? a.lastOwnerOff : a.failed });
    } finally {
      setBusy(false);
      setAsking(false);
    }
  };
  return (
    <div className="grid gap-2">
      {!asking && (
        <div>
          {person.off ? (
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void turn(false)}>
              {a.turnOn}
            </button>
          ) : (
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setAsking(true)}>
              {a.turnOff}
            </button>
          )}
        </div>
      )}
      {asking && <Confirm title={a.offTitle(person.email)} body={a.offBody} yes={a.turnOff} busy={busy} onYes={() => void turn(true)} onNo={() => setAsking(false)} />}
      <Note message={message} />
    </div>
  );
}

/** Invite an address to any trip, with any role, as the trip's owner would (the Worker sends the same email). */
export function InviteForm({ trips, onSent }: { trips: AdminPeople["trips"]; onSent: () => void }) {
  const a = adminText().people.invite;
  const roles = adminText().trip.roles;
  const uid = useId();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [trip, setTrip] = useState(trips[0]?.id ?? "");
  const [role, setRole] = useState<PortalRole>("traveler");
  const [lang, setLang] = useState<Lang>(portalLang());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      await portalApi.inviteToTrip(trip, { email: email.trim(), name: name.trim(), role, lang });
      setMessage({ kind: "ok", text: a.sent(email.trim()) });
      setEmail("");
      setName("");
      onSent();
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      setMessage({ kind: "error", text: status === 502 ? a.notEmailed : status === 409 ? a.already : status === 400 ? a.invalid : adminText().people.failed });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-labelledby={`${uid}-h`}>
      <AdminSectionTitle id={`${uid}-h`}>{a.heading}</AdminSectionTitle>
      <form onSubmit={send} className="card grid gap-3 p-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor={`${uid}-email`}>
            {a.email}
          </label>
          <input id={`${uid}-email`} className="field" type="email" autoComplete="off" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor={`${uid}-name`}>
            {a.name}
          </label>
          <input id={`${uid}-name`} className="field" required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor={`${uid}-trip`}>
            {a.trip}
          </label>
          <select id={`${uid}-trip`} className="field" value={trip} onChange={(e) => setTrip(e.target.value)}>
            {trips.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label" htmlFor={`${uid}-role`}>
            {a.role}
          </label>
          <select id={`${uid}-role`} className="field" value={role} onChange={(e) => setRole(e.target.value as PortalRole)}>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {roles[r]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label" htmlFor={`${uid}-lang`}>
            {a.lang}
          </label>
          <select id={`${uid}-lang`} className="field" value={lang} onChange={(e) => setLang(e.target.value as Lang)}>
            {LANGS.map((l) => (
              <option key={l} value={l}>
                {nativeName(l)}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
          <button type="submit" className="btn btn-primary" disabled={busy || !trip}>
            {busy ? a.sending : a.send}
          </button>
          <Note message={message} />
        </div>
      </form>
    </section>
  );
}
