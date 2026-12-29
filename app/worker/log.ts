/**
 * The worker's logger: the ONLY module in app/worker that may call console.* (biome.json).
 *
 *   log.info("cron.tick", { steps: 10, worked: 1, failed: 0 }, { duration_ms: 42 });
 *   log.warn("db.read_degraded", { part: "prep" }, { err: e });
 *   log.error("api.error", e);                                         // class, code, message class, redacted stack
 *   const res = await log.outbound("api.frankfurter.app", () => fetch(url), { target: "ecb_fx" });
 *   const n = await log.time("cron.step.finish", () => work(), { step: "fx" });
 *   await cronStep("weather", () => weatherCron(env));                // start + finish under the tick's trace
 *
 * Context travels with the request, cron tick or email through AsyncLocalStorage (`runScope`): every line
 * logged while handling a request carries its request id, route pattern, role and pseudonymous actor, even
 * from deep inside a module or a ctx.waitUntil task, without passing a logger around.
 *
 * Each line is one JSON object (src/shared/log-core.ts LogLine) written to the console, where Cloudflare
 * Workers Logs indexes it. warn/error lines and a daily roll-up of every line are also kept in D1
 * (migrations 0042 and 0075: each line and count carries its trip) by `persistScope`, batched once per request or tick, never blocking or failing it.
 */
import { hasTripSettings } from "../src/shared/trip-settings";
import { AsyncLocalStorage } from "node:async_hooks";
import { LOG_EVENTS, type CronStep, type LogEventName, type LogFields, type LogLevel, type LogOutcome, type LogRole, type LogService, REJECT_REASONS } from "../src/shared/log-events";
import {
  type LogLine,
  capLine,
  tripDay,
  cleanActor,
  cleanFields,
  cleanMethod,
  cleanRequestId,
  cleanRole,
  cleanRoute,
  cleanVersion,
  errorInfo,
  LEVEL_RANK,
  logLevelOverride,
  logSink,
  phaseOn,
  statusClass,
} from "../src/shared/log-core";

/** The build's commit (vite.config.ts `define`), "dev" in tests and local runs. */
declare const __APP_VERSION__: string | undefined;
export const VERSION = cleanVersion(typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : undefined) ?? "dev";

/** The bits of D1 and ExecutionContext used here, structurally (scripts import worker modules without Workers types). */
interface LogStmt {
  bind(...values: unknown[]): LogStmt;
  first<T = unknown>(): Promise<T | null>;
}
interface LogDb {
  prepare(sql: string): LogStmt;
  batch(statements: LogStmt[]): Promise<{ meta: { changes?: number } }[]>;
}
interface WaitCtx {
  waitUntil(p: Promise<unknown>): void;
  passThroughOnException(): void;
}

/** Durable caps (docs/logging.md → Volume): warn/error lines kept in D1 per request or tick, and per day. */
export const MAX_DURABLE_PER_SCOPE = 20;
export const MAX_DURABLE_PER_DAY = 2000;
/** Of the day's durable lines, this many are kept for the worker's own (phones' lines stop short of it, R10d). */
export const SERVER_RESERVE_PER_DAY = 500;

interface Roll {
  /** The trip the counts are for; "" for the platform's own (no trip in scope). */
  trip_id: string;
  day: string;
  service: string;
  event: string;
  outcome: string;
  route: string;
  step: string;
  role: string;
  status_class: string;
  n: number;
  dur_n: number;
  dur_sum: number;
  dur_max: number;
  /** Duration buckets: <50, <200, <1000, <5000, ≥5000 ms (approximate p50/p95 in GET /api/triage/logs/rollup). */
  b: [number, number, number, number, number];
}

/** What a request, cron tick or email knows about itself; lines logged inside it inherit these. */
export interface LogScope {
  service: LogService;
  request_id?: string;
  trace: string;
  route?: string;
  method?: string;
  role?: LogRole;
  actor?: string;
  min: LogLevel;
  /** warn/error lines for D1. */
  lines: LogLine[];
  rollup: Map<string, Roll>;
  dropped: number;
  /** Extra fields for the request's own `api.request` line (rejection reason, replay). */
  request: LogFields<"api.request">;
}

const als = new AsyncLocalStorage<LogScope>();

/**
 * Where a line gets its trip: worker/trip-context.ts registers its reader when the Worker loads it. A reader, not an import,
 * because scripts load this module without the Workers types that trip-context needs.
 */
let tripIdReader: () => string | undefined = () => undefined;
export const setTripIdReader = (fn: () => string | undefined) => {
  tripIdReader = fn;
};

const hex = (bytes: number) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
export const newTrace = () => hex(8);

/** The request id: Cloudflare's ray id when there is one (so it matches Cloudflare's own logs), else random. */
export const requestIdFor = (req: Request) => cleanRequestId(req.headers.get("cf-ray")) ?? hex(8);

export function newScope(service: LogService, init: Partial<Pick<LogScope, "request_id" | "trace" | "method" | "route">> & { level?: string } = {}): LogScope {
  const level = (["debug", "info", "warn", "error"] as const).find((l) => l === init.level?.toLowerCase());
  return {
    service,
    request_id: init.request_id,
    trace: init.trace ?? init.request_id ?? newTrace(),
    method: cleanMethod(init.method),
    route: init.route,
    min: level ?? "info",
    lines: [],
    rollup: new Map(),
    dropped: 0,
    request: {},
  };
}

/** Run `fn` with `scope` as the logging context of everything it does (including its waitUntil tasks). */
export const runScope = <T>(scope: LogScope, fn: () => T): T => als.run(scope, fn);

// ---------- writing a line ----------
function consoleWrite(line: LogLine) {
  const text = JSON.stringify(line);
  if (line.level === "error") console.error(text);
  else if (line.level === "warn") console.warn(text);
  else console.log(text);
}

const bucket = (ms: number) => (ms < 50 ? 0 : ms < 200 ? 1 : ms < 1000 ? 2 : ms < 5000 ? 3 : 4);

function remember(scope: LogScope, line: LogLine) {
  // The roll-up counts every line at info and above, so analysis needs no raw request lines.
  if (LEVEL_RANK[line.level] >= LEVEL_RANK.info) {
    const step = typeof line.fields?.step === "string" ? line.fields.step : "";
    const trip = line.trip_id ?? "";
    const key = [trip, line.ts.slice(0, 10), line.service, line.event, line.outcome ?? "", line.route ?? "", step, line.role ?? "", statusClass(line.status)].join("|");
    let r = scope.rollup.get(key);
    if (!r) {
      r = { trip_id: trip, day: line.ts.slice(0, 10), service: line.service, event: line.event, outcome: line.outcome ?? "", route: line.route ?? "", step, role: line.role ?? "", status_class: statusClass(line.status), n: 0, dur_n: 0, dur_sum: 0, dur_max: 0, b: [0, 0, 0, 0, 0] };
      scope.rollup.set(key, r);
    }
    r.n++;
    if (typeof line.duration_ms === "number") {
      r.dur_n++;
      r.dur_sum += line.duration_ms;
      r.dur_max = Math.max(r.dur_max, line.duration_ms);
      r.b[bucket(line.duration_ms)]++;
    }
  }
  if (LEVEL_RANK[line.level] >= LEVEL_RANK.warn && line.event !== "log.persist_failed") {
    if (scope.lines.length < MAX_DURABLE_PER_SCOPE) scope.lines.push(line);
    else scope.dropped++;
  }
}

export interface LineOptions {
  outcome?: LogOutcome;
  status?: number;
  duration_ms?: number;
  route?: string;
  method?: string;
  /** An error to describe (class, code, message class; the stack only at error level). */
  err?: unknown;
  /** Overrides for a line about something other than this scope (client lines relayed by POST /api/logs). */
  ts?: string;
  request_id?: string;
  trace?: string;
  /** For a line about a trip that is not in scope (a tick that could not open the trip's database). */
  trip_id?: string;
  role?: LogRole;
  actor?: string;
  version?: string;
  phase?: LogLine["phase"];
  /** An already-described error (a phone's, checked by POST /api/logs). */
  error?: LogLine["error"];
  /** Values already dropped before this call (a phone's fields). */
  redacted?: number;
}

/** Build, redact and write one line. Never throws in production (in strict test mode a contract violation does). */
export function emit<E extends LogEventName>(level: LogLevel, event: E, fields?: LogFields<E>, opts: LineOptions = {}): LogLine | null {
  const scope = als.getStore();
  const min = logLevelOverride() ?? scope?.min ?? "info";
  if (LEVEL_RANK[level] < LEVEL_RANK[min]) return null;
  const def = LOG_EVENTS[event];
  const clean = cleanFields(event, fields as Record<string, unknown> | undefined);
  const ts = opts.ts ?? new Date().toISOString();
  const line: LogLine = capLine(
    Object.fromEntries(
      Object.entries({
        ts,
        level,
        service: def.service === "inherit" ? (scope?.service ?? "api") : def.service,
        event,
        outcome: opts.outcome ?? (level === "error" ? "failed" : undefined),
        request_id: opts.request_id ?? scope?.request_id,
        trace: opts.trace ?? scope?.trace,
        // The trip the code runs for (worker/trip-context.ts): set per request, per trip in the tick, per email; none on the platform's own lines.
        trip_id: opts.trip_id ?? tripIdReader(),
        route: cleanRoute(opts.route ?? scope?.route),
        method: cleanMethod(opts.method ?? scope?.method),
        status: opts.status,
        duration_ms: opts.duration_ms === undefined ? undefined : Math.max(0, Math.round(opts.duration_ms)),
        role: cleanRole(opts.role ?? scope?.role),
        actor: cleanActor(opts.actor ?? scope?.actor),
        version: cleanVersion(opts.version) ?? VERSION,
        // No phase on a line written outside any trip (a trip database's own log, an unknown hostname).
        phase: opts.phase ?? (hasTripSettings() ? phaseOn(tripDay(Date.parse(ts) || Date.now())) : undefined),
        fields: clean.fields,
        error: opts.error ?? (opts.err === undefined ? undefined : errorInfo(opts.err, level === "error")),
        redacted: clean.redacted + (opts.redacted ?? 0) || undefined,
      }).filter(([, v]) => v !== undefined),
    ) as unknown as LogLine,
  );
  (logSink() ?? consoleWrite)(line);
  if (scope) remember(scope, line);
  return line;
}

// ---------- the API ----------
async function time<E extends LogEventName, T>(event: E, fn: () => Promise<T>, fields?: LogFields<E>): Promise<T> {
  const t0 = Date.now();
  try {
    const out = await fn();
    emit(LOG_EVENTS[event].level, event, fields, { outcome: "ok", duration_ms: Date.now() - t0 });
    return out;
  } catch (e) {
    emit("error", event, fields, { outcome: "failed", duration_ms: Date.now() - t0, err: e });
    throw e;
  }
}

type OutboundFields = Omit<LogFields<"http.outbound">, "host">;

/** The local preview can switch every outbound call off (dev.ts `devOutboundOff`, set per request by dev-routes.ts). Off: `outbound` throws before the call is made. */
let outboundOff = false;
export const setOutboundOff = (off: boolean): void => {
  outboundOff = off;
};
/**
 * Every call that leaves the worker: one `http.outbound` line with host, status, duration and outcome.
 * A Response's status is read; anything else (Workers AI, send_email) is ok unless it throws. Rethrows.
 */
async function outbound<T>(host: string, fn: () => Promise<T>, fields: OutboundFields): Promise<T> {
  if (outboundOff) throw new Error(`Calls to ${host} are switched off in this preview (DEV_NO_OUTBOUND)`);
  const t0 = Date.now();
  try {
    const out = await fn();
    const status = out instanceof Response ? out.status : undefined;
    const ok = status === undefined || status < 400;
    emit(ok ? "info" : "warn", "http.outbound", { ...fields, host }, { outcome: ok ? "ok" : "failed", status, duration_ms: Date.now() - t0 });
    return out;
  } catch (e) {
    emit("warn", "http.outbound", { ...fields, host }, { outcome: "failed", duration_ms: Date.now() - t0, err: e });
    throw e;
  }
}

export const log = {
  debug: <E extends LogEventName>(event: E, fields?: LogFields<E>, opts?: LineOptions) => void emit("debug", event, fields, opts),
  info: <E extends LogEventName>(event: E, fields?: LogFields<E>, opts?: LineOptions) => void emit("info", event, fields, opts),
  warn: <E extends LogEventName>(event: E, fields?: LogFields<E>, opts?: LineOptions) => void emit("warn", event, fields, opts),
  error: <E extends LogEventName>(event: E, err: unknown, fields?: LogFields<E>, opts?: LineOptions) => void emit("error", event, fields, { ...opts, err }),
  time,
  outbound,
  /** Add to this request's own `api.request` line: why it was refused, or that it was an idempotent replay. */
  annotate(fields: LogFields<"api.request">) {
    const scope = als.getStore();
    if (scope) Object.assign(scope.request, fields);
  },
  /** Why the request was refused (auth, rate limit, idempotency, preview): shown as `reason` on its request line. */
  reject(reason: (typeof REJECT_REASONS)[number]) {
    const scope = als.getStore();
    if (scope && !scope.request.reason) scope.request.reason = reason;
  },
};

// ---------- who ----------
const keys = new Map<string, Promise<CryptoKey>>();
/**
 * A stable pseudonymous id for an email: the first 8 hex of HMAC-SHA256(LOG_ACTOR_KEY, email). The same
 * person correlates across days; turning the id back into a person needs the secret. No key → no actor.
 */
export async function actorFor(secret: string | undefined, email: string | undefined): Promise<string | undefined> {
  if (!secret || !email) return undefined;
  let key = keys.get(secret);
  if (!key) {
    key = crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    keys.set(secret, key);
  }
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await key, new TextEncoder().encode(email.trim().toLowerCase())));
  return Array.from(sig.slice(0, 4), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Record who this request is for (after auth). */
export async function identify(env: { LOG_ACTOR_KEY?: string }, role: LogRole, email?: string) {
  const scope = als.getStore();
  if (!scope) return;
  scope.role = role;
  scope.actor = await actorFor(env.LOG_ACTOR_KEY, email).catch(() => undefined);
}

/** Set the matched route pattern (worker/index.ts, from Hono's matched route). */
export function setRoute(route: string) {
  const scope = als.getStore();
  if (scope) scope.route = route;
}

// ---------- cron ----------
export type StepResult = number | readonly unknown[] | string | void | { n: number; outcome?: LogOutcome; result?: string };
export interface StepSummary {
  step: CronStep;
  outcome: LogOutcome;
  n: number;
}

/**
 * One cron step: a `cron.step.start` (debug) and a `cron.step.finish` under the tick's trace. The finish is
 * info when the step did something (n > 0), debug when it had nothing to do (so a quiet tick stays quiet),
 * error when it threw. Never throws: one step failing never stops the others.
 */
export async function cronStep(step: CronStep, fn: () => Promise<StepResult>): Promise<StepSummary> {
  const t0 = Date.now();
  emit("debug", "cron.step.start", { step });
  try {
    const r = await fn();
    const n = typeof r === "number" ? r : Array.isArray(r) ? r.length : typeof r === "object" && r ? (r as { n: number }).n : 0;
    const result = typeof r === "string" ? r : typeof r === "object" && r && !Array.isArray(r) ? (r as { result?: string }).result : undefined;
    const outcome: LogOutcome = typeof r === "object" && r && !Array.isArray(r) && (r as { outcome?: LogOutcome }).outcome ? (r as { outcome: LogOutcome }).outcome : n > 0 ? "ok" : "skipped";
    const level: LogLevel = outcome === "failed" ? "error" : n > 0 || outcome === "ok" ? "info" : "debug";
    emit(level, "cron.step.finish", { step, n, result: result?.replace(/[^a-z0-9_-]/gi, "_").slice(0, 40) || undefined }, { outcome, duration_ms: Date.now() - t0 });
    return { step, outcome, n };
  } catch (e) {
    emit("error", "cron.step.finish", { step, n: 0 }, { outcome: "failed", duration_ms: Date.now() - t0, err: e });
    return { step, outcome: "failed", n: 0 };
  }
}

// ---------- the durable copy (migration 0042) ----------
const LINE_COLS = "ts,day,level,service,event,outcome,request_id,trace,route,method,status,duration_ms,role,actor,version,phase,fields,error,trip_id";

/**
 * Write the scope's warn/error lines and its roll-up counts to D1 in one batch. Bounded (MAX_DURABLE_PER_SCOPE,
 * MAX_DURABLE_PER_DAY); never throws. Call it from ctx.waitUntil once the request's own tasks have settled.
 */
export async function persistScope(db: LogDb | undefined, scope: LogScope): Promise<void> {
  if (!db || (!scope.lines.length && !scope.rollup.size && !scope.dropped)) return;
  try {
    let lines = scope.lines.splice(0);
    const fromScope = scope.dropped;
    let dropped = fromScope;
    scope.dropped = 0;
    if (lines.length) {
      const day = lines[0].ts.slice(0, 10);
      const kept = await db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(service IN ('client','sw')),0) AS phone FROM log_lines WHERE day=?").bind(day).first<{ n: number; phone: number }>();
      // Phones' lines (POST /api/logs) get the day's budget less the worker's reserve, so they can't crowd out its errors.
      const fromPhones = lines.every((l) => l.service === "client" || l.service === "sw");
      const room = Math.max(0, fromPhones ? Math.min(MAX_DURABLE_PER_DAY - SERVER_RESERVE_PER_DAY - (kept?.phone ?? 0), MAX_DURABLE_PER_DAY - (kept?.n ?? 0)) : MAX_DURABLE_PER_DAY - (kept?.n ?? 0));
      if (room < lines.length) {
        dropped += lines.length - room;
        lines = lines.slice(0, room);
      }
    }
    if (dropped) {
      // Not durable itself (it would be dropped too); it is counted in the roll-up below.
      emit("warn", "log.dropped", { count: dropped, cap: fromScope ? "request" : "day" }, { outcome: "skipped" });
      scope.lines.splice(0);
    }
    const rolls = [...scope.rollup.values()];
    scope.rollup.clear();
    const stmts = [
      ...lines.map((l) =>
        db
          .prepare(`INSERT INTO log_lines (${LINE_COLS}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .bind(l.ts, l.ts.slice(0, 10), l.level, l.service, l.event, l.outcome ?? null, l.request_id ?? null, l.trace ?? null, l.route ?? null, l.method ?? null, l.status ?? null, l.duration_ms ?? null, l.role ?? null, l.actor ?? null, l.version ?? null, l.phase ?? null, l.fields ? JSON.stringify(l.fields).slice(0, 1000) : null, l.error ? JSON.stringify(l.error).slice(0, 2000) : null, l.trip_id ?? null),
      ),
      ...rolls.map((r) =>
        db
          .prepare(
            `INSERT INTO log_rollup_trip (trip_id,day,service,event,outcome,route,step,role,status_class,n,dur_n,dur_sum,dur_max,b0,b1,b2,b3,b4) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
             ON CONFLICT(trip_id,day,service,event,outcome,route,step,role,status_class) DO UPDATE SET n=n+excluded.n, dur_n=dur_n+excluded.dur_n, dur_sum=dur_sum+excluded.dur_sum,
               dur_max=MAX(dur_max,excluded.dur_max), b0=b0+excluded.b0, b1=b1+excluded.b1, b2=b2+excluded.b2, b3=b3+excluded.b3, b4=b4+excluded.b4`,
          )
          .bind(r.trip_id, r.day, r.service, r.event, r.outcome, r.route, r.step, r.role, r.status_class, r.n, r.dur_n, r.dur_sum, r.dur_max, ...r.b),
      ),
    ];
    if (stmts.length) await db.batch(stmts);
  } catch (e) {
    emit("warn", "log.persist_failed", { lines: scope.lines.length }, { err: e });
  }
}

// ---------- the roll-up of cheap, frequent requests (R6) ----------
/**
 * Routes whose requests are frequent and cheap (a photo, the health check, the weather): their `api.request` line
 * still goes to the console once per request, but their roll-up counts wait in this isolate and reach D1 together,
 * at most once per ROLLUP_FLUSH_MS (or every ROLLUP_FLUSH_REQUESTS requests), instead of one D1 write each. A
 * request that logged a warning or error is never buffered. An isolate that dies loses at most that window's counts.
 */
export const BUFFERED_ROUTES = new Set(["/api/img/:name", "/api/health", "/api/weather"]);
export const ROLLUP_FLUSH_MS = 5 * 60_000;
export const ROLLUP_FLUSH_REQUESTS = 200;
const buffered: { rollup: Map<string, Roll>; requests: number; since: number } = { rollup: new Map(), requests: 0, since: Date.now() };

/** Keep this scope's roll-up in the isolate buffer instead of writing it now. False when it must be written itself. */
export function bufferRollup(scope: LogScope): boolean {
  if (!scope.route || !BUFFERED_ROUTES.has(scope.route) || scope.lines.length || scope.dropped) return false;
  for (const [key, r] of scope.rollup) {
    const had = buffered.rollup.get(key);
    if (!had) buffered.rollup.set(key, { ...r, b: [...r.b] as Roll["b"] });
    else {
      had.n += r.n;
      had.dur_n += r.dur_n;
      had.dur_sum += r.dur_sum;
      had.dur_max = Math.max(had.dur_max, r.dur_max);
      for (let i = 0; i < 5; i++) had.b[i] += r.b[i];
    }
  }
  scope.rollup.clear();
  buffered.requests++;
  return true;
}

/** Due for a flush: old enough or big enough (`force`: whenever there is anything, e.g. the cron tick). */
export const rollupDue = (force = false, t = Date.now()) => buffered.rollup.size > 0 && (force || t - buffered.since >= ROLLUP_FLUSH_MS || buffered.requests >= ROLLUP_FLUSH_REQUESTS);

/** Write the buffered counts to D1 in one batch (through persistScope, so the same caps and failure handling apply). */
export async function flushRollup(db: LogDb | undefined, force = false): Promise<void> {
  if (!rollupDue(force)) return;
  const scope = newScope("api");
  for (const [k, r] of buffered.rollup) scope.rollup.set(k, r);
  buffered.rollup = new Map();
  buffered.requests = 0;
  buffered.since = Date.now();
  await persistScope(db, scope);
}

/**
 * An ExecutionContext whose waitUntil tasks are remembered, so the durable write runs after them and keeps
 * what they logged too.
 */
export function trackingContext<C extends WaitCtx>(ctx: C | undefined): { ctx: C; settled: () => Promise<void> } {
  const tasks: Promise<unknown>[] = [];
  const wrapped = {
    waitUntil(p: Promise<unknown>) {
      tasks.push(p);
      ctx?.waitUntil(p);
    },
    passThroughOnException() {
      ctx?.passThroughOnException();
    },
    props: (ctx as (C & { props?: unknown }) | undefined)?.props ?? {},
  } as unknown as C;
  const settled = async () => {
    // Tasks may add tasks: wait until none are new.
    for (let seen = 0; seen < tasks.length; ) {
      const batch = tasks.slice(seen);
      seen = tasks.length;
      await Promise.allSettled(batch);
    }
  };
  return { ctx: wrapped, settled };
}

// ---------- retention (the cron's purge step) ----------
export const LOG_LINES_DAYS = 90;
export const LOG_ROLLUP_DAYS = 400;
/** Drop durable lines older than LOG_LINES_DAYS and roll-ups older than LOG_ROLLUP_DAYS. Returns rows removed. */
export async function purgeOldLogs(db: LogDb, t = Date.now()): Promise<number> {
  const day = (days: number) => new Date(t - days * 86_400_000).toISOString().slice(0, 10);
  const [a, b, c] = await db.batch([db.prepare("DELETE FROM log_lines WHERE day<?").bind(day(LOG_LINES_DAYS)), db.prepare("DELETE FROM log_rollup WHERE day<?").bind(day(LOG_ROLLUP_DAYS)), db.prepare("DELETE FROM log_rollup_trip WHERE day<?").bind(day(LOG_ROLLUP_DAYS))]);
  return (a.meta.changes ?? 0) + (b.meta.changes ?? 0) + (c.meta.changes ?? 0);
}
