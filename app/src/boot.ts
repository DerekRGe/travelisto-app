/**
 * Getting the trip's settings into the page before anything that reads them is loaded.
 *
 * One page load shows one trip. The Worker chose the trip from the address and serves its settings at
 * GET /api/trip/settings; `bootTripSettings()` fetches them, checks them against the schema and installs them
 * (src/shared/trip-settings.ts), and only then does main.tsx import the app (src/app-main.tsx), so no module of the
 * app is evaluated before the settings exist. Reading `tripSettings()` any earlier throws, by design.
 *
 * Why an endpoint, and not the page itself: the page's text is shared work (the Worker fills in only the trip's theme, name and
 * nonce, worker/theme-delivery.ts), and the settings are the plan's own data, which the app already fetches. A request is cheap, and it needs no CSP change (`connect-src 'self'`).
 *
 * Offline: every successful fetch is kept in this origin's localStorage, and a start with no network (or no answer
 * in a few seconds) uses that copy. Browser storage is per address, so one trip's copy is never read for another.
 * The service worker's plan caches cannot hold it: the very first page load happens before the service worker is
 * controlling the page, so its request would never have been cached.
 */
import { installPageTheme } from "@/lib/trip-theme";
import { installTripSettings, parseTripSettings, type TripSettings } from "@/shared/trip-settings";


export const SETTINGS_PATH = "/api/trip/settings";
/** The copy kept for offline starts. Not trip-prefixed: the prefix is one of the settings being loaded. */
export const SETTINGS_MIRROR_KEY = "trip-settings:v1";
/** How long to wait for the network before starting from the saved copy. */
export const SETTINGS_TIMEOUT_MS = 4000;

interface Deps {
  fetch: typeof fetch;
  storage: Pick<Storage, "getItem" | "setItem">;
}

function readMirror(storage: Deps["storage"]): TripSettings | null {
  try {
    const raw = storage.getItem(SETTINGS_MIRROR_KEY);
    return raw ? parseTripSettings(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

/** The settings from the Worker, else the saved copy. Throws when there is neither. */
export async function loadTripSettings(deps: Deps = { fetch: (...a) => fetch(...a), storage: localStorage }): Promise<TripSettings> {
  try {
    const res = await deps.fetch(SETTINGS_PATH, { credentials: "same-origin", headers: { accept: "application/json" }, signal: AbortSignal.timeout(SETTINGS_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`settings answered ${res.status}`);
    const settings = parseTripSettings(await res.json());
    try {
      deps.storage.setItem(SETTINGS_MIRROR_KEY, JSON.stringify(settings));
    } catch {
      // storage full or blocked: this start works, an offline one will not
    }
    return settings;
  } catch (e) {
    const saved = readMirror(deps.storage);
    if (saved) return saved;
    throw e;
  }
}

/** The page's own title and home-screen label are the trip's, once known (the file ships a neutral one). */
function nameThePage(s: TripSettings) {
  document.title = s.shortName;
  document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute("content", s.shortName);
}

/** Load the settings, install them and the page's theme, and name the page. */
export async function bootTripSettings(deps?: Deps): Promise<TripSettings> {
  const settings = await loadTripSettings(deps);
  installTripSettings(settings);
  installPageTheme(); // the Worker put the trip's theme in the page (src/lib/trip-theme.ts)
  nameThePage(settings);
  return settings;
}
