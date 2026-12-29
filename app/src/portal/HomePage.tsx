import { Mail, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import type { PortalInvitation, PortalTripCard } from "@/shared/portal";
import { canCreate, usePortal } from "./PortalApp";
import { NextTripCard, TripCard } from "./TripCard";
import { ApiError, portalApi } from "./api";
import { formatDate, text } from "./text";
import { localToday, nextTrip } from "./when";

/**
 * The two kinds of trip a person has: the ones they go on (they own it or travel on it) and the ones they follow along with from home
 * (family and friends). The page shows one kind at a time.
 */
export type TripView = "going" | "following";

/** Sign out and start again at the front door; whatever went wrong, the reload shows sign-in if the session ended. */
async function signOut() {
  try {
    await portalApi.signOut();
  } catch {
    // the reload below shows what is true
  }
  location.assign("/");
}
export const splitTrips = (trips: readonly PortalTripCard[]): Record<TripView, PortalTripCard[]> => ({
  going: trips.filter((t) => t.role !== "follower"),
  following: trips.filter((t) => t.role === "follower"),
});
const VIEWS: TripView[] = ["going", "following"];

export function HomePage() {
  const { state, reload, refresh } = usePortal();
  const t = text().portal;
  if (state.status === "loading")
    return (
      <p role="status" className="py-10 text-center text-ink-3">
        {t.loading}
      </p>
    );
  if (state.status === "failed")
    return (
      <div className="py-10 text-center">
        <p role="alert" className="text-ink-2">
          {t.loadFailed}
        </p>
        <button type="button" className="btn btn-secondary mt-4" onClick={reload}>
          {t.retry}
        </button>
      </div>
    );
  return <Trips trips={state.data.trips} email={state.data.email} create={canCreate(state.data)} onJoined={refresh} />;
}

function Trips({ trips, email, create, onJoined }: { trips: PortalTripCard[]; email: string; create: boolean; onJoined: () => void }) {
  const t = text().portal;
  const groups = splitTrips(trips);
  const both = groups.going.length > 0 && groups.following.length > 0;
  const [params, setParams] = useSearchParams();
  // The view is in the address (`?view=following`), so a reload or a shared link keeps it. With one kind only, that one shows.
  const asked = params.get("view") === "following" ? "following" : "going";
  const view: TripView = both ? asked : groups.going.length > 0 ? "going" : "following";
  const [invites, reloadInvites] = useInvitations();
  const tabs = useRef<Record<TripView, HTMLButtonElement | null>>({ going: null, following: null });
  const choose = (v: TripView, focus = false) => {
    setParams(v === "going" ? {} : { view: v }, { replace: true });
    if (focus) tabs.current[v]?.focus();
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const i = VIEWS.indexOf(view);
    const to = e.key === "Home" ? 0 : e.key === "End" ? VIEWS.length - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + VIEWS.length) % VIEWS.length;
    choose(VIEWS[to], true);
  };
  const label: Record<TripView, string> = { going: t.myTrips, following: t.following };
  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3 pt-4 sm:pt-8">
        <h1 className="font-display text-4xl leading-[1.05] font-medium tracking-[-0.02em] text-ink sm:text-5xl">{t.heading}</h1>
        {create && (
          <Link to="/new" className="btn btn-primary">
            <Plus size={16} aria-hidden /> {t.newTrip}
          </Link>
        )}
      </div>

      {invites.length > 0 && (
        <section aria-label={t.invitations}>
          <ul className="grid gap-3 sm:grid-cols-2">
            {invites.map((i) => (
              <InvitationRow
                key={i.id}
                invitation={i}
                onJoined={() => {
                  reloadInvites();
                  onJoined();
                }}
              />
            ))}
          </ul>
        </section>
      )}

      {trips.length === 0 && invites.length === 0 && (
        <div className="card px-6 py-12 text-center sm:py-14">
          <h2 className="font-display text-2xl font-medium text-ink">{t.noTripsHeading}</h2>
          <p className="mx-auto mt-2 max-w-sm text-copy leading-relaxed text-ink-2">{create ? t.noTripsCreate : t.noTripsBody}</p>
          {/* The commonest reason for an empty page: signed in with another address than the one invited (P-F30). */}
          <p className="mx-auto mt-4 max-w-sm text-sm leading-relaxed text-ink-2 [overflow-wrap:anywhere]">
            {t.signedInHint(email)}
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            <button type="button" className="btn btn-secondary" onClick={signOut}>
              {t.signOut}
            </button>
            <Link to="/help" className="btn btn-ghost">
              {t.help}
            </Link>
          </div>
        </div>
      )}

      {both && (
        <div role="tablist" aria-label={t.whichTrips} className="view-switch" onKeyDown={onKey}>
          {VIEWS.map((v) => (
            <button
              key={v}
              ref={(el) => {
                tabs.current[v] = el;
              }}
              type="button"
              role="tab"
              id={`view-${v}`}
              aria-selected={view === v}
              aria-controls="view-panel"
              tabIndex={view === v ? 0 : -1}
              onClick={() => choose(v)}
            >
              {label[v]}
              <span className="view-count" aria-hidden>
                {groups[v].length}
              </span>
            </button>
          ))}
        </div>
      )}

      {trips.length > 0 &&
        (both ? (
          <div role="tabpanel" id="view-panel" aria-labelledby={`view-${view}`}>
            <TripList trips={groups[view]} />
          </div>
        ) : (
          <section aria-label={label[view]}>
            {/* Someone who only follows trips has no switch to say so: the list says it (P-F9). */}
            {view === "following" && <h2 className="mb-3 font-display text-xl font-medium text-ink">{t.followingHeading}</h2>}
            <TripList trips={groups[view]} />
          </section>
        ))}
    </div>
  );
}

/** One kind of trip: the next of them first, in its own colours, then the rest. */
function TripList({ trips }: { trips: PortalTripCard[] }) {
  const t = text().portal;
  const today = localToday();
  const next = nextTrip(trips, today);
  const rest = trips.filter((x) => x !== next);
  return (
    <div className="space-y-4">
      {next && (
        <section aria-label={t.nextUp}>
          <NextTripCard trip={next} today={today} />
        </section>
      )}
      {rest.length > 0 && (
        <ul className="grid gap-3 sm:grid-cols-2">
          {rest.map((x) => (
            <TripCard key={x.id} trip={x} today={today} />
          ))}
        </ul>
      )}
    </div>
  );
}

/** The pending invitations to this account's address. A failed load shows none: the trips list is the page. */
function useInvitations(load: () => Promise<PortalInvitation[]> = portalApi.invitations): [PortalInvitation[], () => void] {
  const [list, setList] = useState<PortalInvitation[]>([]);
  const [n, setN] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: n is the "load again" counter
  useEffect(() => {
    let live = true;
    load().then(
      (r) => live && setList(r),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [load, n]);
  return [list, () => setN((x) => x + 1)];
}

function InvitationRow({ invitation: i, onJoined }: { invitation: PortalInvitation; onJoined: () => void }) {
  const t = text();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const accept = async () => {
    setBusy(true);
    setError(null);
    try {
      await portalApi.accept(i.id);
      onJoined(); // the trip now shows under Shared with me, and this row goes
    } catch (e) {
      setError(e instanceof ApiError && e.code === "name_taken" ? t.portal.nameTaken : t.portal.acceptFailed);
      setBusy(false);
    }
  };
  return (
    <li className="trip-row trip-row-static flex-wrap">
      <span className="grid size-11 flex-none place-items-center rounded-xl bg-sunken text-ink-3" aria-hidden>
        <Mail size={20} strokeWidth={1.8} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="trip-name">{i.trip_name}</div>
        <div className="trip-meta">
          {i.invited_by ? `${t.portal.invitedBy(i.invited_by)} ` : ""}
          {t.portal.invitedAs(t.roles[i.role])} · {t.portal.expires(formatDate(i.expires_at))}
        </div>
        {error && (
          <p role="alert" className="mt-1 text-sm problem">
            {error}
          </p>
        )}
      </div>
      <button type="button" className="btn btn-primary" onClick={accept} disabled={busy}>
        {busy ? t.portal.accepting : t.portal.accept}
      </button>
    </li>
  );
}
