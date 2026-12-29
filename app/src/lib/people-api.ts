/**
 * Talking to the worker's /api for the people layer: the fetch wrapper, its error type, how errors are
 * classified (forget the account, keep and retry, or refused for good) and the copy people see for them.
 */
import { CHANGED_MEANWHILE, PREVIEW_READ_ONLY_ERROR } from "@/shared/api";
import { t } from "@/i18n";

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    /** Cloudflare Access sent the request to its login page: the sign-in ran out, this device's data is still theirs. */
    public expired = false,
    /** 429: how long the server asked us to wait (Retry-After), in ms. */
    public retryAfterMs?: number,
    /** The worker's machine-readable reason (`not_on_trip`, `preview_read_only`…), when it gave one. */
    public code?: string,
    /** The answer was the worker's own JSON. A non-JSON error (a WAF block or challenge page, a proxy) is not a verdict on the request. */
    public fromWorker = false,
    /** The worker's request id (`x-request-id`), so a person can quote it ("Ref: …") and it can be found in the logs. */
    public requestId?: string,
    /** The worker's whole JSON answer, for the few callers that read more than `error` (the plan editor reads a 400's `problems` and a 409's `current`). */
    public body?: unknown,
  ) {
    super(message);
  }
}
/** The worker says this account isn't on the trip: the only server answer that forgets an account on this device. */
export const notOnTrip = (e: unknown) => e instanceof ApiError && e.status === 403 && e.fromWorker && e.code === "not_on_trip";

/** The sign-in ran out (Access redirect or a 401). Same person: keep their cache and queued spends. */
export const sessionExpired = (e: unknown) => e instanceof ApiError && (e.expired || e.status === 401);
/**
 * Worth sending again later rather than giving up on: offline, expired sign-in, rate limit, timeout, server
 * error, a read-only preview, or any error that isn't the worker's own JSON verdict (a WAF/challenge page).
 */
export const retryable = (e: unknown) =>
  !(e instanceof ApiError) ||
  !e.fromWorker ||
  e.status === 0 ||
  sessionExpired(e) ||
  e.status === 408 ||
  e.status === 429 ||
  e.status >= 500 ||
  e.code === "preview_read_only";

/** Raw API failures -> copy Blair and Casey can act on (the raw message stays in the console). */
/** The server refused because the thing changed (or a retry differs from what was saved). */
export const isConflict = (e: unknown) => e instanceof ApiError && e.status === 409;

export function friendlyError(e: unknown): string {
  if (!(e instanceof ApiError)) return friendlyStatus(-1);
  if (e.code === "trip_archived") return t.people.errors.archived;
  if (e.code === CHANGED_MEANWHILE) return t.people.errors.changed;
  const text = friendlyStatus(e.status, e.code === "preview_read_only" || e.message === PREVIEW_READ_ONLY_ERROR);
  // A server error someone may report: the short ref finds its log lines (GET /api/triage/logs?request_id=…).
  return e.status >= 500 && e.requestId ? `${text} ${t.shell.error.ref(shortRef(e.requestId))}` : text;
}
/** The first 8 characters of a request id: enough to find it, short enough to read out. */
export const shortRef = (id: string) => id.slice(0, 8);
/** Status of a queued op this phone's storage couldn't read back (shown as failed, with retry). */
export const STORAGE_UNAVAILABLE = -2;
/** The same copy from a stored HTTP status (refused offline spends keep only their status). */
export function friendlyStatus(status: number, preview = false): string {
  const m = t.people.errors;
  if (status === STORAGE_UNAVAILABLE) return m.storage;
  if (status === 0) return m.offline;
  if (status === 401) return m.signedOut;
  if (status === 403) return preview ? m.preview : m.forbidden;
  if (status === 404) return m.gone;
  if (status === 409) return m.tooLate;
  if (status === 429) return m.busy;
  if (status === 426) return m.outdated;
  if (status >= 400 && status < 500) return m.rejected;
  if (status >= 500) return m.server;
  return m.offline;
}

/** Retry-After: seconds or an HTTP date -> ms from now (undefined when missing or unreadable). */
function retryAfterMs(value: string | null): number | undefined {
  if (!value) return undefined;
  const secs = Number(value.trim());
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

/** When the person made the change being sent (a queued write): the worker judges time-bound rules by it (R5). */
export const ACTION_AT_HEADER = "x-action-at";
let actionAt: string | undefined;
/**
 * Run `send` with `at` as the action time of the request it starts. `request` reads it synchronously when called,
 * so `send` must call `api`/`request` before its first await (every write kind's `send` does).
 */
export function withActionTime<T>(at: string, send: () => Promise<T>): Promise<T> {
  actionAt = at;
  try {
    return send();
  } finally {
    actionAt = undefined;
  }
}

/**
 * What this copy of the app understands, sent on every request. The worker refuses a write whose meaning depends
 * on something an older app ignores (a settle-up payment while spends have uneven shares, R10c) with a 426.
 */
export const APP_CAPS_HEADER = "x-app-caps";
export const APP_CAPS = "shares";

/** A request the network swallows must end in the usual "can't reach the server" path, not a Save that spins forever. */
const API_TIMEOUT_MS = 15_000;

/** A request's options beyond method and url. `raw` is sent as is (a photo); `json` as JSON. `signal` stops it early. */
export interface RequestOptions {
  json?: unknown;
  raw?: BodyInit;
  headers?: Record<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** The one way the app talks to the worker: bounded time, an Access redirect read as an expired sign-in, Retry-After, and worker errors kept apart from a WAF's. */
export async function request<T>(method: string, url: string, { json, raw, headers, timeoutMs = API_TIMEOUT_MS, signal }: RequestOptions = {}): Promise<T> {
  const at = actionAt; // first, before any await (withActionTime)
  const ac = new AbortController();
  // Rejects when time runs out or the caller stops: the wait ends even if a body read never does.
  const stopped = new Promise<never>((_, reject) => ac.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
  stopped.catch(() => {});
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const stop = () => ac.abort();
  if (signal?.aborted) ac.abort();
  signal?.addEventListener("abort", stop, { once: true });
  try {
    let res: Response;
    try {
      res = await Promise.race([
        fetch(url, {
          method,
          credentials: "same-origin",
          // An expired Access session answers with a redirect to the login page on another domain. Followed, it fails
          // like a lost connection; caught here, it's a sign-in that needs renewing.
          redirect: "manual",
          headers: { ...(json === undefined ? {} : { "content-type": "application/json" }), [APP_CAPS_HEADER]: APP_CAPS, ...(at ? { [ACTION_AT_HEADER]: at } : {}), ...headers },
          body: raw ?? (json === undefined ? undefined : JSON.stringify(json)),
          signal: ac.signal,
        }),
        stopped,
      ]);
    } catch {
      throw new ApiError("Can't reach the server", 0);
    }
    if (res.type === "opaqueredirect") throw new ApiError("Your sign-in has expired", 401, true);
    const requestId = res.headers.get("x-request-id") ?? undefined;
    if (res.status === 429) throw new ApiError("Too many requests", 429, false, retryAfterMs(res.headers.get("retry-after")), undefined, false, requestId);
    const type = res.headers.get("content-type") ?? "";
    if (!type.includes("json")) throw new ApiError("The API isn't available here", res.ok ? 0 : res.status || 0, false, undefined, undefined, false, requestId);
    let body: T & { error?: string; code?: string; request_id?: string };
    try {
      body = (await Promise.race([res.json(), stopped])) as T & { error?: string; code?: string; request_id?: string };
    } catch {
      // The timeout also covers reading the body, and a connection can drop halfway through it.
      throw new ApiError("Can't reach the server", 0);
    }
    if (!res.ok) throw new ApiError(body.error ?? `Request failed (${res.status})`, res.status, false, undefined, body.code, true, requestId ?? body.request_id, body);
    return body;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

export function api<T>(method: string, url: string, body?: unknown, extraHeaders?: Record<string, string>): Promise<T> {
  return request<T>(method, url, { json: body, headers: extraHeaders });
}
