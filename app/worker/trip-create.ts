/**
 * Making a trip (roadmap 4.1, docs/development/architecture.md section 8): the setup form's answers in, a trip out that is owned, themed,
 * empty, and either reachable at its address or waiting for it ("pending_address").
 *
 * The order is the safety of it. A trip is never half-made and invisible:
 *
 *   1. checks, nothing written: the form (zod), the account's `trips.create` grant and its limit, the address (well formed, not
 *      reserved, not taken), the look (in the gallery);
 *   2. the trip's own database, under a new random id nobody can reach yet: the setup answers (for the first outline), the trip's
 *      profile (roadmap 5.5, src/shared/trip-profile.ts), the links it was given (5.6) and the people to invite;
 *   3. its first plan, published empty (version 1), so the trip is served its own empty plan and never the deployment's copy;
 *   4. the index row, the owner's membership and the look: ONE batch, and the limit and the address are checked again inside it;
 *   5. the address is attached (`HostnameAttacher`, worker/trip-address.ts): attached = live, otherwise the trip stays
 *      `pending_address` with a code saying why, owned and listed in the portal, and its owner retries from there;
 *   6. once live, the trip is marked as having work and the routine is woken for its first outline (roadmap 5.7), then the
 *      invitations go out, through the same function the People page uses. One that fails does not undo the trip.
 *
 * A failure in steps 2 to 4 removes what steps 2 and 3 wrote (best effort) and answers an error: nothing is visible.
 * A failure in 5 or 6 leaves the trip, and says what is left to do.
 *
 * A second request by the same account for an address that account already made is the same trip, not a second one: the address is
 * the idempotency key (the trip's own database cannot hold the key, and the portal host has none).
 */
import { setupFieldErrors, answersOf, profileFromSetup, settingsFromSetup, TripSetupSchema, type CreatedTrip, type NotInvited, type TripSetup } from "../src/shared/trip-setup";
import { checkTripRecord } from "../src/shared/trip-record";
import { PROFILE_KEY, storedProfile } from "../src/shared/trip-profile";
import { linkStmt } from "./resources";
import { offersAssistantChoice } from "./switches";
import { parseTheme, type Theme } from "../src/shared/theme";
import { NEUTRAL_THEME } from "../src/shared/theme-presets";
import type { Lang } from "../src/shared/api";
import { LANGS } from "../src/shared/api";
import { tripUrl, issueInvitationFor, type InviteScope } from "./account-routes";
import { grantsOf, type UserRow } from "./accounts";
import type { Env } from "./env";
import { hasFiles, tripFiles } from "./files";
import { log } from "./log";
import { publishPlan } from "./plan/publish";
import { withinRateLimit } from "./ratelimit";
import { wakeSoon } from "./routine-waker";
import { getTheme } from "./themes";
import { addressStatus, hostnameAttacher, hostnameFor, type HostnameAttacher } from "./trip-address";
import { runWithTrip, tripData, type TripContext } from "./trip-context";
import { tripAdmin, tripDb } from "./trip-db/remote-d1";
import { clearTripCache, tripByHostname } from "./trips";

const HOUR = 3_600_000;
/** An account may ask for this many trips an hour: the form is used a few times, never in a loop. */
export const CREATE_LIMIT_PER_HOUR = 10;
/** The meta keys of the trip's own database that this module writes. */
export const SETUP_KEY = "setup";
export const INVITEES_KEY = "setup_invitees";

export type CreateFailure = {
  ok: false;
  status: 400 | 403 | 409 | 429 | 500 | 503;
  /** A code, for the form to put in words. */
  code: "invalid" | "forbidden" | "address_taken" | "address_reserved" | "address_invalid" | "limit_reached" | "no_domain" | "unknown_theme" | "rate_limited" | "failed";
  /** Field errors as `{ "people.0.email": "email" }`, for `invalid`, `address_*` and `unknown_theme`. */
  fields?: Record<string, string>;
  /** The step that failed, for `failed`. */
  step?: "database" | "plan" | "index";
};
export type CreateResult = { ok: true; trip: CreatedTrip } | CreateFailure;

export interface CreateOptions {
  /** The portal request: its scheme and port make the trip's link, its URL decides whether mail is captured (local) or sent. */
  req: Request;
  attacher?: HostnameAttacher;
  now?: Date;
}

type Refusal = "invalid" | "address_taken" | "address_reserved" | "address_invalid" | "limit_reached" | "no_domain" | "unknown_theme" | "rate_limited";
const refuse = (reason: Refusal, f: Omit<CreateFailure, "ok">): CreateFailure => {
  log.info("trip.create_refused", { reason }, { outcome: "rejected" });
  return { ok: false, ...f };
};

/** The creator's name on the new trip: the account's name, else the start of its address; no control characters or angle brackets, 60 characters at most. */
export function ownerNameOf(user: Pick<UserRow, "name" | "email">): string {
  const clean = (s: string) => s.replace(/[\p{Cc}<>@]/gu, "").trim().slice(0, 60);
  return clean(user.name) || clean(user.email.split("@")[0]) || "Owner";
}

/** A trip's name from its stored settings, without trusting the row to parse. */
const nameOf = (settingsJson: string): string => {
  try {
    const n = (JSON.parse(settingsJson) as { name?: unknown }).name;
    return typeof n === "string" ? n : "";
  } catch {
    return "";
  }
};

const idOf = () => `trip-${[...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;

interface TripRow {
  id: string;
  hostname: string;
  settings: string;
  status: "live" | "pending_address";
  created_by: string | null;
}

/** Remove what steps 2 and 3 wrote under an id no row names. Best effort: an orphan is empty and unreachable, never a trip. */
async function discard(env: Env, trip: TripContext): Promise<void> {
  try {
    await runWithTrip(env, trip, async () => {
      if (!hasFiles(env)) return;
      const files = tripFiles(env);
      for (let page = await files.list({ prefix: "plan/" }); ; page = await files.list({ prefix: "plan/", cursor: page.cursor })) {
        for (const o of page.objects) await files.delete(o.key);
        if (!page.truncated) break;
      }
    });
  } catch {
    // the files of an id nobody uses; nothing reads them
  }
  try {
    await tripAdmin(env, trip.id).destroy(trip.id);
  } catch {
    // the same
  }
}

/**
 * Make a trip from the form. `input` is the parsed JSON of the request, unchecked. Never throws for a refusal; a database fault in
 * step 1 or 4 propagates as the route's 500.
 */
export async function createTrip(env: Env, by: UserRow, input: unknown, opts: CreateOptions): Promise<CreateResult> {
  const now = opts.now ?? new Date();
  const attacher = opts.attacher ?? hostnameAttacher(env);

  // 1. checks
  const parsed = TripSetupSchema.safeParse(input);
  if (!parsed.success) return refuse("invalid", { status: 400, code: "invalid", fields: setupFieldErrors(parsed.error) });
  const setup = parsed.data;
  const grant = (await grantsOf(env, by.id)).find((g) => g.grant === "trips.create");
  if (!grant) return { ok: false, status: 403, code: "forbidden" };
  // The form asks only where the choice is offered; anything else that sends it is refused rather than quietly dropped.
  if (setup.assistantOff && !(await offersAssistantChoice(env, new URL(opts.req.url)))) return refuse("invalid", { status: 400, code: "invalid", fields: { assistantOff: "invalid" } });
  if (!(await withinRateLimit(env.DB, `trip-create:${by.id}`, CREATE_LIMIT_PER_HOUR, now.getTime(), HOUR))) return refuse("rate_limited", { status: 429, code: "rate_limited" });
  const hostname = hostnameFor(env, setup.address);
  if (!hostname) return refuse("no_domain", { status: 503, code: "no_domain" });

  const address = await addressStatus(env, setup.address);
  if (address.status === "invalid") return refuse("address_invalid", { status: 400, code: "address_invalid", fields: { address: address.problem ?? "characters" } });
  if (address.status === "reserved") return refuse("address_reserved", { status: 409, code: "address_reserved", fields: { address: "reserved" } });
  if (address.status === "taken") {
    // The same account asking again for the address it already made: that trip, finished if it was left half way.
    const mine = await env.DB.prepare("SELECT id, hostname, settings, status, created_by FROM trips WHERE hostname=?").bind(hostname).first<TripRow>();
    if (mine && mine.created_by === by.id) return resume(env, by, mine, opts, attacher);
    return refuse("address_taken", { status: 409, code: "address_taken", fields: { address: "taken" } });
  }

  let theme: { id: string | null; theme: Theme } | null = null;
  if (typeof setup.theme === "string") {
    const entry = await getTheme(env, setup.theme).catch(() => null);
    if (!entry) return refuse("unknown_theme", { status: 400, code: "unknown_theme", fields: { theme: "theme" } });
    theme = { id: entry.id, theme: parseTheme(entry.theme) };
  } else if (setup.theme) {
    // A theme made in the picker (checked field by field with the form above); saved as the trip's own snapshot, from no gallery entry.
    theme = { id: null, theme: parseTheme(setup.theme) };
  }
  if (grant.max_trips !== null && (await ownedCount(env, by.id)) >= grant.max_trips) return refuse("limit_reached", { status: 403, code: "limit_reached" });

  const settings = settingsFromSetup(setup, now);
  const id = idOf();
  const record = checkTripRecord({ id, hostname, settings });
  const ctx: TripContext = { id, hostname: record.hostname, origin: `https://${record.hostname}`, settings: record.settings, theme: theme?.theme ?? NEUTRAL_THEME };

  // 2. the trip's own database: the answers for the first outline, and who to invite once the address works
  const lang = pickLang(opts.req, setup);
  try {
    const db = tripDb(env, id);
    const at = now.toISOString();
    const put = (key: string, value: unknown) => db.prepare("INSERT INTO meta (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at").bind(key, JSON.stringify(value), at);
    await db.batch([
      put(SETUP_KEY, answersOf(setup, now)),
      put(PROFILE_KEY, JSON.parse(storedProfile(profileFromSetup(setup, by.id, now)))), // stored as every profile is: no empty `sources` key
      ...setup.resources.map((link) => linkStmt(db, link, by.id, at).stmt),
      ...(setup.people.length ? [put(INVITEES_KEY, { lang, people: setup.people })] : []),
    ]);
    if (setup.resources.length) log.info("trip.resource_added", { kind: "link", count: setup.resources.length });
  } catch (e) {
    log.error("trip.create_failed", e, { step: "database" });
    await discard(env, ctx);
    return { ok: false, status: 500, code: "failed", step: "database" };
  }

  // 3. its first plan, empty and published, so the trip is never served another plan
  try {
    const published = await runWithTrip(env, ctx, () => publishPlan(env, tripData(), by.id, null, now.toISOString()));
    if (published.status !== 200) throw new Error(`the first plan was not published (${published.status})`);
  } catch (e) {
    log.error("trip.create_failed", e, { step: "plan" });
    await discard(env, ctx);
    return { ok: false, status: 500, code: "failed", step: "plan" };
  }

  // 4. the index row, the owner and the look, in one batch; the limit and the address are checked again inside it
  const at = now.toISOString();
  try {
    const [inserted] = await env.DB.batch([
      env.DB
        .prepare(
          `INSERT INTO trips (id,hostname,settings,theme,theme_id,created_at,updated_at,status,created_by,address_note)
           SELECT ?1,?2,?3,?4,?5,?6,?6,'pending_address',?7,'attaching'
            WHERE ?8 IS NULL OR (SELECT COUNT(*) FROM trip_members WHERE user_id=?7 AND role='owner' AND left_at IS NULL) < ?8`,
        )
        .bind(id, record.hostname, JSON.stringify(record.settings), theme ? JSON.stringify(theme.theme) : null, theme?.id ?? null, at, by.id, grant.max_trips),
      env.DB
        .prepare("INSERT INTO trip_members (trip_id,user_id,role,display_name,created_at,added_by) SELECT ?1,?2,'owner',?3,?4,NULL WHERE EXISTS (SELECT 1 FROM trips WHERE id=?1 AND created_by=?2)")
        .bind(id, by.id, ownerNameOf(by), at),
    ]);
    clearTripCache();
    if (!inserted.meta.changes) {
      await discard(env, ctx);
      return refuse("limit_reached", { status: 403, code: "limit_reached" });
    }
  } catch (e) {
    await discard(env, ctx);
    if (/UNIQUE/i.test(String(e))) return refuse("address_taken", { status: 409, code: "address_taken", fields: { address: "taken" } });
    log.error("trip.create_failed", e, { step: "index" });
    return { ok: false, status: 500, code: "failed", step: "index" };
  }

  // 5 and 6. the address, then the people
  const row: TripRow = { id, hostname: record.hostname, settings: JSON.stringify(record.settings), status: "pending_address", created_by: by.id };
  const done = await settle(env, by, row, opts, attacher);
  log.info("trip.created", { status: done.status, invited: done.invited.length, not_invited: done.notInvited.length, existing: false, themed: theme !== null });
  return { ok: true, trip: { id, name: setup.name, hostname: record.hostname, url: tripUrl(opts.req, record.hostname), existing: false, ...done } };
}

/** The language of the invitation emails: the creator's own, when the trip offers it, else the trip's first. */
function pickLang(req: Request, setup: TripSetup): Lang {
  const asked = new URL(req.url).searchParams.get("lang") ?? (req.headers.get("accept-language") ?? "").split(",")[0]?.trim().toLowerCase().slice(0, 2);
  const mine: Lang | undefined = LANGS.find((l) => l === asked || l.toLowerCase().startsWith(asked ?? "\0"));
  return mine && setup.languages.includes(mine) ? mine : setup.languages[0];
}

/** How many trips an account owns now: the number its grant's limit counts. */
export async function ownedCount(env: Pick<Env, "DB">, userId: string): Promise<number> {
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM trip_members WHERE user_id=? AND role='owner' AND left_at IS NULL").bind(userId).first<{ n: number }>();
  return r?.n ?? 0;
}

type Settled = Pick<CreatedTrip, "status" | "invited" | "notInvited" | "assistantOff">;
const assistantOffIn = (settings: string): boolean => (JSON.parse(settings) as { assistantOff?: boolean }).assistantOff === true;

/** A trip this account already made at this address: finish what was left (the address, the people), and answer with it. */
async function resume(env: Env, by: UserRow, row: TripRow, opts: CreateOptions, attacher: HostnameAttacher): Promise<CreateResult> {
  const done = await settle(env, by, row, opts, attacher);
  log.info("trip.created", { status: done.status, invited: done.invited.length, not_invited: done.notInvited.length, existing: true, themed: false });
  return { ok: true, trip: { id: row.id, name: nameOf(row.settings), hostname: row.hostname, url: tripUrl(opts.req, row.hostname), existing: true, ...done } };
}

/**
 * Steps 5 and 6 for a trip that exists: attach its address if that is not done, and once it is live send the invitations that are
 * waiting. Safe to run again: a live trip is not attached twice and its waiting list is claimed by one caller only.
 */
async function settle(env: Env, by: UserRow, row: TripRow, opts: CreateOptions, attacher: HostnameAttacher): Promise<Settled> {
  let status = row.status;
  if (status !== "live") {
    let result: Awaited<ReturnType<HostnameAttacher["attach"]>>;
    try {
      result = await attacher.attach(row.hostname);
    } catch (e) {
      log.error("trip.create_failed", e, { step: "address" });
      result = { error: "unavailable" };
    }
    const now = new Date().toISOString();
    if ("ok" in result) {
      await env.DB.prepare("UPDATE trips SET status='live', address_note=NULL, updated_at=? WHERE id=?").bind(now, row.id).run();
      status = "live";
      await wakeForKickoff(env, row, now);
    } else {
      await env.DB.prepare("UPDATE trips SET address_note=?, updated_at=? WHERE id=?").bind(result.error, now, row.id).run();
    }
    clearTripCache();
  }
  const assistantOff = assistantOffIn(row.settings);
  if (status !== "live") return { status, assistantOff, invited: [], notInvited: [] };
  const people = await invitePeople(env, by, row, opts);
  return { status, assistantOff, ...people };
}

/**
 * A trip that just went live has its first outline waiting (roadmap 5.7): say so the way any write does (`markDirty`, worker/db.ts),
 * and wake the routine, so the kickoff starts minutes after the form and not at the routine's next daily run. Only at the moment it
 * goes live: the routine works on live trips only. Never fails the caller: the trip is live either way, and the daily run still finds it.
 */
async function wakeForKickoff(env: Env, row: TripRow, at: string): Promise<void> {
  try {
    await tripDb(env, row.id)
      .prepare("INSERT INTO meta (key,value,updated_at) VALUES ('triage_dirty_at',?1,?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at")
      .bind(at)
      .run();
  } catch (e) {
    log.error("db.write_failed", e, { part: "triage_dirty" });
    return;
  }
  // Made with the assistant off (roadmap G.11): the mark stays, so turned on later the outline is picked up, but nothing is woken.
  if (assistantOffIn(row.settings)) return;
  await wakeSoon(env);
}

/** Send the invitations the setup form named. The list is claimed (deleted as it is read) so two callers never send twice. */
async function invitePeople(env: Env, by: UserRow, row: TripRow, opts: CreateOptions): Promise<Pick<CreatedTrip, "invited" | "notInvited">> {
  const out: Pick<CreatedTrip, "invited" | "notInvited"> = { invited: [], notInvited: [] };
  const trip = await tripByHostname(env, row.hostname, `https://${row.hostname}`);
  if (trip === null || trip === "invalid") return out;
  let waiting: { lang: Lang; people: { email: string; name: string; role: "owner" | "traveler" | "follower" }[] } | null = null;
  try {
    const claimed = await tripDb(env, row.id).prepare("DELETE FROM meta WHERE key=? RETURNING value").bind(INVITEES_KEY).first<{ value: string }>();
    waiting = claimed ? JSON.parse(claimed.value) : null;
  } catch (e) {
    log.error("trip.create_failed", e, { step: "invitations" });
    return out;
  }
  if (!waiting) return out;
  const owner = await env.DB.prepare("SELECT display_name FROM trip_members WHERE trip_id=? AND user_id=?").bind(row.id, by.id).first<{ display_name: string }>();
  const scope: InviteScope = {
    tripId: row.id,
    tripName: trip.settings.name,
    origin: tripUrl(opts.req, row.hostname, "").replace(/\/$/, ""),
    inviterId: by.id,
    inviterName: owner?.display_name ?? ownerNameOf(by),
    inviterIsOwner: true,
  };
  for (const p of waiting.people) {
    let reason: NotInvited["reason"] | null = null;
    try {
      const r = await issueInvitationFor(env, new URL(opts.req.url), scope, { email: p.email, role: p.role, name: p.name, lang: waiting.lang });
      if (r.ok) out.invited.push({ name: p.name, role: p.role, emailed: r.emailed });
      else reason = r.status === 429 ? "rate_limited" : r.already_member ? "already_member" : r.status === 409 ? "name_taken" : "failed";
    } catch (e) {
      log.error("trip.create_failed", e, { step: "invitations" });
      reason = "failed";
    }
    if (reason) out.notInvited.push({ name: p.name, reason });
  }
  return out;
}

export type RetryResult = { ok: true; trip: CreatedTrip } | { ok: false; status: 403 | 404; code: "forbidden" | "not_found" };

/**
 * An owner asks for a trip's address to be attached again (the portal's "Try again" on a trip whose address was being set up).
 * Not the owner, or not a trip of this account: the same 404, so a trip's id tells a stranger nothing.
 */
export async function retryAddress(env: Env, by: UserRow, tripId: string, opts: CreateOptions): Promise<RetryResult> {
  const row = await env.DB.prepare(
    `SELECT t.id AS id, t.hostname AS hostname, t.settings AS settings, t.status AS status, t.created_by AS created_by FROM trips t
       JOIN trip_members m ON m.trip_id=t.id AND m.user_id=? AND m.role='owner' AND m.left_at IS NULL WHERE t.id=?`,
  )
    .bind(by.id, tripId)
    .first<TripRow>();
  if (!row) return { ok: false, status: 404, code: "not_found" };
  const done = await settle(env, by, row, opts, opts.attacher ?? hostnameAttacher(env));
  log.info("trip.address_retried", { status: done.status });
  return { ok: true, trip: { id: row.id, name: nameOf(row.settings), hostname: row.hostname, url: tripUrl(opts.req, row.hostname), existing: true, ...done } };
}

export type AdminAddressResult = { ok: true; trip: CreatedTrip } | { ok: false; status: 404; code: "not_found" };

/**
 * A platform admin asks about a trip's address (docs/hosting/trip-addresses.md). Without `forcedBy` it is the same confirmation as the owner's
 * retry: the engine asks the hostname for its proof, and the trip goes live only when it is right. With `forcedBy` (the admin's account
 * id) the trip is marked attached WITHOUT the check, for the case where a Worker cannot reach its own Custom Domain; it then goes live
 * and the waiting invitations are sent exactly as on the confirmed path, and the step is logged as forced.
 * A trip that was not made through the portal form (no creator) is not found: this is only for a new trip waiting on its address.
 */
export async function adminAddress(env: Env, tripId: string, opts: CreateOptions, forcedBy?: string): Promise<AdminAddressResult> {
  const row = await env.DB.prepare("SELECT id, hostname, settings, status, created_by FROM trips WHERE id=?").bind(tripId).first<TripRow>();
  if (!row || !row.created_by) return { ok: false, status: 404, code: "not_found" };
  const creator = await env.DB.prepare('SELECT id, email, name FROM "user" WHERE id=?').bind(row.created_by).first<UserRow>();
  if (!creator) return { ok: false, status: 404, code: "not_found" };
  let attacher = opts.attacher ?? hostnameAttacher(env);
  if (forcedBy && row.status !== "live") {
    attacher = { attach: async () => ({ ok: true }) };
    log.warn("trip.address_forced", { trip: row.id, by: forcedBy });
  }
  const done = await settle(env, creator, row, opts, attacher);
  return { ok: true, trip: { id: row.id, name: nameOf(row.settings), hostname: row.hostname, url: tripUrl(opts.req, row.hostname), existing: true, ...done } };
}
