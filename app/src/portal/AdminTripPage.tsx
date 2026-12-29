import { useCallback, useEffect, useId, useState } from "react";
import { useParams } from "react-router";
import { LANGS, nativeName, type Lang } from "@/shared/languages";
import { symbolFor } from "@/shared/currencies";
import type { AdminLook, AdminTripDetail, AdminTripSwitch } from "@/shared/portal";
import { AdminGate, AdminHeading } from "./AdminPage";
import { ADMIN_CARD_TITLE, AdminSectionTitle } from "./AdminTitles";
import { currencies, currencyName, timeZones } from "./form-state";
import { TripLife } from "./AdminTripLife";
import { WaitingTrip } from "./AdminTripsPage";
import { ApiError, portalApi } from "./api";
import { adminText, formatDate, portalLocale, text } from "./text";

/**
 * Admin → Trips → one trip (roadmap U.5a): its settings, address and attached state, look and members. A change goes through the same
 * checked write the trip's owners use (worker/trip-settings-change.ts) and is recorded with who made it. Nothing of the trip's plan,
 * bookings or journal is here: a platform admin who is not a member cannot open those.
 */
export function AdminTripPage() {
  const { id = "" } = useParams();
  return (
    <AdminGate>
      <TripAdmin key={id} id={id} />
    </AdminGate>
  );
}

type Load = { status: "loading" } | { status: "failed"; notFound: boolean } | { status: "ready"; trip: AdminTripDetail };

export function TripAdmin({ id }: { id: string }) {
  const a = adminText().trip;
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const reload = useCallback(() => {
    portalApi.adminTrip(id).then(
      (trip) => setLoad({ status: "ready", trip }),
      (e) => setLoad({ status: "failed", notFound: e instanceof ApiError && e.status === 404 }),
    );
  }, [id]);
  useEffect(reload, [reload]);
  if (load.status === "loading") return <p role="status" className="py-10 text-center text-ink-3">{text().portal.loading}</p>;
  if (load.status === "failed")
    return (
      <p role="alert" className="py-10 text-center text-ink-2">
        {load.notFound ? a.notFound : a.loadFailed}
      </p>
    );
  const trip = load.trip;
  const set = (next: AdminTripDetail) => setLoad({ status: "ready", trip: next });
  // A switch response carries the switches only: merge them into the page as it is now (a settings save may have landed meanwhile), then
  // read the page's change list again so the new change shows. Only those two parts of that read are used.
  const setSwitches = (switches: AdminTripSwitch[]) => {
    setLoad((l) => (l.status === "ready" ? { status: "ready", trip: { ...l.trip, switches } } : l));
    portalApi.adminTrip(id).then(
      (fresh) => setLoad((l) => (l.status === "ready" ? { status: "ready", trip: { ...l.trip, changes: fresh.changes } } : l)),
      () => {},
    );
  };
  return (
    <div className="space-y-8">
      <AdminHeading title={trip.settings.name} />
      <SettingsForm trip={trip} onSaved={set} />
      <Address trip={trip} onChanged={reload} />
      <Look trip={trip} onSaved={set} />
      <Members trip={trip} />
      <TripLife trip={trip} onChanged={set} />
      <Switches trip={trip} onChanged={setSwitches} />
      <Changes trip={trip} />
    </div>
  );
}

type Form = { name: string; shortName: string; start: string; end: string; timeZone: string; code: string; symbol: string; languages: Lang[] };
const formOf = (s: AdminTripDetail["settings"]): Form => ({ name: s.name, shortName: s.shortName, start: s.dates.start, end: s.dates.end, timeZone: s.timeZone, code: s.currency.code, symbol: s.currency.symbol, languages: [...s.languages] });

/** The currencies to choose from (form-state.ts `currencies`, the new-trip form's list), with the trip's own first when the list lacks it. */
const currencyChoices = (current: string): readonly string[] => {
  const all: readonly string[] = currencies();
  return current && !all.includes(current) ? [current, ...all] : all;
};

/** Only what changed, in the shape the settings route takes. */
function changeOf(was: Form, now: Form): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (now.name !== was.name) out.name = now.name;
  if (now.shortName !== was.shortName) out.shortName = now.shortName;
  if (now.start !== was.start || now.end !== was.end) out.dates = { start: now.start, end: now.end };
  if (now.timeZone !== was.timeZone) out.timeZone = now.timeZone;
  if (now.code !== was.code || now.symbol !== was.symbol) out.currency = { code: now.code.trim().toUpperCase(), symbol: now.symbol };
  if (now.languages.join() !== was.languages.join()) out.languages = LANGS.filter((l) => now.languages.includes(l));
  return out;
}

export function SettingsForm({ trip, onSaved }: { trip: AdminTripDetail; onSaved: (t: AdminTripDetail) => void }) {
  const a = adminText().trip;
  const uid = useId();
  const was = formOf(trip.settings);
  const [form, setForm] = useState<Form>(was);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [bad, setBad] = useState<string[]>([]);
  // Q.3: whether the trip's own currency is fixed (it holds money). Asked only when someone picks another currency, so the page says
  // why before anyone saves; the save is refused the same way if the trip gets money meanwhile.
  const [currencyLocked, setCurrencyLocked] = useState(false);
  const put = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));
  const change = changeOf(was, form);
  const pickCurrency = (code: string) => {
    // A new currency brings the app's own symbol for it, or its code where the app has none; the symbol stays editable.
    setForm((f) => ({ ...f, code, symbol: code === was.code ? was.symbol : symbolFor(code) }));
    if (code === was.code) return;
    portalApi.tripCurrencyLock(trip.id).then(
      (r) => {
        if (!r.locked) return;
        setCurrencyLocked(true);
        setForm((f) => ({ ...f, code: was.code, symbol: f.code === was.code ? f.symbol : was.symbol }));
      },
      () => {
        /* unknown: the save says so if it is refused */
      },
    );
  };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!Object.keys(change).length) return;
    setBusy(true);
    setMessage(null);
    setBad([]);
    try {
      const next = await portalApi.saveTripSettings(trip.id, change);
      onSaved(next);
      setForm(formOf(next.settings));
      setMessage({ kind: "ok", text: a.saved });
    } catch (err) {
      // Q.3: the trip got money in its own currency after this page was opened (or that could not be read when it was).
      if (err instanceof ApiError && err.status === 409) {
        const lockedNow = err.code === "currency_locked";
        if (lockedNow) setCurrencyLocked(true);
        setBad(lockedNow ? ["currency"] : []);
        setMessage({ kind: "error", text: lockedNow ? a.currencyLockedSave : a.conflict });
        return;
      }
      const fields = err instanceof ApiError && err.status === 400 ? Object.keys(err.fields ?? {}) : [];
      setBad(fields);
      setMessage({ kind: "error", text: fields.length ? a.invalid(fields.map((f) => a.fieldNames[f] ?? f).join(", ")) : a.failed });
    } finally {
      setBusy(false);
    }
  };
  const invalid = (f: string) => (bad.includes(f) ? true : undefined);
  const field = (k: "name" | "shortName", label: string, help?: string, errKey: string = k) => (
    <div>
      <label className="label" htmlFor={`${uid}-${k}`}>
        {label}
      </label>
      <input id={`${uid}-${k}`} className="field" value={form[k]} onChange={(e) => put(k, e.target.value)} aria-invalid={invalid(errKey)} aria-describedby={help ? `${uid}-${k}-help` : undefined} maxLength={120} />
      {help && (
        <p id={`${uid}-${k}-help`} className="mt-1 text-meta text-ink-3">
          {help}
        </p>
      )}
    </div>
  );
  return (
    <section aria-labelledby={`${uid}-h`}>
      <AdminSectionTitle id={`${uid}-h`} className="mb-1">
        {a.settings}
      </AdminSectionTitle>
      <p className="mb-3 text-meta text-ink-3">{a.settingsHelp}</p>
      <form onSubmit={save} className="card grid gap-4 p-4 sm:grid-cols-2">
        {field("name", a.name)}
        {field("shortName", a.shortName, a.shortNameHelp)}
        <div>
          <label className="label" htmlFor={`${uid}-start`}>
            {a.start}
          </label>
          <input id={`${uid}-start`} className="field" type="date" value={form.start} onChange={(e) => put("start", e.target.value)} aria-invalid={invalid("dates")} />
        </div>
        <div>
          <label className="label" htmlFor={`${uid}-end`}>
            {a.end}
          </label>
          <input id={`${uid}-end`} className="field" type="date" value={form.end} onChange={(e) => put("end", e.target.value)} aria-invalid={invalid("dates")} />
        </div>
        {/* Time zone and currency are chosen from lists, as in the new-trip form (roadmap D.14, P-F25): no typing a zone's name or a code. */}
        <div>
          <label className="label" htmlFor={`${uid}-timeZone`}>
            {a.timeZone}
          </label>
          <select id={`${uid}-timeZone`} className="field" value={form.timeZone} onChange={(e) => put("timeZone", e.target.value)} aria-invalid={invalid("timeZone")} aria-describedby={`${uid}-timeZone-help`}>
            {timeZones(was.timeZone).map((z) => (
              <option key={z} value={z}>
                {z.replaceAll("_", " ")}
              </option>
            ))}
          </select>
          <p id={`${uid}-timeZone-help`} className="mt-1 text-meta text-ink-3">
            {a.timeZoneHelp}
          </p>
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-3">
          <div className="min-w-0">
            <label className="label" htmlFor={`${uid}-code`}>
              {a.currency}
            </label>
            <select
              id={`${uid}-code`}
              className="field"
              value={form.code}
              onChange={(e) => pickCurrency(e.target.value)}
              aria-invalid={invalid("currency")}
              aria-describedby={`${uid}-code-help`}
              // Q.3: fixed once the trip holds money; the help under it says why, before anyone saves.
              disabled={currencyLocked}
            >
              {currencyChoices(was.code).map((c) => (
                <option key={c} value={c}>
                  {c} · {currencyName(c, portalLocale())}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor={`${uid}-symbol`}>
              {a.symbol}
            </label>
            <input id={`${uid}-symbol`} className="field" value={form.symbol} maxLength={6} onChange={(e) => put("symbol", e.target.value)} aria-invalid={invalid("currency")} />
          </div>
          <p id={`${uid}-code-help`} className="col-span-2 -mt-2 text-meta text-ink-3" data-testid="currency-help" data-locked={currencyLocked ? "" : undefined}>
            {currencyLocked ? a.currencyLocked : a.currencyHelp}
          </p>
        </div>
        <fieldset className="sm:col-span-2">
          <legend className="label">{a.languages}</legend>
          <div className="flex flex-wrap gap-x-4">
            {LANGS.map((l) => (
              <label key={l} className="flex min-h-11 items-center gap-2 text-sm text-ink">
                <input type="checkbox" className="size-5" checked={form.languages.includes(l)} onChange={(e) => put("languages", e.target.checked ? [...form.languages, l] : form.languages.filter((x) => x !== l))} aria-invalid={invalid("languages")} />
                {nativeName(l)}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
          <button type="submit" className="btn btn-primary" disabled={busy || !Object.keys(change).length}>
            {busy ? a.saving : a.save}
          </button>
          {message && (
            <p role={message.kind === "error" ? "alert" : "status"} className={message.kind === "error" ? "text-sm problem" : "text-sm text-ink-2"}>
              {message.text}
            </p>
          )}
        </div>
      </form>
    </section>
  );
}

function Address({ trip, onChanged }: { trip: AdminTripDetail; onChanged: () => void }) {
  const a = adminText().trip;
  const uid = useId();
  return (
    <section aria-labelledby={`${uid}-h`}>
      <AdminSectionTitle id={`${uid}-h`}>{a.address}</AdminSectionTitle>
      {trip.status === "live" ? (
        <div className="card flex flex-wrap items-center gap-x-3 gap-y-2 p-4">
          <div className="min-w-0 flex-1">
            <div className={`${ADMIN_CARD_TITLE} [overflow-wrap:anywhere]`}>{trip.hostname}</div>
            <div className="text-meta text-ink-3">{a.attached}</div>
          </div>
          <a href={trip.url} className="btn btn-secondary btn-sm" aria-describedby={`${uid}-open`}>
            {a.openTrip}
          </a>
          <p id={`${uid}-open`} className="w-full text-meta text-ink-3">
            {a.openTripHelp}
          </p>
        </div>
      ) : (
        <>
          <p className="mb-2 text-meta text-ink-3">{a.pending}</p>
          <WaitingTrip as="div" trip={{ id: trip.id, hostname: trip.hostname, name: trip.settings.name, created_at: new Date().toISOString() }} onChanged={onChanged} />
        </>
      )}
    </section>
  );
}

function Look({ trip, onSaved }: { trip: AdminTripDetail; onSaved: (t: AdminTripDetail) => void }) {
  const a = adminText().trip;
  const uid = useId();
  const [looks, setLooks] = useState<AdminLook[] | null>(null);
  const [choice, setChoice] = useState(trip.theme_id ?? "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  useEffect(() => {
    portalApi.adminLooks().then(setLooks, () => setLooks([]));
  }, []);
  const current = looks?.find((l) => l.id === trip.theme_id);
  const save = async () => {
    if (!choice) return;
    setBusy(true);
    setMessage(null);
    try {
      onSaved(await portalApi.setTripLook(trip.id, choice));
      setMessage({ kind: "ok", text: a.lookSaved });
    } catch {
      setMessage({ kind: "error", text: a.failed });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-labelledby={`${uid}-h`}>
      <AdminSectionTitle id={`${uid}-h`}>{a.look}</AdminSectionTitle>
      <div className="card grid gap-3 p-4">
        <p className="text-meta text-ink-3">
          {a.lookCurrent}: <span className="text-ink">{current?.name ?? "—"}</span>
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-0 flex-1 basis-full sm:basis-0">
            <label className="label" htmlFor={`${uid}-look`}>
              {a.lookChoose}
            </label>
            <select id={`${uid}-look`} className="field" value={choice} onChange={(e) => setChoice(e.target.value)}>
              <option value="" disabled>
                —
              </option>
              {looks?.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </div>
          <button type="button" className="btn btn-secondary" disabled={busy || !choice || choice === trip.theme_id} onClick={() => void save()}>
            {a.lookSave}
          </button>
        </div>
        {message && (
          <p role={message.kind === "error" ? "alert" : "status"} className={message.kind === "error" ? "text-sm problem" : "text-sm text-ink-2"}>
            {message.text}
          </p>
        )}
      </div>
    </section>
  );
}

function Members({ trip }: { trip: AdminTripDetail }) {
  const a = adminText().trip;
  const uid = useId();
  return (
    <section aria-labelledby={`${uid}-h`}>
      <AdminSectionTitle id={`${uid}-h`} className="mb-1">
        {a.members}
      </AdminSectionTitle>
      <p className="mb-2 text-meta text-ink-3">{a.membersHelp}</p>
      {trip.members.length ? (
        <ul className="card divide-y divide-line">
          {trip.members.map((m) => (
            <li key={m.user_id} className="flex flex-wrap items-center justify-between gap-x-3 px-4 py-2.5">
              <span className="min-w-0 [overflow-wrap:anywhere] text-ink">{m.name}</span>
              <span className="text-meta text-ink-3">{a.roles[m.role]}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-meta text-ink-3">{a.noMembers}</p>
      )}
    </section>
  );
}

/**
 * Feature switches (roadmap O.11, src/shared/switches.ts): each declared switch, the release that turns it on everywhere, and a button to
 * turn it on for this trip before then, or back off. One whose release is out is on everywhere and has no button.
 */
function Switches({ trip, onChanged }: { trip: AdminTripDetail; onChanged: (switches: AdminTripSwitch[]) => void }) {
  const a = adminText().trip;
  const uid = useId();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  if (!trip.switches) return null;
  const change = async (name: string, on: boolean) => {
    setBusy(true);
    setMessage(null);
    try {
      onChanged(await portalApi.setTripSwitch(trip.id, name, on));
      setMessage({ kind: "ok", text: on ? a.switchTurnedOn : a.switchTurnedOff });
    } catch {
      setMessage({ kind: "error", text: a.failed });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-labelledby={`${uid}-h`}>
      <AdminSectionTitle id={`${uid}-h`} className="mb-1">
        {a.switches}
      </AdminSectionTitle>
      <p className="mb-2 text-meta text-ink-3">{a.switchesHelp}</p>
      {trip.switches.length ? (
        <ul className="card divide-y divide-line">
          {trip.switches.map((s) => (
            <li key={s.name} data-switch={s.name} className="grid gap-2 px-4 py-3 sm:flex sm:items-center sm:justify-between sm:gap-4">
              <div className="min-w-0">
                <p className="[overflow-wrap:anywhere] text-ink">{s.what}</p>
                <p className="text-meta text-ink-3">
                  <code>{s.name}</code> · {s.released ? a.switchReleased(s.release) : s.early ? a.switchEarly(s.release) : a.switchWaiting(s.release)}
                </p>
              </div>
              {!s.released && (
                <button type="button" className="btn btn-secondary shrink-0" disabled={busy} onClick={() => void change(s.name, !s.early)}>
                  {s.early ? a.switchTurnOff : a.switchTurnOn}
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-meta text-ink-3">{a.noSwitches}</p>
      )}
      {message && (
        <p role={message.kind === "error" ? "alert" : "status"} className={message.kind === "error" ? "mt-2 text-sm problem" : "mt-2 text-sm text-ink-2"}>
          {message.text}
        </p>
      )}
    </section>
  );
}

function Changes({ trip }: { trip: AdminTripDetail }) {
  const a = adminText().trip;
  const uid = useId();
  if (!trip.changes.length) return null;
  return (
    <section aria-labelledby={`${uid}-h`}>
      <AdminSectionTitle id={`${uid}-h`}>{a.changes}</AdminSectionTitle>
      <ul className="grid gap-1 text-meta text-ink-2">
        {trip.changes.map((c) => (
          <li key={`${c.at}-${c.action}`}>
            {formatDate(c.at)} · {a.changeNames[c.action] ?? c.action}
            {c.fields.length ? ` (${c.fields.map((f) => a.fieldNames[f] ?? f).join(", ")})` : ""}
          </li>
        ))}
      </ul>
    </section>
  );
}
