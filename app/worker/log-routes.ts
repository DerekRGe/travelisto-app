/**
 * Logs over HTTP (docs/logging.md):
 *   POST /api/logs                 warn/error lines from the app and its service worker (family too, like /api/events)
 *   GET  /api/triage/logs          durable warn/error lines (the operator's triage token only)
 *   GET  /api/triage/logs/rollup   daily counts and durations per event, outcome, route, role, status class
 *   GET  /api/admin/logs[/rollup]  the same two reads for a platform admin (the `platform.admin` grant, or ADMIN_TOKEN)
 *
 * Who reads (H.2, audit A2): the log tables are shared by every trip, so a read shows all of them; each line and count carries its trip
 * (`trip_id`, null for a platform line; H.12) and `?trip=<id>` or `?platform=1` narrows to one trip or to the platform's own.
 * Only the operator reads: the operator's own TRIAGE_TOKEN (their scripts; it is not trip-scoped) and a platform admin. A run token
 * (the routine's per-trip credential) is refused with 403 wherever it arrives, and travelers, family and trip owners without the
 * platform grant never get past the gates (401/403). A phone's lines are checked
 * against the registry like the worker's own; who sent them comes from the session, never from the body.
 */
import { z } from "zod";
import { ERROR_MESSAGES, cleanFields, cleanRequestId, cleanRoute, redactStack } from "../src/shared/log-core";
import { LOG_EVENTS, LOG_LEVELS, LOG_OUTCOMES, LOG_SERVICES, type LogEventName, type LogLevel } from "../src/shared/log-events";
import { all, now, type Row } from "./db";
import type { App, Ctx } from "./env";
import { err, isoDate, parse } from "./http";
import { emit, log } from "./log";
import { withinRateLimit } from "./ratelimit";

export const MAX_CLIENT_LINES = 20;
/** Posts a minute per person: a phone reports a handful of errors per session at most (src/lib/log.ts caps it). */
const POSTS_PER_MINUTE = 10;
/** Lines a day per person (R10d): one phone can't use up the day's durable budget (MAX_DURABLE_PER_DAY). */
export const CLIENT_LINES_PER_DAY = 150;

/** Count `n` lines against this person's day (UTC); false once over CLIENT_LINES_PER_DAY. Fails open, like the rate limit. */
async function withinDailyLines(db: D1Database, key: string, n: number, t = Date.now()): Promise<boolean> {
  const day = Math.floor(t / 86_400_000) * 86_400_000;
  try {
    const row = await db
      .prepare(
        `INSERT INTO api_rate_limits (key,window_start,count) VALUES (?,?,?)
         ON CONFLICT(key) DO UPDATE SET
           count=CASE WHEN api_rate_limits.window_start<? THEN excluded.count ELSE api_rate_limits.count+excluded.count END,
           window_start=CASE WHEN api_rate_limits.window_start<? THEN excluded.window_start ELSE api_rate_limits.window_start END
         RETURNING count`,
      )
      .bind(key, day, n, day, day)
      .first<{ count: number }>();
    return (row?.count ?? 0) <= CLIENT_LINES_PER_DAY;
  } catch {
    return true;
  }
}
const MAX_AGE_MS = 24 * 3_600_000;
const slug = (max: number) => z.string().regex(new RegExp(`^[A-Za-z0-9][A-Za-z0-9_.:-]{0,${max - 1}}$`));

const clientLine = z
  .object({
    event: z.string().max(60),
    level: z.enum(LOG_LEVELS),
    outcome: z.enum(LOG_OUTCOMES).optional(),
    route: z.string().max(100).optional(),
    fields: z.record(z.string().max(40), z.unknown()).optional(),
    error: z.object({ class: slug(40), code: slug(40).optional(), msg: z.enum(ERROR_MESSAGES), stack: z.string().max(3000).optional() }).strict().optional(),
    /** The request id the error is about (a failed API call's x-request-id), or the phone's own "Ref" id. */
    ref: z.string().max(64).optional(),
    /** The app launch's random id: ties a session's lines together (the `trace`). */
    session: z.string().regex(/^[a-z0-9]{6,32}$/).optional(),
    version: z.string().max(40).optional(),
    /** How long ago it happened, in ms (lines wait while offline). */
    ago: z.number().int().min(0).max(MAX_AGE_MS).optional(),
  })
  .strict();
const batch = z.object({ lines: z.array(clientLine).min(1).max(MAX_CLIENT_LINES) }).strict();

const isClientEvent = (name: string): name is LogEventName => Object.hasOwn(LOG_EVENTS, name) && ["client", "sw"].includes(LOG_EVENTS[name as LogEventName].service);

async function receive(c: Ctx) {
  const [d, bad] = await parse(c, batch);
  if (bad) return bad;
  if (!(await withinRateLimit(c.env.DB, `${c.get("email")}:logs`, POSTS_PER_MINUTE))) {
    c.header("Retry-After", "60");
    return err(c, 429, "Too many log lines; try again in a minute");
  }
  if (!(await withinDailyLines(c.env.DB, `${c.get("email")}:log-lines-day`, d.lines.length))) {
    log.reject("log_budget");
    c.header("Retry-After", String(Math.ceil((86_400_000 - (Date.now() % 86_400_000)) / 1000)));
    return err(c, 429, "Enough log lines from you today; try again tomorrow");
  }
  const t = Date.now();
  let accepted = 0;
  let dropped = 0;
  for (const l of d.lines) {
    // An unknown event, or a level the registry doesn't allow (its own, or error), is dropped, not stored.
    if (!isClientEvent(l.event) || (l.level !== LOG_EVENTS[l.event].level && l.level !== "error")) {
      dropped++;
      continue;
    }
    const clean = cleanFields(l.event, l.fields, true);
    emit(l.level as LogLevel, l.event, clean.fields as never, {
      ts: new Date(t - (l.ago ?? 0)).toISOString(),
      outcome: l.outcome,
      route: cleanRoute(l.route) ?? "/*",
      method: "",
      request_id: cleanRequestId(l.ref),
      trace: l.session,
      version: l.version,
      error: l.error && { class: l.error.class, code: l.error.code, msg: l.error.msg, stack: l.level === "error" ? redactStack(l.error.stack) : undefined },
      redacted: clean.redacted,
    });
    accepted++;
  }
  log.debug("logs.received", { accepted, dropped });
  return c.json({ ok: true, accepted }, 201);
}

// ---------- reading (the operator: triage token or platform admin) ----------
/** Refuses a trip-scoped credential. `agentRun` is set only by triageAuth, when the bearer was a run token; the /admin gate sets none. */
const operatorOnly = (read: (c: Ctx) => Promise<Response>) => async (c: Ctx) => {
  if (c.get("agentRun")) {
    log.reject("not_admin");
    return c.json({ error: "Forbidden" }, 403);
  }
  return read(c);
};

const range = (c: Ctx) => {
  const q = z.object({ from: isoDate.optional(), to: isoDate.optional() }).safeParse({ from: c.req.query("from") || undefined, to: c.req.query("to") || undefined });
  if (!q.success) return null;
  const to = q.data.to ?? now().slice(0, 10);
  const from = q.data.from ?? new Date(Date.parse(`${to}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);
  return { from, to };
};
/** `?trip=<id>` (one trip) or `?platform=1` (lines no trip owns); both unset is everything. Null when the query is not valid. */
const TRIP_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const tripFilter = (c: Ctx): { clause: string; binds: string[] } | null => {
  const trip = c.req.query("trip") || undefined;
  const platform = c.req.query("platform") === "1";
  if (trip && platform) return null;
  if (trip) return TRIP_ID.test(trip) ? { clause: "trip_id=?", binds: [trip] } : null;
  return { clause: platform ? "COALESCE(trip_id,'')=''" : "", binds: [] };
};
const TRIP_ERROR = "trip must be a trip id, and not together with platform=1";
const pick = <T extends readonly string[]>(list: T, v: string | undefined) => (v && (list as readonly string[]).includes(v) ? v : undefined);
const json = (s: unknown) => {
  try {
    return typeof s === "string" ? (JSON.parse(s) as unknown) : null;
  } catch {
    return null;
  }
};

async function lines(c: Ctx) {
  const r = range(c);
  if (!r) return err(c, 400, "from and to must be YYYY-MM-DD");
  const where = ["day>=?", "day<=?"];
  const binds: unknown[] = [r.from, r.to];
  const tf = tripFilter(c);
  if (!tf) return err(c, 400, TRIP_ERROR);
  if (tf.clause) (where.push(tf.clause), binds.push(...tf.binds));
  const level = pick(LOG_LEVELS, c.req.query("level"));
  if (level) (where.push("level=?"), binds.push(level));
  const service = pick(LOG_SERVICES, c.req.query("service"));
  if (service) (where.push("service=?"), binds.push(service));
  const outcome = pick(LOG_OUTCOMES, c.req.query("outcome"));
  if (outcome) (where.push("outcome=?"), binds.push(outcome));
  const event = c.req.query("event");
  if (event) (where.push("event=?"), binds.push(event.slice(0, 60)));
  // A "Ref: 8f1a2b3c" someone quoted: a prefix of the request id is enough.
  const rid = c.req.query("request_id");
  if (rid) {
    if (!/^[A-Za-z0-9-]{4,64}$/.test(rid)) return err(c, 400, "request_id must be the id or its first characters");
    where.push("request_id LIKE ?");
    binds.push(`${rid}%`);
  }
  const limit = Math.min(500, Math.max(1, Number(c.req.query("limit")) || 100));
  const rows = await all<Row>(c.env.DB, `SELECT * FROM log_lines WHERE ${where.join(" AND ")} ORDER BY ts DESC LIMIT ${limit}`, ...binds);
  return c.json({ ...r, lines: rows.map(({ id: _id, day: _day, fields, error, trip_id, ...l }) => ({ ...l, trip_id: trip_id ?? null, fields: json(fields), error: json(error) })) });
}

/** Upper bounds of the duration buckets b0..b4 (worker/log.ts). The last is the row's max. */
const BUCKET_TOPS = [50, 200, 1000, 5000];
/** An approximate percentile: the upper bound of the bucket where the q-th share of durations falls. */
export function percentile(b: number[], max: number, q: number): number | null {
  const total = b.reduce((a, x) => a + x, 0);
  if (!total) return null;
  let seen = 0;
  for (let i = 0; i < b.length; i++) {
    seen += b[i];
    if (seen >= q * total) return i < BUCKET_TOPS.length ? Math.min(BUCKET_TOPS[i], max) : max;
  }
  return max;
}

/** The per-trip counts (migration 0075), and the older counts kept before that, which no trip owns up to: shown as trip "unattributed". */
const COLS = "day,service,event,outcome,route,step,role,status_class,n,dur_n,dur_sum,dur_max,b0,b1,b2,b3,b4";
const ROLLUP_ROWS = `SELECT trip_id,${COLS} FROM log_rollup_trip UNION ALL SELECT 'unattributed' AS trip_id,${COLS} FROM log_rollup`;

async function rollup(c: Ctx) {
  const r = range(c);
  if (!r) return err(c, 400, "from and to must be YYYY-MM-DD");
  const where = ["day>=?", "day<=?"];
  const binds: unknown[] = [r.from, r.to];
  const tf = tripFilter(c);
  if (!tf) return err(c, 400, TRIP_ERROR);
  if (tf.clause) (where.push(tf.clause.replace("COALESCE(trip_id,'')", "trip_id")), binds.push(...tf.binds));
  const service = pick(LOG_SERVICES, c.req.query("service"));
  if (service) (where.push("service=?"), binds.push(service));
  const event = c.req.query("event");
  if (event) (where.push("event=?"), binds.push(event.slice(0, 60)));
  // ?sum=1 adds the days up; otherwise one row per day.
  const sum = c.req.query("sum") === "1";
  const keys = `trip_id,${sum ? "" : "day,"}service,event,outcome,route,step,role,status_class`;
  const rows = await all<Row>(
    c.env.DB,
    `SELECT ${keys}, SUM(n) n, SUM(dur_n) dur_n, SUM(dur_sum) dur_sum, MAX(dur_max) dur_max, SUM(b0) b0, SUM(b1) b1, SUM(b2) b2, SUM(b3) b3, SUM(b4) b4
     FROM (${ROLLUP_ROWS}) WHERE ${where.join(" AND ")} GROUP BY ${keys} ORDER BY ${sum ? "" : "day,"}n DESC LIMIT 2000`,
    ...binds,
  );
  return c.json({
    ...r,
    rows: rows.map(({ b0, b1, b2, b3, b4, dur_sum, dur_n, dur_max, trip_id, ...k }) => {
      const b = [b0, b1, b2, b3, b4].map(Number);
      const n = Number(dur_n);
      return { ...k, trip_id: trip_id === "" ? null : trip_id, dur_n: n, avg_ms: n ? Math.round(Number(dur_sum) / n) : null, p50_ms: percentile(b, Number(dur_max), 0.5), p95_ms: percentile(b, Number(dur_max), 0.95), max_ms: n ? Number(dur_max) : null };
    }),
  });
}

export function registerLogRoutes(app: App) {
  app.post("/logs", receive);
  app.get("/triage/logs", operatorOnly(lines));
  app.get("/triage/logs/rollup", operatorOnly(rollup));
  // The platform admin's way in (the gate is `app.use("/admin/*", requirePlatformAdmin)`, ahead of these).
  app.get("/admin/logs", operatorOnly(lines));
  app.get("/admin/logs/rollup", operatorOnly(rollup));
}
