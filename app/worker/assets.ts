/** Static assets: the worker's own reads of the deployment and the site gate in front of every file. */
import { safeDecode } from "../src/shared/safe-decode";
import { tripUrl } from "./account-routes";
import { helpUrlFor } from "./portal";
import { resolveCaller } from "./auth";
import { langOfRequest } from "./auth-instance";
import { DEV_INTERNAL } from "./deployed";
import { devAllowed, devPanelAllowed } from "./dev";
import type { Env } from "./env";
import { notOnTripPage, signInPage } from "./sign-in-pages";
import { turnstileSiteKey } from "./turnstile";
import { servedStopOrders, stopKeysByOutcome } from "./stops";
import { servedStopEdits } from "./stop-edits";
import { planFile, publishedVersion, revalidated, type PlanFileName } from "./plan/published";
import { withDoneDetours, withPeopleNames } from "../src/shared/family-plan";
import { ensureRoster } from "./accounts";
import { planLookup, UNKNOWN_PERSON } from "./people";
import { log } from "./log";
import { tripData } from "./trip-context";

// ---------- static site gate ----------
// The worker runs before every asset (wrangler.jsonc: run_worker_first = true), so the plan and content JSON are never
// served without a signed-in member of the trip the hostname names. No session: the sign-in page (a navigation) or 401.
// A signed-in account that is not a member: a neutral "you're not on this trip" page (403) that says nothing about the trip.
// The travelers' part of the plan (content/private.json) is never served as a file, to anyone:
// travelers get it from /api/plan/private.
// The manifest is not on this list: it names the trip, so it sits behind the gate like the page (the page links it with
// credentials). The icons are public: they carry only colours and the seal's letters, and an install may fetch them bare.
const PUBLIC_ASSETS = /^\/(icons\/|favicon)/;
/** Any spelling of a path to private.json (encoded, doubled slashes, any case). */
function neverServed(path: string): boolean {
  const p = safeDecode(path);
  if (p === null) return false; // malformed encoding names no file; fetch() answers it with the app shell (M8)
  return /private\.json\/*$/i.test(p.replace(/[\\/]+/g, "/"));
}

const isNavigation = (req: Request) => req.headers.get("sec-fetch-mode") === "navigate" || (req.headers.get("accept") ?? "").includes("text/html");

/**
 * null = let the asset through. No session: the sign-in page for a navigation, 401 for anything else. A signed-in account
 * that is not a member of this trip: the neutral "not on this trip" page, 403. Followers get their own plan file.
 * A database fault is a 503, never "not on the list".
 */
export async function assetGate(req: Request, env: Env): Promise<Response | null> {
  const url = new URL(req.url);
  if (neverServed(url.pathname) && !(devAllowed(env, url) && req.headers.get(DEV_INTERNAL))) return new Response("Not found", { status: 404 });
  if (PUBLIC_ASSETS.test(url.pathname)) return null;
  try {
    const caller = await resolveCaller(env, req);
    if (caller.kind === "anonymous") {
      if (!isNavigation(req)) return new Response("Unauthorized", { status: 401, headers: { "cache-control": "no-store" } });
      const page = signInPage(req, langOfRequest(req), { helpHref: helpUrlFor(req, env), siteKey: turnstileSiteKey(env) });
      return new Response(page.body, { status: 401, headers: page.headers });
    }
    if (caller.kind === "stranger") {
      if (!isNavigation(req)) return new Response("Forbidden", { status: 403, headers: { "cache-control": "no-store" } });
      return notOnTripPage(req, langOfRequest(req), env.PORTAL_HOST?.trim() ? portalLink(req, env, url) : null, devPanelAllowed(env, url));
    }
    // A trip with a published plan is served that plan: the deployment's own copy of the plan files is never reached (worker/plan/published.ts).
    const published = await publishedContent(req, env, caller.member.role === "follower");
    if (published) return published;
    return caller.member.role === "follower" ? await familyAsset(req, env) : null;
  } catch (e) {
    log.error("asset.account_lookup_failed", e);
    return new Response("Temporarily unavailable. Try again in a moment.", { status: 503, headers: { "cache-control": "no-store", "retry-after": "30" } });
  }
}

/**
 * The "not on this trip" page's way to the portal. Where the developer panel is on, it goes through the portal's own `/api/dev/adopt`, which
 * carries the account chosen in the bar (cookies are per host: worker/dev-routes.ts); everywhere else it is the plain address.
 */
function portalLink(req: Request, env: Env, url: URL): string {
  const host = env.PORTAL_HOST?.trim() ?? "";
  const chosen = devPanelAllowed(env, url) ? req.headers.get("cookie")?.match(/(?:^|;\s*)dev_user=([^;]+)/)?.[1] : undefined;
  let email = "";
  try {
    email = chosen ? decodeURIComponent(chosen) : "";
  } catch {
    // a cookie that does not decode: the plain address
  }
  return email ? tripUrl(req, host, `/api/dev/adopt?email=${encodeURIComponent(email)}&to=/`) : tripUrl(req, host);
}

/** `/content/<file>.json` and `/content/<lang>/<file>.json`, in any spelling a request may use (encoded, doubled slashes, any case). */
const CONTENT_JSON = /^\/content\/(?:[^/]+\/)*[^/]*\.json$/i;
const PLAN_JSON = /^\/content\/(?:([A-Za-z]{2}(?:-[A-Za-z0-9]+)?)\/)?(content|pages|family)\.json$/;

/** The local preview's extra trips (`<name>.localhost`, scripts/fixture-trips.ts): the developer panel is on and the host is neither `localhost` itself nor the portal. */
function previewOtherTrip(env: Env, url: URL): boolean {
  return devPanelAllowed(env, url) && url.hostname.endsWith(".localhost") && url.hostname !== env.PORTAL_HOST?.trim().split(":")[0];
}

/**
 * For a trip with a published plan: the published file answers `/content/(content|pages|family).json` (and the same under a language
 * folder: that version's translation when it has one, else its English file; never the deployment's translated copy), and every other spelling of a path into
 * /content/ is a 404, so the deployment's own copy cannot be reached around it. Followers get content.json as their family file and
 * no pages (`familyAsset`). null: this trip has no published plan, or the path is not one of the plan's files.
 */
async function publishedContent(req: Request, env: Env, follower: boolean): Promise<Response | null> {
  const url = new URL(req.url);
  const decoded = safeDecode(url.pathname)?.replace(/[\\/]+/g, "/");
  if (decoded === undefined || decoded === null || !CONTENT_JSON.test(decoded)) return null;
  if ((await publishedVersion()) === null) {
    // The deployment's own copy of the plan is the plan of a trip that has none published (it is what the first trip of a deployment starts from). In the local preview
    // only the trip at `localhost` is that trip: another trip (`<name>.localhost`) with no published plan has none, so it must not show the primary's.
    if (previewOtherTrip(env, url)) return new Response("This preview trip has no published plan yet", { status: 404, headers: { "cache-control": "no-store" } });
    return null;
  }
  const m = PLAN_JSON.exec(decoded);
  const file = m?.[2] as PlanFileName | undefined;
  if (!file) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  if (follower) return null; // familyAsset: the substituted family file, which is read through planFile too
  // A language folder asks for that version's translated file when one is stored, else its English file (never the deployment's translation).
  const res = await planFile(env, url.origin, file, { lang: m?.[1] });
  return res.ok ? revalidated(req, res) : res;
}

const isJson = (r: Response) => r.ok && (r.headers.get("content-type") ?? "").includes("json");

/**
 * The plan files family members never get: content.json becomes family.json (src/shared/family-plan.ts)
 * and pages.json becomes empty, under any spelling of the path. If the family file is missing they
 * get an error, never the full plan. `vary: Cookie` also tells the service worker this is a substituted
 * file: it never caches one, and old cached ones are moved by public/sw-content-migrate.js.
 * Optional stops are in the file with a key; only the ones the travelers marked Went are served (src/shared/stops.ts),
 * stops they marked Skipped are left out, and each day comes in the order the travelers saved for it (src/shared/stop-order.ts).
 */
async function familyAsset(req: Request, env: Env): Promise<Response | null> {
  const url = new URL(req.url);
  const p = safeDecode(url.pathname)?.replace(/[\\/]+/g, "/");
  const file = p?.match(/(content|pages|family)\.json\/*$/i)?.[1]?.toLowerCase();
  if (!file) return null;
  // content.json and pages.json are substituted (`vary: Cookie`, never cached under the traveler name). family.json is
  // the family file itself, so it may be kept offline in content-family (vite.config.ts), but filtered the same way.
  const headers: Record<string, string> = { "content-type": "application/json; charset=utf-8", "cache-control": "private, no-cache", ...(file === "family" ? {} : { vary: "Cookie" }) };
  if (file === "pages") return new Response("[]", { headers });
  const plan = await servedFamilyPlan(env, url.origin, { spanish: /\/es-mx\//i.test(p ?? "") });
  if (plan === null) return new Response("The plan isn't available", { status: 503, headers: { "cache-control": "no-store" } });
  return new Response(JSON.stringify(plan), { headers });
}

/**
 * The family plan as family are served it: the family file with Went detours kept, Skipped stops left out, saved
 * orders and today's edits applied. null when the family file is missing. `keepKeys`: for the worker's own use only
 * (worker/presence.ts), never sent to a phone.
 */
export async function servedFamilyPlan(env: Env, origin: string, { spanish = false, keepKeys = false } = {}): Promise<unknown | null> {
  const res = await planFile(env, origin, "family", { lang: spanish ? "es-MX" : undefined });
  if (!isJson(res)) return null;
  const [plan, marked, orders, edits, roster] = await Promise.all([res.json(), doneDetours(env), savedOrders(env), dayEdits(env), ensureRoster(env)]);
  // The plan holds account ids for who a leg or a stop is for; followers have no roster, so they are served the names, as of this request (src/shared/family-plan.ts withPeopleNames).
  return withPeopleNames(withDoneDetours(plan, marked.done, orders, marked.skipped, edits, { keepKeys }), planLookup(roster), UNKNOWN_PERSON[spanish ? "es-MX" : "en"]);
}

/** Days the travelers reordered. A database fault serves the plan's own order. */
async function savedOrders(env: Env) {
  try {
    return await servedStopOrders(tripData());
  } catch (e) {
    log.warn("db.read_degraded", { part: "stop_orders" }, { err: e });
    return [];
  }
}

/** Today's and tomorrow's stops the travelers changed (src/shared/stop-edits.ts). A database fault serves the plan as it is. */
async function dayEdits(env: Env) {
  try {
    return await servedStopEdits(tripData());
  } catch (e) {
    log.warn("db.read_degraded", { part: "stop_edits" }, { err: e });
    return [];
  }
}

/** Stops the travelers marked Went or Skipped. A database fault hides every detour and keeps every other stop. */
async function doneDetours(env: Env): Promise<{ done: Set<string>; skipped: Set<string> }> {
  try {
    return await stopKeysByOutcome(tripData());
  } catch (e) {
    log.warn("db.read_degraded", { part: "stop_outcomes" }, { err: e });
    return { done: new Set(), skipped: new Set() };
  }
}
