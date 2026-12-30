import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import type { NewTripSetup } from "@/shared/portal";
import type { CreatedTrip } from "@/shared/trip-setup";
import { canCreate, usePortal } from "./PortalApp";
import { SetupForm } from "./SetupForm";
import { portalApi } from "./api";
import { byHandText, newTripText, profileText, text } from "./text";

/**
 * New trip (roadmap 4.1): the setup form for an account that may create trips, and, once it is made, a page with the trip's address,
 * who was invited and what happens next. The Worker refuses `POST /api/portal/trips` to anyone else, and the button that leads here
 * is not shown to them; someone who opens the address without the grant sees a way back and nothing else.
 */
export function NewTripPage() {
  const { state, refresh } = usePortal();
  const t = newTripText();
  const portal = text().portal;
  const allowed = state.status === "ready" && canCreate(state.data);
  const [setup, setSetup] = useState<NewTripSetup | "failed" | null>(null);
  const [done, setDone] = useState<CreatedTrip | null>(null);

  useEffect(() => {
    if (!allowed) return;
    let live = true;
    portalApi.newTrip().then(
      (r) => live && setSetup(r),
      () => live && setSetup("failed"),
    );
    return () => {
      live = false;
    };
  }, [allowed]);

  if (state.status === "loading")
    return (
      <p role="status" className="py-10 text-center text-ink-3">
        {portal.loading}
      </p>
    );
  if (!allowed)
    return (
      <div className="mx-auto max-w-md space-y-4 py-10 text-center">
        <h1 className="font-display text-display font-medium tracking-tight text-ink">{portal.heading}</h1>
        <Link to="/" className="btn btn-secondary">
          {t.back}
        </Link>
      </div>
    );
  if (done)
    return (
      <Created
        trip={done}
        // No assistant works on it, the host's doing or its owner's choice: as the trip is stored, which on a retry may differ from the form.
        byHand={(!!setup && setup !== "failed" && setup.by_hand === true) || done.assistantOff}
        onChanged={(c) => {
          setDone(c);
          refresh();
        }}
      />
    );
  return (
    <div className="mx-auto max-w-xl space-y-5">
      <div>
        <h1 className="font-display text-display font-medium tracking-tight text-ink">{t.title}</h1>
        <p className="mt-1 text-copy text-ink-2">{t.lede}</p>
      </div>
      {setup === null && (
        <p role="status" className="py-6 text-center text-ink-3">
          {portal.loading}
        </p>
      )}
      {setup === "failed" && (
        <div className="py-6 text-center">
          <p role="alert" className="text-ink-2">
            {portal.loadFailed}
          </p>
          <button type="button" className="btn btn-secondary mt-4" onClick={() => location.reload()}>
            {portal.retry}
          </button>
        </div>
      )}
      {setup && setup !== "failed" && (
        <SetupForm
          setup={setup}
          looksFailed={false}
          onCreated={(c) => {
            setDone(c);
            refresh();
          }}
        />
      )}
    </div>
  );
}

/** The page after a trip is made: its address, who was invited, who was not, and what comes next. */
function Created({ trip, byHand, onChanged }: { trip: CreatedTrip; byHand: boolean; onChanged: (c: CreatedTrip) => void }) {
  const t = newTripText();
  const roles = text().roles;
  const heading = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState(false);
  const [still, setStill] = useState(false);
  const live = trip.status === "live";
  const title = trip.name;

  useEffect(() => {
    heading.current?.focus();
  }, []);

  const retry = async () => {
    setBusy(true);
    setStill(false);
    try {
      const r = await portalApi.retryAddress(trip.id);
      onChanged(r);
      if (r.status !== "live") setStill(true);
    } catch {
      setStill(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <div>
        <h1 ref={heading} tabIndex={-1} className="font-display text-display font-medium tracking-tight text-ink outline-none">
          {live ? t.doneTitle(title) : t.pendingTitle(title)}
        </h1>
        {trip.existing && <p className="mt-1 text-meta text-ink-3">{t.existing}</p>}
        {Boolean(trip.filesFailed) && (
          <p role="alert" className="mt-1 text-sm problem">
            {profileText().resources.filesFailed(trip.filesFailed ?? 0)}
          </p>
        )}
      </div>

      {live ? (
        <section className="card grid gap-2 p-4" aria-labelledby="addr-h">
          <h2 id="addr-h" className="text-sm font-semibold text-ink-2">
            {t.doneBody}
          </h2>
          <a href={trip.url} className="hit text-lead font-semibold break-all text-accent underline">
            {trip.url}
          </a>
        </section>
      ) : (
        <section className="card grid gap-3 p-4" aria-labelledby="addr-h">
          <h2 id="addr-h" className="text-sm font-semibold text-ink-2">
            {t.pendingCard}
          </h2>
          <p className="text-copy text-ink-2">{t.pendingBody}</p>
          <p className="text-meta break-all text-ink-3">{trip.hostname}</p>
          <div>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={retry}>
              {busy ? t.pendingRetrying : t.pendingRetry}
            </button>
          </div>
          {still && (
            <p role="alert" className="text-sm problem">
              {t.pendingStill}
            </p>
          )}
        </section>
      )}

      {trip.invited.length > 0 && (
        <section aria-labelledby="inv-h">
          <h2 id="inv-h" className="mb-1 text-sm font-semibold text-ink-2">
            {t.invited}
          </h2>
          <ul className="grid gap-1 text-copy text-ink">
            {trip.invited.map((p) => (
              <li key={`${p.name}-${p.role}`} className="[overflow-wrap:anywhere]">
                {p.emailed ? t.invitedEmailed(p.name, roles[p.role]) : t.invitedNoMail(p.name, roles[p.role])}
              </li>
            ))}
          </ul>
        </section>
      )}
      {trip.notInvited.length > 0 && (
        <section aria-labelledby="not-h">
          <h2 id="not-h" className="mb-1 text-sm font-semibold text-ink-2">
            {t.notInvited}
          </h2>
          <ul className="grid gap-1 text-copy text-ink">
            {trip.notInvited.map((p) => (
              <li key={p.name} className="[overflow-wrap:anywhere]">{`${p.name} ${t.notInvitedReasons[p.reason]}`}</li>
            ))}
          </ul>
          <p className="mt-1 text-meta text-ink-3">{t.notInvitedHelp}</p>
        </section>
      )}

      <section aria-labelledby="next-h">
        <h2 id="next-h" className="mb-1 text-sm font-semibold text-ink-2">
          {t.nextHeading}
        </h2>
        <ul className="grid list-disc gap-1 pl-5 text-copy text-ink-2">
          <li>{byHand ? byHandText().newTripNext : t.next1}</li>
          <li>{t.next2}</li>
          <li>{t.next3}</li>
        </ul>
      </section>

      <div className="flex flex-wrap gap-3">
        {live && (
          <a href={trip.url} className="btn btn-primary">
            {t.openTrip}
          </a>
        )}
        <Link to="/" className="btn btn-secondary">
          {t.toTrips}
        </Link>
      </div>
    </div>
  );
}
