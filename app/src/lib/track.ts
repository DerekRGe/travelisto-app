/**
 * First-party usage events (worker/events.ts, migration 0031). No third-party service, no cookies, no ids.
 *
 *   track("vote.set")                 an action: `noun.verb`, lower case, a slug (see EVENT_NAME)
 *   trackView("/itinerary/:date")     a page view: the route PATTERN, never the address (PageViews.tsx calls it)
 *
 * Events wait in memory and go out in one small POST after a few seconds and when the page is hidden. Offline,
 * the buffer keeps the newest MAX_BUFFER and drops the oldest; nothing is written to disk, so a closed app
 * forgets what it held. Everything here is best effort: it never throws and never waits for the network.
 * The worker takes who and which role from the session; the `session` below is random per launch.
 */
import { lang } from "@/i18n";
import { tripToday } from "./dates";
import { countdown } from "./trip";

/** What an event name must look like: `vote.set`, `journal.post`, `view`. The worker checks the same pattern. */
export const EVENT_NAME = /^[a-z][a-z0-9_.:-]{0,39}$/;
/** A route pattern: slashes, letters, digits and `:param` / `*`. No query string. */
export const ROUTE_PATTERN = /^\/[A-Za-z0-9_:/*.-]{0,80}$/;
export const MAX_BUFFER = 200;
export const MAX_BATCH = 50;
export const FLUSH_AFTER_MS = 5000;
const ENDPOINT = "/api/events";

export interface TrackEvent {
  kind: "view" | "action";
  name: string;
  path?: string;
  detail?: string;
  phase?: "before" | "during" | "after";
  day?: number | null;
  session: string;
  device: "phone" | "tablet" | "desktop";
  lang: string;
  standalone: boolean;
  online: boolean;
}
type Held = TrackEvent & { t: number };

let enabled = typeof import.meta !== "undefined" && import.meta.env?.MODE !== "test";
let buffer: Held[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let installed = false;
let currentPath: string | undefined;
let sessionId: string | undefined;

/** Tests turn tracking on (it is off under vitest so no test sends anything). */
export function setTrackingEnabled(on: boolean) {
  enabled = on;
}
/** Tests: forget everything held and the launch id. */
export function resetTracking() {
  buffer = [];
  if (timer) clearTimeout(timer);
  timer = undefined;
  currentPath = undefined;
  sessionId = undefined;
}
/** What is waiting to be sent (tests). */
export const pendingEvents = (): readonly Held[] => buffer;

const launchId = () => (sessionId ??= Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => (b % 36).toString(36)).join(""));

/**
 * The route pattern of an address: each segment that is a route parameter's value becomes `:name`, and a
 * splat (`*`) keeps only its first segment (`/prepare/apps` → `/prepare/*`). Anything odd becomes `/*`.
 */
export function routePattern(pathname: string, params: Record<string, string | undefined> = {}): string {
  const segs = pathname.split("/").filter(Boolean);
  if (!segs.length) return "/";
  const splat = params["*"];
  const named = Object.entries(params).filter(([k, v]) => k !== "*" && v);
  let out: string[];
  if (splat) {
    const keep = Math.max(0, segs.length - splat.split("/").filter(Boolean).length);
    out = [...segs.slice(0, keep), ...(keep === 0 ? [segs[0]] : []), "*"];
  } else out = segs;
  out = out.map((s) => {
    let decoded = s;
    try {
      decoded = decodeURIComponent(s);
    } catch {
      /* keep as is */
    }
    const hit = named.find(([, v]) => v === s || v === decoded);
    return hit ? `:${hit[0]}` : s;
  });
  const p = `/${out.join("/")}`;
  return ROUTE_PATTERN.test(p) ? p : "/*";
}

/** `?tab=map&open=…` → `tab:map:open`: the tab's value (a slug) and only the NAME of the open sheet's parameter. */
export function viewDetail(search: string): string | undefined {
  const q = new URLSearchParams(search);
  const tab = q.get("tab")?.toLowerCase();
  const parts = [tab && /^[a-z][a-z0-9_-]{0,19}$/.test(tab) ? `tab:${tab}` : "", q.has("open") ? "open" : ""].filter(Boolean);
  return parts.length ? parts.join(":") : undefined;
}

const deviceClass = (): TrackEvent["device"] => {
  const w = typeof window === "undefined" ? 0 : window.innerWidth;
  return w < 640 ? "phone" : w < 1024 ? "tablet" : "desktop";
};
const isStandalone = () => {
  try {
    return window.matchMedia?.("(display-mode: standalone)").matches === true || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  } catch {
    return false;
  }
};

function add(kind: TrackEvent["kind"], name: string, path: string | undefined, detail: string | undefined) {
  try {
    if (!enabled || !EVENT_NAME.test(name)) return;
    if (path && !ROUTE_PATTERN.test(path)) path = undefined;
    if (detail && !EVENT_NAME.test(detail)) detail = undefined;
    const c = countdown(tripToday());
    buffer.push({
      kind,
      name,
      path,
      detail,
      phase: c.phase,
      day: c.phase === "during" ? c.day : null,
      session: launchId(),
      device: deviceClass(),
      lang: lang(),
      standalone: isStandalone(),
      online: typeof navigator === "undefined" ? true : navigator.onLine !== false,
      t: Date.now(),
    });
    if (buffer.length > MAX_BUFFER) buffer = buffer.slice(-MAX_BUFFER);
    install();
    if (buffer.length >= MAX_BATCH) void flush();
    else if (!timer) timer = setTimeout(() => void flush(), FLUSH_AFTER_MS);
  } catch {
    /* tracking never breaks the app */
  }
}

/** An action someone took. `props.detail` is a short slug (a tab or kind), never text, an id or a number from the plan. */
export function track(name: string, props?: { detail?: string }) {
  add("action", name, currentPath, props?.detail);
}

/** A page view of a route pattern. Actions that follow carry this path. */
export function trackView(path: string, detail?: string) {
  currentPath = path;
  add("view", "view", path, detail);
}

/** Send what is waiting. `beacon`: the page is going away, so use sendBeacon (survives it). */
export async function flush(beacon = false): Promise<void> {
  if (timer) clearTimeout(timer);
  timer = undefined;
  try {
    if (!enabled || !buffer.length || (typeof navigator !== "undefined" && navigator.onLine === false)) return;
    const sending = buffer.splice(0, MAX_BATCH);
    const at = Date.now();
    const body = JSON.stringify({ events: sending.map(({ t, ...e }) => ({ ...e, ago: Math.max(0, Math.min(at - t, 7 * 86_400_000 - 1)) })) });
    if (buffer.length) timer = setTimeout(() => void flush(), FLUSH_AFTER_MS);
    if (beacon && typeof navigator.sendBeacon === "function" && navigator.sendBeacon(ENDPOINT, new Blob([body], { type: "application/json" }))) return;
    try {
      const res = await fetch(ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: body.length < 60_000, credentials: "same-origin" });
      // A refusal for good (4xx other than 408/429) drops the batch; the rest tries again later.
      if (res.ok || (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429)) return;
    } catch {
      /* offline or blocked: keep them */
    }
    buffer = [...sending, ...buffer].slice(-MAX_BUFFER);
  } catch {
    /* never throws */
  }
}

function install() {
  if (installed || typeof document === "undefined") return;
  installed = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void flush(true);
  });
  window.addEventListener("pagehide", () => void flush(true));
  window.addEventListener("online", () => void flush());
}
