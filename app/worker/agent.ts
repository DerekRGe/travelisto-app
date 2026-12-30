/**
 * The agent's way in (roadmap 5.0, docs/phase-5-scope.md section 2): how the routine reaches exactly one trip.
 *
 *   portal host, platform agent token (`AGENT_TOKEN`, a secret held only by the routine's environment):
 *     GET  /api/agent/queue                 the trips with waiting work (never one with no assistant, roadmap G.11): ids, hostnames, counts (ideas, emails, bookings, proposals,
 *                                           kickoff, discover, translations) and ages. No trip content.
 *     POST /api/agent/runs {trip}           take that trip's lock and get a run token for it alone (409 when another run holds it, or no assistant runs for it)
 *     POST /api/agent/runs/:run/release     { failed? }: let go of the lock and end the run (the same as /triage/unlock with the run token)
 *     POST /api/agent/runs/:run/reports     { kind, title, body }: something wrong with the engine that every trip would hit, filed by the
 *                                           run (released or not, within a day of its start) and made a GitHub issue; at most 5 a run
 *
 *   the trip's own host, run token:
 *     /api/triage/*                         every triage route, for THIS trip only; `triageAuth` (worker/auth.ts) calls `checkRunToken`
 *     GET /api/triage/context               what any run starts from: settings, profile, setup answers, resources, roster, group rules, stop outcomes, look, phase
 *
 * A run token is random, stored only as its SHA-256 with its trip and an expiry (the lock's hour), and refused when it is
 * presented for another trip, after it expires, once its run is released, or once its run no longer holds the trip's lock. The
 * platform token can do nothing but these four routes. Every write a run makes is recorded with its run id (`run_writes`).
 */
import { z } from "zod";
import type { MiddlewareHandler } from "hono";
import { addDays, tripToday } from "../src/shared/deadline";
import { hashToken, rosterNow } from "./accounts";
import { tripAssistant } from "./assistant";
import { timingSafeEqual } from "./auth";
import { getMeta, metaStmt, now } from "./db";
import type { App, AppEnv, Ctx, Env } from "./env";
import { err, parse } from "./http";
import { log, identify } from "./log";
import { readGroupRules } from "./group-rules";
import { stopOutcomeState } from "./stops";
import { currentTrip, currentTripId, runWithTrip, tripData } from "./trip-context";
import { allTrips } from "./trips";
import { listThemes } from "./themes";
import { BACKDROP_IDS, FONT_IDS, HERO_IDS, PALETTE_KEYS, ThemeSchema } from "../src/shared/theme";
import { ART_FORMAT } from "../src/shared/theme-art";
import { loadProfile } from "./trip-profile";
import { listResources } from "./resources";
import { translationsWaiting } from "./plan/translated";
import { acquireLock, currentLock, releaseLock, resetFireAttempts, waitingWork } from "./triage";
import { ROUTINE_REPORTS_PER_RUN, type RoutineReportAnswer, RoutineReportBodySchema } from "../src/shared/routine-report";
import { deliverIssue } from "./github-issues";

/** A run token lives as long as the lock it was given with: an hour. */
export const RUN_TTL_MS = 60 * 60_000;
/** How long after a run began it may still file a report: well past its hour, for the summary it writes after releasing the trip. */
export const REPORT_WINDOW_MS = 24 * 3_600_000;
const TOKEN_PREFIX = "trun_";
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

/** The routine's own credential, on the portal host only. */
const agentAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const expected = c.env.AGENT_TOKEN;
  const header = c.req.header("Authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!expected || !token || !timingSafeEqual(token, expected)) {
    log.reject("bad_token");
    return c.json({ error: "Unauthorized" }, 401);
  }
  await identify(c.env, "triage");
  await next();
};

/** The trips the routine may work on: live ones (a trip waiting for its address is not reachable at it yet). */
async function liveTrips(env: Env) {
  const live = new Set((await env.DB.prepare("SELECT id FROM trips WHERE status='live'").all<{ id: string }>()).results.map((r) => r.id));
  // An archived trip is read-only: no routine runs on it (roadmap U.5c).
  return (await allTrips(env)).filter((t) => live.has(t.id) && t.life !== "archived");
}

const NO_ASSISTANT = "No assistant runs for this trip: its owner turned it off, or this copy runs none (ASSISTANT=none)";

const claimBody = z.object({ trip: z.string().min(1).max(100) }).strict();
const releaseBody = z.object({ failed: z.boolean().optional() }).strict();

interface RunRow {
  id: string;
  trip_id: string;
  expires_at: string;
  released_at: string | null;
}

/** End a run: its token is refused from now on. Idempotent. */
export const revokeRun = (env: Env, run: string) => env.DB.prepare("UPDATE agent_runs SET released_at=? WHERE id=? AND released_at IS NULL").bind(now(), run).run();

/** Routes on the portal host (worker/index.ts registers them on the portal app). */
export function registerAgentRoutes(app: App) {
  app.use("/agent/*", agentAuth);

  app.get("/agent/queue", async (c) => {
    const t = Date.now();
    const trips = [];
    for (const trip of await liveTrips(c.env)) {
      // One trip at a time, each in its own scope: a trip that cannot be read is left out, never the whole queue.
      try {
        const w = await runWithTrip(c.env, trip, async () => {
          // Nothing to list where no assistant runs for this trip (roadmap G.11), translations included.
          if (!tripAssistant(c.env)) return null;
          const work = await waitingWork(t);
          return { ...work, counts: { ...work.counts, translations: await translationsWaiting(c.env) } };
        });
        if (!w) continue;
        const any = Object.values(w.counts).some((n) => n > 0);
        if (!any && !w.due && !w.stuck && !w.quiet) continue;
        trips.push({ trip: trip.id, hostname: trip.hostname, ready: w.due || w.stuck || (any && !w.quiet), stuck: w.stuck, locked: w.locked, counts: w.counts, oldest_at: w.oldest_at });
      } catch (e) {
        log.warn("db.read_degraded", { part: "trips" }, { err: e });
      }
    }
    return c.json({ trips }, 200, { "cache-control": "no-store" });
  });

  app.post("/agent/runs", async (c) => {
    const [d, bad] = await parse(c, claimBody);
    if (bad) return bad;
    const trip = (await liveTrips(c.env)).find((t) => t.id === d.trip);
    if (!trip) {
      log.warn("agent.run_refused", { reason: "not_live" });
      return err(c, 404, "No live trip has that id");
    }
    // Refused before any lock is taken (roadmap G.11). A run that already holds the lock when the owner turns the assistant off is
    // left to finish its hour: its token is not revoked, and what it writes is what it was claimed to do.
    if (!(await runWithTrip(c.env, trip, () => tripAssistant(c.env)))) {
      log.warn("agent.run_refused", { reason: "assistant_off" });
      return err(c, 409, NO_ASSISTANT);
    }
    const run = `run_${b64url(crypto.getRandomValues(new Uint8Array(12)))}`;
    // Everything from taking the lock to the answer is one claim: if any step after (or inside) the lock fails, this request lets go of
    // exactly the lock it took (by its own run id, so another run's lock is never touched) and the trip can be claimed again at once.
    try {
      const lock = await runWithTrip(c.env, trip, () => acquireLock(run));
      if (!lock) {
        log.warn("agent.run_refused", { reason: "locked" });
        return err(c, 409, "Another run holds this trip");
      }
      // Read again now the lock is held: an owner who turned it off since the check above gets no new run.
      const kept = await c.env.DB.prepare("SELECT json_extract(settings,'$.assistantOff') AS off FROM trips WHERE id=?").bind(trip.id).first<{ off: number | null }>();
      if (kept?.off) {
        await runWithTrip(c.env, trip, () => releaseLock(run, true));
        log.warn("agent.run_refused", { reason: "assistant_off" });
        return err(c, 409, NO_ASSISTANT);
      }
      const token = TOKEN_PREFIX + b64url(crypto.getRandomValues(new Uint8Array(32)));
      const expires_at = new Date(Date.parse(lock.at) + RUN_TTL_MS).toISOString();
      await c.env.DB.prepare("INSERT INTO agent_runs (id, trip_id, token_hash, created_at, expires_at) VALUES (?,?,?,?,?)").bind(run, trip.id, await hashToken(token), lock.at, expires_at).run();
      await resetFireAttempts(c.env); // the routine is running: the next fire needs no backoff
      log.info("agent.run_claimed", {}, { outcome: "ok" });
      return c.json({ run, token, expires_at, trip: { id: trip.id, hostname: trip.hostname }, api: `https://${trip.hostname}/api` }, 201, { "cache-control": "no-store" });
    } catch (e) {
      log.warn("agent.run_refused", { reason: "claim_failed" }, { err: e });
      // A failed release leaves the lock to expire (RUN_TTL); the row, if it was written, is ended too so its token is dead.
      await runWithTrip(c.env, trip, () => releaseLock(run, true)).catch((e2) => log.warn("agent.run_refused", { reason: "release_failed" }, { err: e2 }));
      await revokeRun(c.env, run).catch(() => undefined);
      return err(c, 503, "The claim failed and was undone; try again");
    }
  });

  // A run's report about the engine (something every trip would hit): kept, then made a GitHub issue labelled `from-routine`
  // (worker/github-issues.ts). On the portal host with the platform token, like release, because a run files it with its summary,
  // after it has released the trip (when its run token no longer works). The run must exist and have begun within REPORT_WINDOW_MS;
  // it may file ROUTINE_REPORTS_PER_RUN, and the same title again from the same run is the same report.
  app.post("/agent/runs/:run/reports", async (c) => {
    const [d, bad] = await parse(c, RoutineReportBodySchema);
    if (bad) return bad;
    const run = await c.env.DB.prepare("SELECT id, trip_id, created_at FROM agent_runs WHERE id=?").bind(c.req.param("run")).first<{ id: string; trip_id: string; created_at: string }>();
    if (!run) {
      log.info("agent.report", { kind: d.kind, outcome: "no_run" });
      return err(c, 404, "No such run");
    }
    if (Date.parse(run.created_at) + REPORT_WINDOW_MS <= Date.now()) {
      log.info("agent.report", { kind: d.kind, outcome: "too_old" });
      return err(c, 403, "That run began too long ago to file a report");
    }
    const id = `rr_${b64url(crypto.getRandomValues(new Uint8Array(12)))}`;
    // One statement: kept unless the run has filed its share; the same title from the same run is ignored here (its unique index) and answered below.
    const r = await c.env.DB.prepare(
      `INSERT OR IGNORE INTO routine_reports (id, run_id, trip_id, kind, title, body, created_at)
       SELECT ?1,?2,?3,?4,?5,?6,?7 WHERE (SELECT COUNT(*) FROM routine_reports WHERE run_id=?2) < ?8`,
    )
      .bind(id, run.id, run.trip_id, d.kind, d.title, d.body, now(), ROUTINE_REPORTS_PER_RUN)
      .run();
    if (!r.meta.changes) {
      const same = await c.env.DB.prepare("SELECT id, issue_number FROM routine_reports WHERE run_id=? AND title=?").bind(run.id, d.title).first<{ id: string; issue_number: number | null }>();
      if (same) {
        log.info("agent.report", { kind: d.kind, outcome: "duplicate" });
        return c.json({ id: same.id, issue: same.issue_number, duplicate: true } satisfies RoutineReportAnswer, 200, { "cache-control": "no-store" });
      }
      log.info("agent.report", { kind: d.kind, outcome: "run_limit" });
      return c.json({ error: `This run has filed ${ROUTINE_REPORTS_PER_RUN} reports, the most one run may`, code: "run_limit" }, 429, { "cache-control": "no-store" });
    }
    log.info("agent.report", { kind: d.kind, outcome: "kept" });
    const issue = await deliverIssue(c.env, "routine", id).catch(() => null);
    return c.json({ id, issue } satisfies RoutineReportAnswer, 201, { "cache-control": "no-store" });
  });

  app.post("/agent/runs/:run/release", async (c) => {
    const [d, bad] = await parse(c, releaseBody);
    if (bad) return bad;
    const row = await c.env.DB.prepare("SELECT id, trip_id, expires_at, released_at FROM agent_runs WHERE id=?").bind(c.req.param("run")).first<RunRow>();
    if (!row) return err(c, 404, "No such run");
    const trip = (await allTrips(c.env)).find((t) => t.id === row.trip_id);
    const out = trip ? await runWithTrip(c.env, trip, () => releaseLock(row.id, !!d.failed)) : "not_held";
    await revokeRun(c.env, row.id);
    return c.json({ ok: true, ...(out === "not_held" ? { note: "not held" } : out === "failed" ? { failed: true } : {}) });
  });
}

/**
 * For `triageAuth`: a bearer that looks like a run token is checked here. Its answer is the run id, or a refusal. The token must
 * be for THIS trip, unexpired, unreleased, and its run must still hold the trip's lock.
 */
export async function checkRunToken(env: Env, token: string): Promise<{ run: string } | { refuse: 401 | 403 } | null> {
  if (!token.startsWith(TOKEN_PREFIX)) return null;
  const row = await env.DB.prepare("SELECT id, trip_id, expires_at, released_at FROM agent_runs WHERE token_hash=?").bind(await hashToken(token)).first<RunRow>();
  if (!row || row.released_at || Date.parse(row.expires_at) <= Date.now()) return { refuse: 401 };
  if (row.trip_id !== currentTripId()) return { refuse: 403 };
  const lock = await currentLock();
  if (lock?.run !== row.id) return { refuse: 401 };
  return { run: row.id };
}

/** Whether a lock or unlock body names the caller's own run (always true for the operator's triage token). */
export const ownRun = (c: Ctx, run: string) => {
  const mine = c.get("agentRun");
  return !mine || mine === run;
};

/** Record a write the run made (after its answer is known). Fails soft: the write itself has happened. */
export async function recordRunWrite(c: Ctx, status: number) {
  const run = c.get("agentRun");
  if (!run || c.req.method === "GET" || c.req.method === "HEAD") return;
  try {
    await tripData().prepare("INSERT INTO run_writes (run_id, at, method, route, status) VALUES (?,?,?,?,?)").bind(run, now(), c.req.method, new URL(c.req.url).pathname.slice(0, 300), status).run();
  } catch (e) {
    log.error("db.write_failed", e, { part: "run_writes" });
  }
}

/** The trip's phase on its own calendar, from its settings (the app also counts a later flight home; a run needs no more). */
function phaseOf(start: string, end: string, today = tripToday()) {
  if (today < addDays(start, -7)) return "planning" as const;
  if (today < start) return "final-week" as const;
  if (today <= end) return "trip" as const;
  return "after" as const;
}

const json = (v: string | null): unknown => {
  if (v === null) return null;
  try {
    return JSON.parse(v);
  } catch {
    return null;
  }
};

const creditsBody = z.object({ service: z.enum(["scrapecreators", "supadata"]), credits: z.number().int().min(1).max(1000), backlog_id: z.string().max(100).optional() }).strict();

/** Trip-host routes for any triage caller (the run token or the operator's token). */
export function registerAgentTripRoutes(app: App) {
  // Videos (roadmap 5.10): each spend of a shared video service's credits, recorded in the trip it was for; GET totals them by service.
  app.post("/triage/video-credits", async (c) => {
    const [d, bad] = await parse(c, creditsBody);
    if (bad) return bad;
    await tripData()
      .prepare("INSERT INTO video_credits (at, service, credits, run_id, backlog_id) VALUES (?,?,?,?,?)")
      .bind(now(), d.service, d.credits, c.get("agentRun") ?? null, d.backlog_id ?? null)
      .run();
    log.info("video.credits_spent", { service: d.service, credits: d.credits });
    return c.json({ ok: true }, 201);
  });
  // The kickoff (roadmap 5.7): a trip made with the setup form waits in the queue for its first outline until a run says it is done.
  // `stage` records how far it got: "research" (pages written, route sketches proposed to the owner) or "draft" (the chosen route drafted).
  app.post("/triage/kickoff", async (c) => {
    const [d, bad] = await parse(c, z.object({ stage: z.enum(["research", "draft"]) }).strict());
    if (bad) return bad;
    const at = now();
    await tripData().batch([metaStmt(tripData(), "kickoff_stage", d.stage), ...(d.stage === "draft" ? [metaStmt(tripData(), "kickoff_done_at", at)] : [])]);
    return c.json({ ok: true, stage: d.stage, done: d.stage === "draft" });
  });

  // A suggested look (roadmap 5.9): what a run may choose from, and a check of a look before it is proposed. A run never sets the
  // trip's look: it proposes one to the owner (`decider: owner`, `look:` in a change set, roadmap 5.8). `art`: the format and limits of a
  // look's own backdrop and drawing (roadmap 5.17), so the skill holds no numbers of its own.
  app.get("/triage/themes", async (c) => {
    const looks = (await listThemes(c.env)).map((t) => ({ id: t.id, name: t.name, theme: t.theme }));
    return c.json({ looks, fonts: FONT_IDS, backdrops: BACKDROP_IDS, heroes: HERO_IDS, palette: PALETTE_KEYS, art: ART_FORMAT, current: currentTrip()!.theme }, 200, { "cache-control": "no-store" });
  });
  app.post("/triage/themes/check", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return err(c, 400, "Invalid JSON body");
    }
    const r = ThemeSchema.safeParse(body);
    if (!r.success) return c.json({ ok: false, problems: r.error.issues.map((i) => `${i.path.join(".") || "theme"}: ${i.message}`) });
    return c.json({ ok: true, theme: r.data });
  });

  app.get("/triage/video-credits", async (c) => {
    const rows = (await tripData().prepare("SELECT service, SUM(credits) AS credits, COUNT(*) AS spends FROM video_credits GROUP BY service ORDER BY service").all()).results;
    return c.json({ totals: rows }, 200, { "cache-control": "no-store" });
  });

  app.get("/triage/context", async (c) => {
    const trip = currentTrip()!;
    const db = tripData();
    const [profile, setup, rules, outcomes, resources] = await Promise.all([loadProfile(db), getMeta(db, "setup"), readGroupRules(db), stopOutcomeState(db), listResources(db)]);
    const s = trip.settings;
    return c.json(
      {
        trip: { id: trip.id, hostname: trip.hostname },
        run: c.get("agentRun") ?? null,
        today: tripToday(),
        phase: phaseOf(s.dates.start, s.dates.end),
        settings: s,
        // The trip's profile (roadmap 5.5) and the setup form's answers; null for a trip that has none (an imported one).
        profile,
        setup: json(setup),
        // How far the kickoff got (roadmap 5.7): null before it starts, "research" once the route sketches are with the owner, "draft" when done.
        kickoff: setup ? ((await getMeta(db, "kickoff_stage")) ?? null) : null,
        // Links and files given for planning (roadmap 5.6); a file's bytes are at GET /api/triage/resources/:id/file.
        resources,
        // People by account id: trip data names people by id, never by display name.
        roster: rosterNow().members.map((m) => ({ id: m.userId, name: m.name, role: m.role })),
        group_rules: rules,
        stop_outcomes: outcomes.stop_outcomes,
        look: trip.theme,
      },
      200,
      { "cache-control": "no-store" },
    );
  });
}
