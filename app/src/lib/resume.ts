/**
 * Reopening the installed app where you left it. A phone closes a Home Screen app that has been in the background
 * for a few minutes; opening it again starts at the manifest's start address ("/"), not the page you were on.
 * So the last address is remembered on this device, and a start at "/" soon afterwards goes back to it.
 *
 * Only the installed app (a browser tab reloads its own address), only a plain "/" start (a notification, a shared
 * link or a shortcut names its own page and wins), and only within RESUME_WINDOW_MS of the app last being on screen:
 * after longer, Home is the better start. Only the address and scroll position are kept, never what was typed.
 */
/** Not trip-prefixed: it is read before the trip's settings are loaded (src/resume-boot.ts), and browser storage is per address, so one trip's copy is never read for another. */
export const RESUME_KEY = "trip:last-place";
export const RESUME_WINDOW_MS = 30 * 60_000;

export interface Place {
  /** pathname + search + hash */
  path: string;
  /** How far down the page was scrolled. */
  y: number;
  /** When the app was last seen on that page (ms). */
  at: number;
}

/** Addresses that only make sense once: the share sheet's landing page. */
const ONE_TIME = /^\/share(\/|\?|$)/;

export function parsePlace(raw: string | null): Place | null {
  try {
    const p = JSON.parse(raw ?? "null") as Partial<Place> | null;
    if (!p || typeof p.path !== "string" || !p.path.startsWith("/") || p.path.startsWith("//") || typeof p.at !== "number") return null;
    return { path: p.path, y: typeof p.y === "number" && p.y > 0 ? p.y : 0, at: p.at };
  } catch {
    return null;
  }
}

/** Where a fresh start should go instead of Home, or null to stay. */
export function resumeTarget(opts: { launch: string; place: Place | null; now: number; standalone: boolean }): Place | null {
  const { launch, place, now, standalone } = opts;
  if (!standalone || launch !== "/" || !place) return null;
  if (place.path === "/" || ONE_TIME.test(place.path)) return null;
  const age = now - place.at;
  return age >= 0 && age <= RESUME_WINDOW_MS ? place : null;
}

function standalone(): boolean {
  const legacy = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return legacy || (typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches);
}

function read(): Place | null {
  try {
    return parsePlace(localStorage.getItem(RESUME_KEY));
  } catch {
    return null;
  }
}

/** Remember the page on screen now. Called on every navigation and whenever the app leaves the screen. */
export function rememberPlace(): void {
  try {
    const path = location.pathname + location.search + location.hash;
    if (ONE_TIME.test(path)) return;
    localStorage.setItem(RESUME_KEY, JSON.stringify({ path, y: Math.round(window.scrollY), at: Date.now() } satisfies Place));
  } catch {
    /* storage blocked: the app just starts at Home */
  }
}

/** Scroll back down once the page is tall enough (pages load their data after the first paint). Gives up after 3 s or a touch. */
function restoreScroll(y: number): void {
  if (y <= 0) return;
  const until = Date.now() + 3_000;
  let stop = false;
  const cancel = () => {
    stop = true;
  };
  window.addEventListener("touchstart", cancel, { once: true, passive: true });
  window.addEventListener("wheel", cancel, { once: true, passive: true });
  const step = () => {
    if (stop) return;
    if (document.documentElement.scrollHeight - window.innerHeight >= y) {
      window.scrollTo(0, y);
      return;
    }
    if (Date.now() < until) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/**
 * Run once, before the router reads the address (src/resume-boot.ts): puts the remembered address back, then keeps
 * the memory fresh while the app is open.
 */
export function installResume(): void {
  if (typeof window === "undefined") return;
  const launch = location.pathname + location.search + location.hash;
  const target = resumeTarget({ launch, place: read(), now: Date.now(), standalone: standalone() });
  if (target) {
    history.replaceState(null, "", target.path);
    restoreScroll(target.y);
  }
  // Leaving the screen is the last moment the phone lets us write: it may close the app without another event.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") rememberPlace();
  });
  window.addEventListener("pagehide", rememberPlace);
}
