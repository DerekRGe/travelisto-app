/**
 * The two `/api` Hono apps: a trip's (every trip hostname) and the portal's. Built here, served by worker/index.ts. Kept apart from the
 * entry so a test can list their routes (`app.routes`): worker/index.ts may export nothing but its handlers.
 *
 * Middleware order is part of the security model, and this is the one place it is written (worker/index.ts points here).
 * See "Middleware order" below `export const app`.
 */
import { Hono, type Handler } from "hono";
import { registerLookImageRoutes } from "./look-images";
import { matchedRoutes } from "hono/route";
import { registerAdminAccountRoutes, registerMembershipRoutes, registerPortalGate, registerSignInRoutes } from "./account-routes";
import { registerAdminFilesRoutes } from "./admin-files";
import { registerAdminPeopleRoutes } from "./admin-people";
import { registerAdminTripRoutes } from "./admin-trips";
import { registerAddressProofRoute } from "./address-proof";
import { registerAdminTripDbRoutes, requirePlatformAdmin } from "./admin-trip-db";
import { registerAttachmentRoutes, } from "./attachments";
import { registerPlacePhotoRoutes } from "./place-photos";
import { triageAuth, userAuth } from "./auth";
import { registerBacklogRoutes } from "./backlog";
import { devClock, registerDevAdoptRoute, registerDevRoutes } from "./dev-routes";
import { registerBookingRoutes } from "./bookings";
import { registerCatalogueRoutes } from "./catalogue";
import { registerChecklistRoutes } from "./checklist";
import type { App, AppEnv, } from "./env";
import { registerEventRoutes, } from "./events";
import { registerExpenseRoutes } from "./expenses";
import { registerSpendPromptRoutes } from "./spend-prompts";
import { registerStopRoutes } from "./stops";
import { registerStopEditRoutes } from "./stop-edits";
import { registerFamilyRoutes } from "./family";
import { registerGroupRuleRoutes } from "./group-rules";
import { registerPresenceRoutes } from "./presence";
import { registerAvailabilityRoutes } from "./availability";
import { registerPhotoRequestRoutes } from "./photo-requests";
import { registerFxRoutes } from "./fx";
import { writeIdempotency } from "./idempotency";
import { registerPrepRoutes } from "./prep";
import { registerHistoryRoutes } from "./plan/history";
import { registerPlanRoutes } from "./plan/routes";
import { registerTranslatedRoutes } from "./plan/translated";
import { registerProposalRoutes } from "./proposals";
import { previewGuard } from "./preview";
import { sameOriginWrites } from "./same-origin";
import { archiveGuard } from "./trip-life-guard";
import { registerQuoteRoutes } from "./quotes";
import { mutationLimit, } from "./ratelimit";
import { registerNotifyRoutes } from "./notify-routes";
import { registerStateRoutes } from "./state";
import { registerLinkPreviewRoutes } from "./link-preview";
import { registerMapLinkRoutes } from "./map-link";
import { log, setRoute, VERSION } from "./log";
import { registerLogRoutes } from "./log-routes";
import { registerJournalRoutes, } from "./journal";
import { registerTranslateRoutes } from "./translate";
import { registerTriageRoutes } from "./triage";
import { registerWeatherRoutes, } from "./weather";
import { registerTripRoutes } from "./trip-routes";
import { registerIconRoutes } from "./trip-icon";
import { registerPortalRoutes } from "./portal";
import { registerFeedbackRoutes } from "./feedback";
import { registerBookingAddressRoutes, } from "./booking-address";

import { registerAgentRoutes, registerAgentTripRoutes } from "./agent";
import { registerProfileRoutes } from "./trip-profile";
import { registerResourceRoutes } from "./resources";
import { registerDocumentRoutes } from "./documents";
import { registerExploreNewRoutes } from "./explore-new";

/**
 * The health route, on both apps, open to anyone: one cheap read of the shared database, so a deploy check (and a person) sees an
 * outage that "the Worker answers" would hide (roadmap A.3). It answers 503 with `{ ok: false }` and no detail on a failed read;
 * the error goes to the log module only. A 200 carries the build id (`VERSION`, the commit the build is from) so the deploy check can tell the new Worker from the old one. Nothing else is read.
 */
const health: Handler<AppEnv> = async (c) => {
  try {
    await c.env.DB.prepare("SELECT 1").first();
    return c.json({ ok: true, version: VERSION });
  } catch (e) {
    log.error("health.db_failed", e);
    return c.json({ ok: false }, 503);
  }
};


// ---------- app ----------
export const app = new Hono<AppEnv>().basePath("/api");

app.onError((e, c) => {
  log.error("api.error", e);
  return c.json({ error: "Internal error" }, 500);
});

// Middleware order (it is the security model; each `app.use` below must stay in this order, and a route registered between
// two of them is open to the ones above it only):
//   1. route matcher: names the matched route for the log line, before anything can refuse the request.
//   2. dev clock: the local preview's chosen day, so everything after it sees the same "today".
//   3. same-origin writes: a change sent by a page on another address, a sibling under the cookie's domain included, goes no further.
//   4. preview guard: ahead of every token and sign-in check: nothing, not even triage, changes data from a preview.
//   5. archive guard: an archived trip takes no ordinary write, from anyone, triage included; the few routes it leaves open
//      (sign-in, the account's language, `/api/me/prefs`, logs, feedback, `/api/admin/`) are listed in worker/trip-life-guard.ts.
//   6. open routes (health, sign-in, dev, feedback, look images, portal lists, address proof): answer on every hostname, before membership.
//   7. triage token on /triage/*: a bearer token (the operator's, or a run token for this trip), not a signed-in account.
//   8. platform-admin gate on /admin/*: its own gate; membership skips /api/admin/.
//   9. membership (`userAuth`): the signed-in account must belong to THIS trip. Cloudflare Access is no longer in front of the API.
//      It lets /triage/*, /admin/* and the open sign-in paths through without a member (its OPEN_API list, worker/auth.ts).
//   10. change rate limit (`mutationLimit`): counts each POST, PATCH, PUT and DELETE against the member's email, or against ONE shared
//      "triage" bucket for every /triage/* request, which has no member; only /api/events and /api/logs have limits of their own.
//   11. write idempotency (`writeIdempotency`): reads no member. It refuses an x-idempotency-key on a route that is not an
//      `operation()`; it skips /triage/*. The replay of a first answer is not here: it is done by each route's own `operation()`
//      middleware (worker/idempotency.ts), which also skips /triage/*, so a triage write is never replayed.
//   Then the trip's routes.
// First: the matched route's PATTERN for this request's log line (docs/logging.md). Matching happens before
// any middleware runs, so even a request refused by auth is logged under the route it asked for.
app.use("*", async (c, next) => {
  const handler = matchedRoutes(c).findLast((r) => r.method !== "ALL");
  setRoute(handler?.path ?? "/api/*");
  await next();
});

// The local preview's chosen day (worker/dev-routes.ts): read from a cookie only where worker/dev.ts allows, cleared on every other request.
app.use("*", devClock);
// A write a browser sent from another origin is refused before anything else looks at it (worker/same-origin.ts).
app.use("*", sameOriginWrites);
// Ahead of both token and Access checks: nothing, not even triage, may change data from a preview.
app.use("*", previewGuard);
// Then: an archived trip takes no write at all, from anyone (roadmap U.5c). THE one place this is decided (worker/trip-life-guard.ts).
app.use("*", archiveGuard);

app.get("/health", health);
// Sign-in (Better Auth, the sign-in page at /api/sign-in), the portal's lists, invitation acceptance and the dev mail reader:
// open on every hostname, ahead of the membership gate (worker/account-routes.ts). The service worker answers every page
// navigation from its cache, so "Sign in again" is an /api/ address.
registerSignInRoutes(app);
registerDevRoutes(app); // /dev/state, /dev/today: the local preview's panel; 404 wherever worker/dev.ts says no
registerFeedbackRoutes(app); // /feedback: anyone signed in, on every hostname, ahead of the traveler gate (a follower may send it)
registerLookImageRoutes(app);
registerPortalRoutes(app); // /portal/trips, /portal/invitations: the signed-in account's own, on every hostname
registerAddressProofRoute(app); // /address-proof: the one route a trip's hostname answers before sign-in, even while pending (worker/address-proof.ts)

// Triage: bearer token (constant-time compare).
app.use("/triage/*", triageAuth);
// Operator routes (worker/admin-trip-db.ts): their own gate, ahead of the membership gate, which skips /api/admin/.
app.use("/admin/*", requirePlatformAdmin);
registerAdminAccountRoutes(app); // /admin/accounts and their grants (platform.admin)
registerAdminTripRoutes(app); // /admin/trips/:id: a trip's settings, look, people and life (roadmap U.5; worker/admin-trips.ts)
registerAdminPeopleRoutes(app); // /admin/people, a trip's members and invitations, accounts off and on (roadmap U.5b)
// Membership of THIS trip for everything else.
app.use("*", userAuth);
app.use("*", mutationLimit);
// A retried write with the same x-idempotency-key gets the first answer back (the app's write queue).
app.use("*", writeIdempotency);

// ---------- routes ----------
registerTripRoutes(app); // /trip/settings: the trip's settings, installed by the app at boot
registerIconRoutes(app); // /trip/icon (owners), /look/icons/:id/:size (members), /triage/icons (a run's candidate): roadmap 5.13
registerProfileRoutes(app); // /trip/profile: what the group wants from the trip (owners change it; roadmap 5.5)
registerResourceRoutes(app); // /trip/resources: links and files given to the trip for planning (roadmap 5.6; the routine's reads are in triage.ts)
registerExploreNewRoutes(app); // /trip/explore: the options planning help found, and when this person last looked at each list (decided 2026-12-10)
registerDocumentRoutes(app); // /trip/documents: PDFs prepared for the travelers to read, a title and a file per language (roadmap F.1)
registerMembershipRoutes(app); // /trip/members, /trip/invitations (owners and travelers)
registerAdminTripDbRoutes(app); // /admin/...: inspect, export, import, query, restore and back up a trip database (operator only)
registerAdminFilesRoutes(app); // /admin/trips/:id/files, /settings: store and list a trip's files under chosen keys, read its settings (operator only)
registerStateRoutes(app); // /me, /me/prefs, /state, /plan/private
registerPlanRoutes(app); // /plan/...: the plan's draft, its checks and publish (owners and travelers; /triage/plan/... with the triage token)
registerHistoryRoutes(app); // /plan/versions/:n, /plan/changes, restore and reset (owners roll back; travelers read)
registerTranslatedRoutes(app); // /plan/published, /plan/translations: the translator's way in (roadmap 3.8)
registerTranslateRoutes(app);
registerNotifyRoutes(app); // /notify: the person's own push subscriptions and switches (family too)
registerJournalRoutes(app); // the trip journal (family read)
registerFamilyRoutes(app);
registerPresenceRoutes(app); // check-ins (travelers) and GET /presence (family too)
registerAvailabilityRoutes(app); // a traveler's unavailable hours (travelers only; issue 73)
registerPhotoRequestRoutes(app); // /photo-requests: a traveler asks for another photo of a place; /triage/photo-requests/closed
registerFxRoutes(app);
registerWeatherRoutes(app); // /weather (family too)
registerBacklogRoutes(app); // backlog, votes, comments, approvals
registerLinkPreviewRoutes(app); // /link-preview: a pasted link's title, read server-side
registerMapLinkRoutes(app); // /map-link: a pasted map link as coordinates
registerBookingRoutes(app);
registerBookingAddressRoutes(app); // /booking-address/rotate: a trip owner replaces the trip's booking email address
registerQuoteRoutes(app);
registerChecklistRoutes(app);
registerPrepRoutes(app); // prep overrides and tasks added in the app, /triage/prep
registerExpenseRoutes(app);
registerEventRoutes(app); // usage events (family may post), totals for travelers
registerSpendPromptRoutes(app); // hidden "Did you pay for …?" prompts on Spend
registerStopRoutes(app); // optional stops marked Went or Skipped
registerGroupRuleRoutes(app); // /group-rules: how proposals pass, who changes stops at once (the trip owner sets them)
registerStopEditRoutes(app); // today's and tomorrow's stops changed at once (C1), /triage/stop-edits
registerAttachmentRoutes(app); // attachments, photos, /triage/images
registerPlacePhotoRoutes(app); // /place-photos: a place's photo a traveler uploads (its record goes through /plan/images)
registerCatalogueRoutes(app); // /catalogue, /triage/catalogue, /admin/catalogue: the shared place and photo catalogue
registerTriageRoutes(app);
registerAgentTripRoutes(app); // /triage/context: what a run starts from (worker/agent.ts)
registerProposalRoutes(app); // /triage/proposals: closed proposals for triage to apply or archive
registerLogRoutes(app); // POST /logs (client errors, family too); the operator-only reads /triage/logs, /admin/logs and their /rollup

app.notFound((c) => c.json({ error: "Not found" }, 404));

// ---------- the portal host: not a trip ----------
// PORTAL_HOST answers before any trip lookup. It has no trip database and no members' list: it serves the sign-in page, the
// signed-in account's own trips, and the platform admin's routes. Nothing else.
export const portalApp: App = new Hono<AppEnv>().basePath("/api");
portalApp.onError((e, c) => {
  log.error("api.error", e);
  return c.json({ error: "Internal error" }, 500);
});
portalApp.use("*", async (c, next) => {
  const handler = matchedRoutes(c).findLast((r) => r.method !== "ALL");
  setRoute(handler?.path ?? "/api/*");
  await next();
});
portalApp.use("*", sameOriginWrites);
portalApp.use("*", previewGuard);
portalApp.get("/health", health);
registerSignInRoutes(portalApp);
registerPortalRoutes(portalApp);
registerDevAdoptRoute(portalApp); // the trip page hands the chosen account to the portal (worker/dev-routes.ts); 404 wherever worker/dev.ts says no
registerLookImageRoutes(portalApp);
registerFeedbackRoutes(portalApp);
registerPortalGate(portalApp);
registerAdminAccountRoutes(portalApp);
registerAdminTripRoutes(portalApp);
registerAdminPeopleRoutes(portalApp);
registerAgentRoutes(portalApp); // /agent/queue, /agent/runs: the routine's way in, platform agent token (worker/agent.ts)
portalApp.notFound((c) => c.json({ error: "Not found" }, 404));
