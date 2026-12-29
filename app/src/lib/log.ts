/**
 * The app's logger: the ONLY module in app/src that may call console.* (biome.json, docs/logging.md).
 *
 *   clientLog.warn("client.write_refused", { kind: "vote.set", status: 409 });
 *   const ref = clientLog.error("client.route_error", err, { chunk: false });   // "Ref: c1a2b3c4" for the error page
 *
 * Same registry (src/shared/log-events.ts) and redactor (src/shared/log-core.ts) as the worker. warn and error
 * lines go to POST /api/logs in small batches (fetch with keepalive, sendBeacon when the page is hidden); the
 * worker adds who sent them from the session. Each line carries the app version, the route PATTERN, the online
 * flag; the worker adds the trip phase. Errors are deduplicated and capped per launch; a failing send is dropped silently,
 * never logged (no recursion). Nothing is sent under vitest unless a test turns it on (setClientLogEnabled).
 *
 * Usage events (what people did) are a different stream: src/lib/track.ts.
 */
import { cleanFields, cleanRequestId, cleanRoute, errorInfo, type LogError } from "@/shared/log-core";
import type { ClientLogEvent, LogFields, LogLevel, LogOutcome } from "@/shared/log-events";

declare const __APP_VERSION__: string | undefined;
const VERSION = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev";
const ENDPOINT = "/api/logs";
/** Lines a launch may send at most: a crash loop must not flood the worker (or the person's data plan). */
export const MAX_PER_SESSION = 30;
export const MAX_BATCH = 20;
export const FLUSH_AFTER_MS = 3000;

export interface ClientLine {
  event: ClientLogEvent;
  level: LogLevel;
  outcome?: LogOutcome;
  route?: string;
  fields?: Record<string, string | number | boolean>;
  error?: LogError;
  ref?: string;
  session: string;
  version: string;
  t: number;
}

let enabled = typeof import.meta !== "undefined" && import.meta.env?.MODE !== "test";
let buffer: ClientLine[] = [];
let sent = 0;
let seen = new Set<string>();
let timer: ReturnType<typeof setTimeout> | undefined;
let route: string | undefined;
let installed = false;
const session = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => (b % 36).toString(36)).join("");

/** Tests turn sending on (it is off under vitest). */
export function setClientLogEnabled(on: boolean) {
  enabled = on;
}
/** Tests: forget what is waiting, the dedupe set and the per-launch count. */
export function resetClientLog() {
  buffer = [];
  sent = 0;
  seen = new Set();
  if (timer) clearTimeout(timer);
  timer = undefined;
  route = undefined;
}
export const pendingLines = (): readonly ClientLine[] => buffer;

/** The current screen's route PATTERN (src/app/PageViews.tsx), never the address. */
export function setLogRoute(pattern: string | undefined) {
  route = pattern;
}

/** "c" + 7 hex: 8 characters, the length the app shows (shortRef), so the whole id is quoted. */
const newRef = () => `c${Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 7)}`;
const online = () => (typeof navigator === "undefined" ? true : navigator.onLine !== false);

interface Opts {
  err?: unknown;
  outcome?: LogOutcome;
  /** The request id this is about (a failed API call's x-request-id). Default: a new "c…" ref. */
  ref?: string;
}

function devConsole(level: LogLevel, event: string, fields: unknown, err: unknown) {
  if (!import.meta.env?.DEV || import.meta.env.MODE === "test") return;
  if (level === "error") console.error(`[${event}]`, fields ?? "", err ?? "");
  else if (level === "warn") console.warn(`[${event}]`, fields ?? "", err ?? "");
  else console.info(`[${event}]`, fields ?? "");
}

/** Build one line (redacted like the worker's), queue it if it is warn/error. Returns its ref. Never throws in production. */
function add<E extends ClientLogEvent>(level: LogLevel, event: E, fields: LogFields<E> | undefined, opts: Opts): string {
  const ref = cleanRequestId(opts.ref) ?? newRef();
  // The redactor runs even when sending is off, so a test catches a field the registry doesn't allow.
  const clean = cleanFields(event, { ...(fields as Record<string, unknown>), online: online() });
  const error = opts.err === undefined ? undefined : errorInfo(opts.err, level === "error");
  devConsole(level, event, clean.fields, opts.err);
  try {
    if (!enabled || (level !== "warn" && level !== "error")) return ref;
    const key = `${event}|${error?.class ?? ""}|${error?.msg ?? ""}|${error?.stack?.split("\n", 1)[0] ?? ""}|${JSON.stringify(clean.fields ?? {})}`;
    if (seen.has(key) || sent + buffer.length >= MAX_PER_SESSION) return ref;
    seen.add(key);
    buffer.push({ event, level, outcome: opts.outcome ?? (level === "error" ? "failed" : undefined), route: cleanRoute(route), fields: clean.fields, error, ref, session, version: VERSION, t: Date.now() });
    installClientLog();
    if (buffer.length >= MAX_BATCH) void flushLogs();
    else if (!timer) timer = setTimeout(() => void flushLogs(), FLUSH_AFTER_MS);
  } catch {
    /* logging never breaks the app */
  }
  return ref;
}

export const clientLog = {
  debug: <E extends ClientLogEvent>(event: E, fields?: LogFields<E>) => void add("debug", event, fields, {}),
  info: <E extends ClientLogEvent>(event: E, fields?: LogFields<E>) => void add("info", event, fields, {}),
  warn: <E extends ClientLogEvent>(event: E, fields?: LogFields<E>, opts: Opts = {}) => add("warn", event, fields, opts),
  /** Returns the ref to show the person ("Ref: c1a2b3c4"), the same one the worker stores the line under. */
  error: <E extends ClientLogEvent>(event: E, err: unknown, fields?: LogFields<E>, opts: Omit<Opts, "err"> = {}) => add("error", event, fields, { ...opts, err }),
};

/** Send what is waiting. `beacon`: the page is going away. A failed send drops the batch: it is never logged. */
export async function flushLogs(beacon = false): Promise<void> {
  if (timer) clearTimeout(timer);
  timer = undefined;
  try {
    if (!enabled || !buffer.length || !online()) return;
    const sending = buffer.splice(0, MAX_BATCH);
    sent += sending.length;
    const at = Date.now();
    const body = JSON.stringify({ lines: sending.map(({ t, ...l }) => ({ ...l, ago: Math.max(0, Math.min(at - t, 24 * 3_600_000 - 1)) })) });
    if (buffer.length) timer = setTimeout(() => void flushLogs(), FLUSH_AFTER_MS);
    if (beacon && typeof navigator.sendBeacon === "function" && navigator.sendBeacon(ENDPOINT, new Blob([body], { type: "application/json" }))) return;
    await fetch(ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: body.length < 60_000, credentials: "same-origin" }).catch(() => {});
  } catch {
    /* never throws, never logs itself */
  }
}

const isChunkError = (e: unknown) => e instanceof Error && /dynamically imported module|Importing a module script failed|Failed to fetch|error loading dynamically/i.test(e.message);

/** Global error capture: uncaught errors, unhandled rejections, failed lazy chunks, a service worker that never registered. */
export function installClientLog() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("error", (e) => {
    // A failed <script>/<img> load has no error object and nothing useful to say.
    if (e.error !== undefined && e.error !== null) clientLog.error("client.uncaught", e.error, { source: "error" });
  });
  window.addEventListener("unhandledrejection", (e) => {
    if (isChunkError(e.reason)) clientLog.error("client.chunk_failed", e.reason);
    else clientLog.error("client.uncaught", e.reason, { source: "rejection" });
  });
  // Vite's own signal that a lazy route's chunk (or its CSS) didn't load: usually offline or a stale deploy.
  window.addEventListener("vite:preloadError", (e) => clientLog.error("client.chunk_failed", (e as Event & { payload?: unknown }).payload));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void flushLogs(true);
  });
  window.addEventListener("pagehide", () => void flushLogs(true));
  window.addEventListener("online", () => void flushLogs());
  // The service worker registers itself (vite-plugin-pwa's registerSW.js); a registration that failed leaves none.
  if (import.meta.env?.PROD && "serviceWorker" in navigator) {
    setTimeout(() => {
      navigator.serviceWorker
        .getRegistration()
        .then((reg) => {
          if (!reg) clientLog.error("client.sw_register_failed", new Error("no service worker registration"));
        })
        .catch((e) => clientLog.error("client.sw_register_failed", e));
    }, 30_000);
  }
}
