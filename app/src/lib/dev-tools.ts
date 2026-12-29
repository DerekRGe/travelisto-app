/**
 * The page's side of the local preview's developer panel (no React here: main.tsx loads it before the app) (roadmap O.2 and O.3). The Worker answers `GET /api/dev/state` only where
 * worker/dev.ts allows it, so on a deployed app the answer is 404, nothing is stored, and the panel never draws. A public hostname does not
 * even ask (the one condition the page can check for itself).
 *
 * The chosen day lives in src/shared/dev-clock.ts: the Worker reads the same value from a cookie, so what it decides by date and what
 * the page shows agree.
 */
import { setDevToday } from "@/shared/dev-clock";
import { isLocalHostname } from "@/shared/local-host";

/** A sample account and the access the app's own rules give it on this trip (worker/dev-routes.ts `devAccounts`). */
export interface DevAccount {
  email: string;
  name: string;
  /** null: not on this trip. */
  role: "owner" | "traveler" | "follower" | null;
  admin: boolean;
}

export interface DevState {
  /** The day the developer chose (a trip-calendar date), or null for the real one. */
  today: string | null;
  /** The email this page is signed in as, or null. */
  as: string | null;
  /** One sample account for each kind of access. */
  accounts: DevAccount[];
  /** The trips the preview seeded, one per fixture trip (worker/dev-routes.ts `devTrips`); `here` is this page's. */
  trips?: DevTrip[];
}

/** A trip this machine serves: its name, its hostname, and whether this page is on it. */
export interface DevTrip {
  name: string;
  host: string;
  here: boolean;
}

/**
 * The address that opens another of the preview's trips as the account chosen in the bar: cookies are per host, so it goes through that trip's
 * own `/api/dev/adopt` (as the portal link does), to its front page. The chosen day is not carried: each trip has its own dates.
 */
export function tripHandoff(host: string, dev: DevState | null = state, here: Location | URL = location): string {
  const url = new URL(`${here.protocol}//${host}${here.port ? `:${here.port}` : ""}/`);
  if (!dev?.as) return url.href;
  url.pathname = "/api/dev/adopt";
  url.searchParams.set("email", dev.as);
  url.searchParams.set("to", "/");
  return url.href;
}

let state: DevState | null = null;
const listeners = new Set<() => void>();
const set = (next: DevState | null) => {
  state = next;
  setDevToday(next?.today ?? null);
  for (const f of [...listeners]) f();
};

/** Asks the Worker once, before the app starts. Never throws: no answer means no panel. */
export async function bootDevTools(host: string = location.hostname): Promise<void> {
  if (!isLocalHostname(host)) return;
  try {
    const res = await fetch("/api/dev/state", { credentials: "same-origin", headers: { accept: "application/json" } });
    if (res.ok) set((await res.json()) as DevState);
  } catch {
    // no answer: no panel
  }
}

/** The panel's state now, or null where there is no panel. */
export const devState = (): DevState | null => state;

/** Runs `f` when the state changes. Returns the cleanup. */
export function onDevState(f: () => void): () => void {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
}

/**
 * Signs the page in as a sample account (null: the default one) through the existing local identity shortcut, then reloads: everything the page
 * holds was read as the last account. Resolves false when the Worker refused (a reload is the only success).
 */
export async function chooseAccount(email: string | null): Promise<boolean> {
  try {
    const res = await fetch("/api/dev/user", { method: "PUT", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) });
    if (!res.ok) return false;
    // With a device frame the page above stays and only the frame is read again as the new account.
    if (reloadFrame()) {
      if (state) set({ ...state, as: email ?? state.accounts[0]?.email ?? null });
      return true;
    }
    location.reload();
    return true;
  } catch {
    return false;
  }
}

/** Sets the day the app thinks it is (null: the real day). Resolves false when the Worker refused. */
export async function chooseDay(date: string | null): Promise<boolean> {
  try {
    const res = await fetch("/api/dev/today", { method: "PUT", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ date }) });
    if (!res.ok) return false;
    set((await res.json()) as DevState);
    reloadFrame();
    return true;
  } catch {
    return false;
  }
}

/**
 * The link to the portal (or a page on it), made to carry the account chosen in the bar there: cookies are per host, and the portal is another
 * host from the trip, so the link goes through the portal's own `/api/dev/adopt` (worker/dev-routes.ts), which sets its cookie and carries on to
 * `path`. Where there are no developer tools (a deployed app) it is the plain address.
 */
export function portalHandoff(portalUrl: string, path: string, dev: DevState | null = state): string {
  const plain = path === "/" ? portalUrl : new URL(path.replace(/^\//, ""), portalUrl).href;
  if (!dev?.as) return plain;
  const url = new URL("/api/dev/adopt", portalUrl);
  url.searchParams.set("email", dev.as);
  url.searchParams.set("to", path);
  return url.href;
}

// A frame reloads when the day or the account changes: the page above says so through here.
const frameReloaders = new Set<() => void>();

/** Registers the frame that wants to be reloaded. Returns the cleanup. */
export function onFrameReload(f: () => void): () => void {
  frameReloaders.add(f);
  return () => {
    frameReloaders.delete(f);
  };
}

/** Reloads the frame, if there is one. False when there is none (the caller reloads the page itself). */
export function reloadFrame(): boolean {
  for (const f of [...frameReloaders]) f();
  return frameReloaders.size > 0;
}
