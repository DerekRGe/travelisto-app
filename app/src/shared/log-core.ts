/**
 * The log line and its redactor, shared by every runtime (docs/logging.md). No console here: worker/log.ts and
 * src/lib/log.ts are the only modules that write a line out.
 *
 *   const { fields, redacted } = cleanFields("http.outbound", { host: "api.frankfurter.app", target: "ecb_fx" });
 *   const error = errorInfo(e, true);   // class + code + a message from a closed set (+ a redacted stack)
 *
 * In tests (setLogStrict(true), src/test/setup.ts) a violation THROWS, so a bad call fails its test. In
 * production the offending value is dropped and the line says how many were (`redacted: n`).
 */
import { LOG_EVENTS, LOG_PHASES, LOG_ROLES, type LogEventName, type LogFieldType, type LogLevel, type LogOutcome, type LogPhase, type LogRole, type LogService } from "./log-events";
import { tripToday } from "./deadline";
import { isoCurrencies } from "./currencies";
import { tripSettings } from "./trip-settings";

/** The fixed envelope. Only these keys, in this order; anything event-specific goes in `fields`. */
export interface LogLine {
  ts: string;
  level: LogLevel;
  service: LogService;
  event: LogEventName;
  outcome?: LogOutcome;
  request_id?: string;
  trace?: string;
  /** The trip this line is about (`trips.id`): from the trip the request, tick or email runs for, never from a body. Absent on a platform line. */
  trip_id?: string;
  /** A route PATTERN (`/api/journal/:id`), never a concrete path. */
  route?: string;
  method?: string;
  status?: number;
  duration_ms?: number;
  role?: LogRole;
  /** Pseudonymous: the first 8 hex of HMAC-SHA256(LOG_ACTOR_KEY, email). Absent without the key. */
  actor?: string;
  version?: string;
  phase?: LogPhase;
  fields?: Record<string, string | number | boolean>;
  error?: LogError;
  /** How many values the redactor dropped from this line. */
  redacted?: number;
}

export interface LogError {
  class: string;
  code?: string;
  msg: ErrorMessageClass;
  /** Only on `error` lines, redacted and truncated. */
  stack?: string;
}

/** An error's message is never logged: it is sorted into one of these. */
export const ERROR_MESSAGES = ["db", "no_such_table", "constraint", "timeout", "aborted", "network", "http_status", "parse", "quota", "storage", "not_found", "forbidden", "injected", "other"] as const;
export type ErrorMessageClass = (typeof ERROR_MESSAGES)[number];

export class LogContractError extends Error {
  override name = "LogContractError";
}

let strict = false;
/** Tests: a violation throws instead of being dropped. */
export function setLogStrict(on: boolean) {
  strict = on;
}

/** Where lines go instead of the console (tests capture them; src/test/setup.ts silences them). null = the runtime's console. */
export type LogSink = (line: LogLine) => void;
let sink: LogSink | null = null;
export function setLogSink(fn: LogSink | null) {
  sink = fn;
}
export const logSink = () => sink;

let minLevel: LogLevel | null = null;
/** Override the lowest level written (tests use "debug"). null = the runtime's default. */
export function setLogLevel(level: LogLevel | null) {
  minLevel = level;
}
export const logLevelOverride = () => minLevel;
export const LEVEL_RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

// ---------- what may never appear ----------
const EMAIL = /[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}/i;
const JWT = /eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/;
const LONG_DIGITS = /\d{10,}/;
/** East Asian scripts (symbols, kana, ideographs, Hangul, compatibility and full-width forms): built from character
 * codes at run time so the shipped code carries none of those characters (scripts/hidden-words.ts). */
const ch = (n: number) => String.fromCharCode(n);
const CJK = new RegExp(`[${[[0x3000, 0x9fff], [0xac00, 0xd7af], [0xf900, 0xfaff], [0xff00, 0xffef]].map(([a, b]) => `${ch(a)}-${ch(b)}`).join("")}]`);
/** Booking references: upper-case letters and digits mixed, 5–12 long (PNRs, confirmation codes). */
const BOOKING_REF = /^(?=.*\d)(?=.*[A-Z])[A-Z0-9]{5,12}$/;
// Every currency code the runtime knows (upper case, as a code is written), not only the current trip's: the check also runs
// where no trip is in scope. Lower case is left alone: "all" and "top" are words, not the codes they spell.
const CODES = isoCurrencies();
const MONEY = new RegExp(`[$\u00a5\u20ac\u00a3\u20b1]${CODES.length ? `|\\b(?:${CODES.join("|")})\\b` : ""}`);
const BEARER = /\b(?:bearer|basic)\s+\S+/i;
const LONG_HEX = /\b[0-9a-f]{24,}\b/i;
/** True when a string looks like something the contract forbids (docs/logging.md → Never in a log). */
export function looksSensitive(s: string): boolean {
  return EMAIL.test(s) || JWT.test(s) || LONG_DIGITS.test(s) || CJK.test(s) || BOOKING_REF.test(s) || MONEY.test(s) || BEARER.test(s) || LONG_HEX.test(s) || /\s/.test(s.trim());
}

const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
const HOST = /^(?=.{1,100}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
const MAX_HOSTS = 6;

function violation(msg: string): null {
  if (strict) throw new LogContractError(msg);
  return null;
}

function cleanValue(event: string, key: string, type: LogFieldType, value: unknown): string | number | boolean | null {
  if (value === undefined) return null;
  if (type === "num") {
    if (typeof value !== "number" || !Number.isFinite(value)) return violation(`${event}.${key}: not a finite number`);
    return Math.round(value * 1000) / 1000;
  }
  if (type === "bool") return typeof value === "boolean" ? value : violation(`${event}.${key}: not a boolean`);
  if (type === "host") return typeof value === "string" && HOST.test(value) && !looksSensitive(value) ? value : violation(`${event}.${key}: not a host name`);
  if (type === "hosts") {
    if (!Array.isArray(value) || value.length > MAX_HOSTS || !value.every((h) => typeof h === "string" && HOST.test(h) && !looksSensitive(h))) return violation(`${event}.${key}: not a list of host names`);
    return value.join(",");
  }
  if (type === "id") {
    if (typeof value !== "string" || !ID.test(value) || looksSensitive(value)) return violation(`${event}.${key}: not an id slug`);
    return value;
  }
  // A closed list.
  return typeof value === "string" && type.includes(value) ? value : violation(`${event}.${key}: not one of ${type.join("|")}`);
}

/** The event's declared fields only, each checked against its type. Unknown keys and bad values are violations. */
export function cleanFields(event: LogEventName, fields: Record<string, unknown> | undefined, untrusted = false): { fields?: Record<string, string | number | boolean>; redacted: number } {
  if (untrusted) {
    // Values from a phone (POST /api/logs): dropped, never thrown, whatever the mode.
    const was = strict;
    strict = false;
    try {
      return cleanFields(event, fields);
    } finally {
      strict = was;
    }
  }
  if (!fields) return { redacted: 0 };
  const declared = LOG_EVENTS[event].fields as Record<string, LogFieldType>;
  const out: Record<string, string | number | boolean> = {};
  let redacted = 0;
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (!Object.hasOwn(declared, key)) {
      violation(`${event}: field "${key}" is not declared in src/shared/log-events.ts`);
      redacted++;
      continue;
    }
    const v = cleanValue(event, key, declared[key], value);
    if (v === null) redacted++;
    else out[key] = v;
  }
  return { fields: Object.keys(out).length ? out : undefined, redacted };
}

// ---------- envelope values ----------
const ROUTE = /^\/[A-Za-z0-9_:/*.-]{0,100}$/;
const REQUEST_ID = /^[A-Za-z0-9-]{6,64}$/;
const VERSION = /^[A-Za-z0-9._-]{1,40}$/;
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
/** A route pattern, or `/*` for anything that isn't one (a concrete id never survives: digits runs, emails…). */
export const cleanRoute = (r: string | undefined) => (r === undefined ? undefined : ROUTE.test(r) && !looksSensitive(r) && !r.split("/").some((seg) => seg && looksSensitive(seg)) ? r : "/*");
export const cleanRequestId = (id: string | undefined | null) => (id && REQUEST_ID.test(id) ? id : undefined);
export const cleanVersion = (v: string | undefined) => (v && VERSION.test(v) ? v : undefined);
export const cleanMethod = (m: string | undefined) => (m && METHODS.includes(m.toUpperCase()) ? m.toUpperCase() : undefined);
export const cleanRole = (r: string | undefined): LogRole | undefined => ((LOG_ROLES as readonly string[]).includes(r ?? "") ? (r as LogRole) : undefined);
export const cleanActor = (a: string | undefined) => (a && /^[0-9a-f]{8}$/.test(a) ? a : undefined);

// ---------- errors ----------
const CLASS = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;
const CODE = /^[A-Za-z0-9_.-]{1,40}$/;
function messageClass(e: unknown): ErrorMessageClass {
  const m = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  if (/injected/i.test(m)) return "injected";
  if (/no such table|no such column/i.test(m)) return "no_such_table";
  if (/constraint/i.test(m)) return "constraint";
  if (/D1_|SQLITE|database/i.test(m)) return "db";
  if (/time(?:d)?\s?out|deadline/i.test(m)) return "timeout";
  if (/abort/i.test(m)) return "aborted";
  if (/fetch failed|network|ECONN|ENOTFOUND|socket|connection/i.test(m)) return "network";
  if (/→ \d{3}|status \d{3}|\b[45]\d\d\b/.test(m)) return "http_status";
  if (/JSON|parse|Unexpected token|invalid/i.test(m)) return "parse";
  if (/quota|limit exceeded|too many/i.test(m)) return "quota";
  if (/IndexedDB|storage|QuotaExceeded|IDB/i.test(m)) return "storage";
  if (/not found|404/i.test(m)) return "not_found";
  if (/forbidden|unauthori[sz]ed|403|401/i.test(m)) return "forbidden";
  return "other";
}

/** Only the call frames, with anything sensitive and every query string removed. */
export function redactStack(stack: string | undefined): string | undefined {
  if (!stack) return undefined;
  const frames = stack
    .split("\n")
    .filter((l) => /^\s*at\s/.test(l) || /^[^\s@]*@[^\s]+:\d+:\d+$/.test(l.trim()))
    .slice(0, 10)
    // Only the file's name and position: a full path names the machine's user (or the deploy's layout).
    .map((l) => l.trim().replace(/\?[^\s):]*/g, "").replace(/[a-z][a-z0-9+.-]*:\/\/[^/\s()]*/gi, "").replace(/(?:[a-z]+:\/\/)?[^\s()]*\/([^/\s()]+:\d+(?::\d+)?)/g, "$1").replace(/\b\d{10,}\b/g, "#"))
    .filter((l) => !EMAIL.test(l.replace(/^[^\s@]*@/, "")) && !JWT.test(l) && !CJK.test(l));
  const out = frames.join("\n").slice(0, 1500);
  return out || undefined;
}

/** What may be logged of an error: its class, its code when it has a short one, a message class, and (error level) its frames. */
export function errorInfo(e: unknown, withStack = false): LogError {
  const name = e instanceof Error ? e.name : typeof e;
  const code = (e as { code?: unknown } | null)?.code;
  const out: LogError = { class: CLASS.test(name) ? name : "Error", msg: messageClass(e) };
  if ((typeof code === "string" || typeof code === "number") && CODE.test(String(code)) && !looksSensitive(String(code))) out.code = String(code);
  if (withStack && e instanceof Error) {
    const stack = redactStack(e.stack);
    if (stack) out.stack = stack;
  }
  return out;
}

/** The trip phase on a trip date (YYYY-MM-DD, TRIP_TZ), from the trip's dates only. */
export function phaseOn(day: string): LogPhase {
  const until = Math.round((Date.parse(`${tripSettings().dates.start}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86_400_000);
  if (until > 7) return LOG_PHASES[0];
  if (until > 0) return LOG_PHASES[1];
  return day <= tripSettings().dates.end ? LOG_PHASES[2] : LOG_PHASES[3];
}
/** Today on the trip's clock (TRIP_TZ, daylight saving included), as YYYY-MM-DD. */
export const tripDay = (t = Date.now()) => tripToday(t);

/** Keep a line under the size cap: drop the stack, then the fields. */
export const MAX_LINE_CHARS = 4000;
export function capLine(line: LogLine): LogLine {
  if (JSON.stringify(line).length <= MAX_LINE_CHARS) return line;
  const noStack = line.error ? { ...line, error: { ...line.error, stack: undefined } } : line;
  if (JSON.stringify(noStack).length <= MAX_LINE_CHARS) return noStack;
  return { ...noStack, fields: undefined, redacted: (noStack.redacted ?? 0) + Object.keys(noStack.fields ?? {}).length };
}

/** 2xx / 3xx / 4xx / 5xx, or "" without a status. */
export const statusClass = (status: number | undefined) => (status ? `${Math.floor(status / 100)}xx` : "");
