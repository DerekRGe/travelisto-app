/**
 * The worker: the `/api` Hono app, the static-site gate, the crons and forwarded booking emails.
 *
 * Each domain lives in its own module and registers its routes here, in this order. The `/api` middleware order
 * is part of the security model and is written in one place: worker/api-apps.ts ("Middleware order").
 */
import { Hono } from "hono";
import type { BlankSchema } from "hono/types";
import { accountLang, ensureRoster } from "./accounts";
import { assetGate } from "./assets";
import { backupTick } from "./backup";
import { fileCopyTick } from "./file-copies";
import { drainPendingDeletes } from "./attachments";
import { identityOf, } from "./auth";
import { langOfRequest } from "./auth-instance";
import { finishAbandonedEmails, receiveBookingEmail } from "./email";
import type { AppEnv, Env } from "./env";
import { purgeOldEvents } from "./events";
import { fxCron, } from "./fx";
import { allowSameOriginFrame, LOCKED_CSP, plainHttpAnswer, withHsts, withSecurityHeaders } from "./headers";
import { devPanelAllowed } from "./dev";
import { recordProposalOutcomes, } from "./proposals";
import { backfillFixedCopies } from "./plan/publish";
import { endRoutineWaits } from "./routine-waits";
import { isPreview, } from "./preview";
import { purgeRateLimits } from "./ratelimit";
import { runNotifyCron } from "./notify-triggers";
import { bufferRollup, cronStep, emit, flushRollup, log, newScope, newTrace, persistScope, purgeOldLogs, requestIdFor, runScope, trackingContext } from "./log";
import { d1Usage, markTickData, metered } from "./d1-budget";
import { sweepJournalUploads } from "./journal";
import { retryJournalTranslations } from "./journal-social";
import { fireRoutine, tripTriageState, type TripTriageState } from "./triage";
import { timerTick } from "./timer";
import { weatherCron } from "./weather";
import { fillOptionCoordinates, placeEventAddresses } from "./geo-fill";
import { currentTrip, gaveWaitingWork, runWithTrip, tripData } from "./trip-context";
import { wakeSoon } from "./routine-waker";
import { serveStatic } from "./theme-delivery";
import { helpUrlFor, isDevModulePath, isPortalAsset, isPortalPage, PORTAL_PUBLIC_PAGES, portalIconSvg, portalShell } from "./portal";
import { portalNotFoundPage, signInPage } from "./sign-in-pages";
import { turnstileSiteKey } from "./turnstile";
import { retryIssues } from "./github-issues";
import { invitePage } from "./invite-page";
import { allTrips, tripByHostname } from "./trips";
import { archiveDueTrips, deletionTick } from "./trip-life";
import { countRequest, flushRequestCounts } from "./request-count";
import { countStorageTick } from "./usage";
import { isReadOnlyTrip, tripWriteRefusal } from "./trip-life-guard";
import { tripForEmail } from "./booking-address";
import { normalHostname } from "../src/shared/trip-record";

// The default export is the only export on purpose: workerd treats every other entrypoint export as a handler
// and refuses to start on a plain value. Tests and scripts import helpers from the module that owns them.

import { app, portalApp } from "./api-apps";


// Vite dev serves a shell with inline scripts of its own, so the page CSP is for built apps only. Vitest sets DEV too, but
// its worker tests exercise the built-app behaviour (the nonce policy), so the test mode counts as not dev.
const DEV = (import.meta as ImportMeta & { env?: { DEV?: boolean; MODE?: string } }).env?.DEV === true && (import.meta as ImportMeta & { env?: { MODE?: string } }).env?.MODE !== "test";
const outcomeOf = (status: number) => (status >= 500 ? "failed" : status >= 400 ? "rejected" : "ok");

/** The request id on every API answer, and in the JSON body of a 5xx so a person can quote it ("Ref: …"). */
async function withRequestId(res: Response, id: string | undefined): Promise<Response> {
  if (!id) return res;
  let out = res;
  if (res.status >= 500 && (res.headers.get("content-type") ?? "").includes("json")) {
    try {
      const body = (await res.clone().json()) as unknown;
      if (body && typeof body === "object" && !Array.isArray(body)) out = new Response(JSON.stringify({ ...body, request_id: id }), res);
    } catch {
      // not JSON after all: the header still carries it
    }
  }
  out = new Response(out.body, out);
  out.headers.set("x-request-id", id);
  return out;
}

/** /api: one scope per request, exactly one `api.request` line at completion, the durable copy after its tasks. */
async function api(req: Request, env: Env, ctx: ExecutionContext, which: Hono<AppEnv, BlankSchema, "/api"> = app): Promise<Response> {
  const scope = newScope("api", { request_id: requestIdFor(req), method: req.method, level: env.LOG_LEVEL });
  return runScope(scope, async () => {
    const t0 = Date.now();
    const tracked = trackingContext(ctx);
    let res: Response;
    try {
      res = await which.fetch(req, env, tracked.ctx);
    } catch (e) {
      log.error("api.error", e);
      res = Response.json({ error: "Internal error" }, { status: 500 });
    }
    const status = res.status;
    // A server error is an error line and a refusal with a reason a warning, so both are kept in D1; the rest is info.
    const level = status >= 500 ? "error" : scope.request.reason ? "warn" : "info";
    emit(level, "api.request", scope.request, { status, duration_ms: Date.now() - t0, outcome: outcomeOf(status) });
    // A photo or another cheap route: its counts wait in this isolate and go to D1 with others (log.ts BUFFERED_ROUTES).
    ctx.waitUntil(
      tracked.settled().then(async () => {
        if (!bufferRollup(scope)) await persistScope(env.DB, scope);
        await flushRollup(env.DB);
      }),
    );
    return withRequestId(res, scope.request_id);
  });
}

/** A gate refusal's reason code, from the answer it gave (worker/assets.ts). */
const GATE: Record<number, "not_found" | "unauthorized" | "not_on_list" | "unavailable"> = { 404: "not_found", 401: "unauthorized", 403: "not_on_list", 503: "unavailable" };
/** `/content/es-MX/content.json` → `/content/*`: the first segment only, never a concrete file or id. */
const assetRoute = (path: string) => {
  const segs = path.split("/").filter(Boolean);
  return segs.length ? `/${segs[0]}${segs.length > 1 ? "/*" : ""}` : "/";
};

async function respond(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (new URL(req.url).pathname.startsWith("/api/")) return api(req, env, ctx);
  const url = new URL(req.url);
  // An invitation link: the page that signs the person in and accepts it. Open to anyone with the link; the token is only used by the accept route.
  const invite = req.method === "GET" ? /^\/invite\/([A-Za-z0-9_-]{20,100})\/?$/.exec(url.pathname)?.[1] : undefined;
  if (invite) {
    try {
      return await invitePage(req, env, langOfRequest(req), invite);
    } catch (e) {
      log.error("api.error", e);
      return bare(503);
    }
  }
  const scope = newScope("api", { request_id: requestIdFor(req), method: req.method, route: assetRoute(url.pathname), level: env.LOG_LEVEL });
  const blocked = await runScope(scope, async () => {
    const t0 = Date.now();
    const r = await assetGate(req, env);
    // Successful static reads are not logged (docs/logging.md → What not to log); a refusal is, once.
    if (r && r.status >= 400) log.info("asset.request", { gate: GATE[r.status] ?? "unavailable" }, { status: r.status, duration_ms: Date.now() - t0, outcome: outcomeOf(r.status) });
    return r;
  });
  if (scope.lines.length || scope.rollup.size) ctx.waitUntil(persistScope(env.DB, scope));
  if (blocked) return blocked;
  // After the gate: the trip's manifest and icons, the page filled in with the trip's theme and a fresh nonce (a
  // malformed percent-escape gets the shell too, so the router shows its normal not-found page), or any other built file.
  return serveStatic(req, env, currentTrip()!, DEV);
}

/**
 * One trip's part of the 5-minute tick, run inside that trip's context (its settings and its database): every step at
 * once (notifications after the rest), each logged start and finish under one trace, then one summary line.
 * cronStep catches each step's error (logged `failed`), so one throwing step never stops the others.
 */
async function tripTick(env: Env, triage: TripTriageState[]) {
  const t0 = Date.now();
  await ensureRoster(env); // who is on the trip: parseUsers() and friends read it (worker/accounts.ts)
  // First, the routine's fixed-rule jobs (worker/timer.ts), so the step below asks for the routine only about what is left.
  const timer = await cronStep("timer", () => timerTick(env));
  const steps = await Promise.all([
    // Whether this trip has work for the routine; the tick fires it once for all trips afterwards (roadmap 5.0).
    cronStep("triage", async () => {
      const state = await tripTriageState(env);
      triage.push(state);
      return state;
    }),
    // The sweep queues deletions, so the drain goes after it.
    cronStep("journal_uploads", async () => (await sweepJournalUploads(env)) + (await drainPendingDeletes(env))),
    cronStep("abandoned_emails", () => finishAbandonedEmails(env)),
    cronStep("fx", () => fxCron(env)),
    cronStep("weather", () => weatherCron(env)),
    cronStep("purge", () => purgeOldEvents(env)),
    cronStep("journal_translations", () => retryJournalTranslations(env, { backfill: true, budgetMs: TRANSLATION_BUDGET_MS })),
    cronStep("proposals", () => recordProposalOutcomes(env)),
    // A fixed-key copy a publish could not make (worker/plan/publish.ts), so a Worker rolled back to before H.8 still serves the plan.
    cronStep("plan_fixed_copies", () => backfillFixedCopies(env)),
    // With no routine run for a week, a photo request closes as kept and "details coming" goes (worker/routine-waits.ts, roadmap O.10g).
    cronStep("routine_waits", () => endRoutineWaits()),
  ]);
  steps.push(timer);
  // The map search, one step after the other: they share its one-request-a-second gap (worker/geocoder.ts) and the tick's shared-database budget.
  steps.push(await cronStep("geo_options", () => fillOptionCoordinates(env)));
  steps.push(await cronStep("geo_places", () => placeEventAddresses(env)));
  // Last, once the others have spent what they need: a notification that doesn't fit waits for the next tick.
  steps.push(await cronStep("notify", () => runNotifyCron(env)));
  const failed = steps.filter((s) => s.outcome === "failed").length;
  const worked = steps.filter((s) => s.n > 0).length;
  log.info("cron.tick", { steps: steps.length, worked, failed }, { duration_ms: Date.now() - t0, outcome: failed ? "failed" : worked ? "ok" : "skipped" });
}

/**
 * The 5-minute tick: each trip in the index in turn (one at a time, a failure in one never stops the next), then the
 * steps that belong to the platform and run once: the shared logs' retention and the log roll-up flush. Every query
 * the tick makes on the shared D1 is counted against the plan's per-invocation limit (worker/d1-budget.ts); a trip's
 * own database is not part of that limit.
 */
async function tick(raw: Env) {
  const env = metered(raw);
  const trace = newTrace(); // one per invocation: every trip's lines and the platform's are one tick
  const triage: TripTriageState[] = [];
  const trips = await allTrips(env);
  // First, the trips whose time has come become archived (roadmap U.5c), so this very tick already leaves them alone.
  const archived = new Set(await runScope(newScope("cron", { trace, level: env.LOG_LEVEL }), () => archiveDueTrips(env, trips).catch((e) => (log.error("db.write_failed", e, { part: "trip_life" }), [] as string[]))));
  for (const trip of trips) {
    // An archived trip is read-only: no step runs for it (no routine, no reminders, no translations, no fetches).
    if (isReadOnlyTrip(trip) || archived.has(trip.id)) continue;
    const scope = newScope("cron", { trace, level: env.LOG_LEVEL });
    try {
      // The list was loaded at the start, and the trips before this one may have taken minutes: asked again, fresh, just before (Q.17
      // R-b). A trip archived since is left alone as above; one whose delete has begun, or is done, too, so no step writes after its
      // export or opens its destroyed database again (which would re-create it, and nothing would ever remove it).
      if (await tripWriteRefusal(env, trip.id)) continue;
      await runWithTrip(env, trip, () => {
        markTickData(tripData());
        return runScope(scope, () => tripTick(env, triage).finally(() => persistScope(env.DB, scope)));
      });
    } catch (e) {
      // A trip that cannot be ticked is logged and skipped: the others still run.
      await runScope(newScope("cron", { trace, level: env.LOG_LEVEL }), async () => log.error("cron.trip_failed", e, {}, { trip_id: trip.id }));
    }
  }
  const scope = newScope("cron", { trace, level: env.LOG_LEVEL });
  await runScope(scope, async () => {
    // One fire for every trip with waiting work: the routine asks the work queue which ones (worker/agent.ts).
    await fireRoutine(env, triage).catch((e) => log.error("triage.fire", e, { result: "fire_failed", stuck: false }));
    // Feedback and routine reports with no GitHub issue yet (none set up, or GitHub was down): a few each tick (worker/github-issues.ts).
    await cronStep("feedback", () => retryIssues(env));
    await backupTick(env).catch((e) => log.error("backup.failed", e, {})); // once a day per trip, one trip per tick (worker/backup.ts); logs its own lines, nothing when no trip is due
    await fileCopyTick(env).catch((e) => log.error("backup.files_failed", e, {})); // once a day per trip: new files to the second bucket (worker/file-copies.ts)
    // A delete that stopped midway carries on, and exports kept their 30 days are removed (worker/trip-life.ts).
    await deletionTick(env).catch((e) => log.error("trip.delete_failed", e, {}));
    // The usage dashboard (roadmap U.5d): one trip's storage a tick, once a day each, and this isolate's waiting request counts.
    await countStorageTick(env, trips).catch((e) => log.error("usage.storage_failed", e, {}));
    await flushRequestCounts(env, true);
    await purgeOldLogs(env.DB).catch((e) => log.error("db.write_failed", e, { part: "log_retention" }));
    await purgeRateLimits(env.DB).catch((e) => log.error("db.write_failed", e, { part: "log_retention" }));
    // Photo and health-check counts this isolate kept back (log.ts BUFFERED_ROUTES).
    await flushRollup(env.DB, true);
    // One line for the whole tick when it put anything off for lack of D1 queries (each trip's notify.deferred and the backup's own line say where); after the cleanup above, so the count is the tick's full use.
    const use = d1Usage(env);
    if (use?.deferred) log.warn("cron.deferred", { n: use.deferred, queries: use.used, limit: use.limit });
  }).finally(() => persistScope(env.DB, scope));
}
/** Translation backfill gets this long per tick; what's left waits for the next one. */
const TRANSLATION_BUDGET_MS = 10_000;

/** A bare answer that names no trip: for a hostname that is not a trip, and for one that is but can't be served right now. */
const bare = (status: 404 | 503) =>
  new Response(status === 404 ? "Not found" : "Temporarily unavailable. Try again in a moment.", {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...(status === 503 ? { "retry-after": "30" } : {}) },
  });

/**
 * The portal host: /api/* by the portal's own routes; its pages are the portal app (worker/portal.ts), or the sign-in page when
 * nobody is signed in; its built files are the app's script, style and fonts. Nothing else answers here.
 */
async function portalRespond(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  if (url.pathname.startsWith("/api/")) return api(req, env, ctx, portalApp);
  if (req.method !== "GET" && req.method !== "HEAD") return bare(404);
  if (isPortalAsset(url.pathname)) return env.ASSETS.fetch(req);
  if (url.pathname === "/icons/icon.svg") return new Response(portalIconSvg(), { headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400", "content-security-policy": LOCKED_CSP } });
  const page = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
  // Vite's dev server serves the page's modules (/src/…, /@vite/client, /node_modules/…) through the same binding; a built app never reaches this.
  if (DEV && !isPortalPage(page) && isDevModulePath(url.pathname)) return env.ASSETS.fetch(req);
  // A file that is not here is a plain 404; an address that looks like a page gets Travelisto's own "no page here" (below).
  if (!isPortalPage(page) && /\.[a-z0-9]+$/i.test(page)) return bare(404);
  const scope = newScope("api", { request_id: requestIdFor(req), method: req.method, route: page, level: env.LOG_LEVEL });
  try {
    return await runScope(scope, async () => {
      const id = await identityOf(env, req);
      // `?lang=` first, then the language chosen on the account, then the browser's.
      const lang = url.searchParams.has("lang") || !id ? langOfRequest(req) : ((await accountLang(env, id.user.id).catch(() => null)) ?? langOfRequest(req));
      // An old or mistyped link: Travelisto's page that says there is no page here, with the way home (not the trip app's crash screen).
      if (!isPortalPage(page)) return portalNotFoundPage(req, lang, { signedIn: Boolean(id), helpHref: helpUrlFor(req, env) });
      if (!id && PORTAL_PUBLIC_PAGES.has(page)) return (await portalShell(req, env, lang, DEV)) ?? bare(503);
      if (!id) {
        // Signed out at an inner page: sign in, then come back to it.
        if (page !== "/") return new Response(null, { status: 302, headers: { location: `/?next=${encodeURIComponent(page)}`, "cache-control": "no-store" } });
        return signInPage(req, lang, { helpHref: helpUrlFor(req, env), siteKey: turnstileSiteKey(env) });
      }
      return (await portalShell(req, env, lang, DEV)) ?? bare(503);
    });
  } catch (e) {
    log.error("api.error", e);
    return bare(503);
  } finally {
    if (scope.lines.length) ctx.waitUntil(persistScope(env.DB, scope));
  }
}

/**
 * First of all, before any route, the asset gate or a log line: the request's hostname picks the trip, and the
 * whole request (API and static files alike) runs with that trip's settings (worker/trip-context.ts). One
 * isolate serves many trips at once, so the trip travels with the request, never in a module variable.
 */
async function serve(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  const portalHost = env.PORTAL_HOST?.trim().toLowerCase();
  if (portalHost && normalHostname(url.hostname) === portalHost) return withSecurityHeaders(await portalRespond(req, env, ctx), url.pathname, DEV);
  let trip: Awaited<ReturnType<typeof tripByHostname>>;
  try {
    trip = await tripByHostname(env, url.hostname, url.origin);
  } catch {
    return withSecurityHeaders(bare(503), url.pathname, DEV);
  }
  if (trip === null) return withSecurityHeaders(bare(404), url.pathname, DEV);
  if (trip === "invalid") return withSecurityHeaders(bare(503), url.pathname, DEV);
  // One more request to this trip, counted in memory and written with others (worker/request-count.ts, roadmap U.5d).
  countRequest(trip.id);
  ctx.waitUntil(flushRequestCounts(env));
  return runWithTrip(env, trip, async () => {
    const secured = withSecurityHeaders(await respond(req, env, ctx), url.pathname, DEV);
    const res = devPanelAllowed(env, url) ? allowSameOriginFrame(secured) : secured; // the preview's device frame (headers.ts)
    // A write that gave the trip waiting work wakes the routine once the quiet period ends (roadmap 5.15).
    if (gaveWaitingWork()) ctx.waitUntil(wakeSoon(env));
    return res;
  });
}

export { TripDatabase } from "./trip-db/trip-database"; // the per-trip Durable Object class that wrangler.jsonc binds as TRIP_DB
export { RoutineWaker } from "./routine-waker"; // the one object that wakes the routine after a write (ROUTINE_WAKER, roadmap 5.15)

export default {
  /** Plain http is answered before anything else, the trip lookup included (worker/headers.ts). */
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return plainHttpAnswer(req) ?? withHsts(req, await serve(req, env, ctx));
  },

  // Awaited, not handed to waitUntil: a scheduled handler may run as long as its plan's wall-clock limit allows
  // (docs/hosting/configuration.md: D1_QUERY_LIMIT), while waitUntil is cut off 30 seconds after the handler returns.
  async scheduled(_event: ScheduledController, env: Env, _ctx: ExecutionContext) {
    if (isPreview(env)) return; // crons only fire on the live version; a preview never runs their side effects
    await tick(env);
  },

  async email(message: ForwardableEmailMessage, env: Env, ctx?: ExecutionContext) {
    const route = await tripForEmail(env, message);
    if ("refused" in route) {
      // Refused while the sender is still connected (no bounce is made here, so a forged sender gets nothing). One text for every
      // reason: it never says whether a token exists. The line logged has the reason only, never the address.
      message.setReject("This address does not accept mail.");
      const refusedScope = newScope("email", { trace: newTrace(), level: env.LOG_LEVEL });
      await runScope(refusedScope, async () => {
        log.info("email.received", { decision: route.refused }, { outcome: "rejected" });
        const write = persistScope(env.DB, refusedScope);
        if (ctx) ctx.waitUntil(write);
        else await write;
      });
      return;
    }
    const trip = route.trip;
    if (isReadOnlyTrip(trip)) {
      // An archived trip takes no booking (roadmap U.5c): the same rule as the archive guard on its /api.
      message.setReject("This trip is archived and does not accept mail.");
      const archivedScope = newScope("email", { trace: newTrace(), level: env.LOG_LEVEL });
      await runScope(archivedScope, async () => {
        log.info("email.received", { decision: "trip_archived" }, { outcome: "rejected" });
        const write = persistScope(env.DB, archivedScope);
        if (ctx) ctx.waitUntil(write);
        else await write;
      });
      return;
    }
    const scope = newScope("email", { trace: newTrace(), level: env.LOG_LEVEL });
    await runWithTrip(env, trip, () => runScope(scope, async () => {
      const t0 = Date.now();
      try {
        await ensureRoster(env); // the sender is matched against the trip's travelers
        if (isPreview(env)) {
          message.setReject("This is a read-only preview; it doesn't accept booking emails.");
          log.info("email.received", { decision: "preview" }, { outcome: "rejected", duration_ms: Date.now() - t0 });
          return;
        }
        const d = await receiveBookingEmail(message, env);
        log.info("email.received", d.fields, { outcome: d.outcome, duration_ms: Date.now() - t0 });
        if (gaveWaitingWork()) await wakeSoon(env);
      } catch (e) {
        log.error("email.failed", e, undefined, { duration_ms: Date.now() - t0 });
        throw e;
      } finally {
        const write = persistScope(env.DB, scope);
        if (ctx) ctx.waitUntil(write);
        else await write;
      }
    }));
  },
} satisfies ExportedHandler<Env>;
