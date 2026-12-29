/**
 * Who is calling, and may they be here: the session (Better Auth) -> the account -> the membership of THIS trip -> the
 * same context the routes have always read (display name, role, owner). Plus the triage token and the follower gate.
 *
 * The path of a trip request (roadmap 2.3):
 *   1. `resolveCaller` finds the account: the session cookie (worker/auth-instance.ts); in local development only
 *      (worker/dev.ts), the `x-dev-user` header or `dev_user` cookie picks which SEEDED account is signed in, and the
 *      session cookie still wins over the default dev account. Nothing is read from the request that names a trip role.
 *   2. The trip is the one the request's hostname resolved to (worker/index.ts). The account's row in `trip_members` for
 *      that trip decides everything: no row -> the same neutral refusal a stranger gets (403 `not_on_trip`).
 *   3. The roster is read once per request and never kept longer, so a removed member is refused on their next request.
 *   4. owner and traveler have today's traveler powers (`role: "traveler"`); a follower has today's "family" role and its
 *      hidden fields (`role: "family"`). An owner is where the code used to check the trip administrator (`isAdmin`).
 */
import { checkRunToken, recordRunWrite } from "./agent";
import type { MiddlewareHandler } from "hono";
import { type Role } from "../src/shared/api";
import { safeDecode } from "../src/shared/safe-decode";
import { appRole, ensureRoster, normalizeEmail, rosterNow, type Member, type UserRow, userOnByEmail } from "./accounts";
import { authSecret, createAuth } from "./auth-instance";
import { devAllowed } from "./dev";
import type { Account, AppEnv, Ctx, Env } from "./env";
import { identify, log } from "./log";
import { asPersonId } from "./people";

/** Owners and travelers (email -> display name): who can vote, split costs, forward bookings and open tickets. Read from the trip's roster. */
export function parseUsers(_env?: Env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of rosterNow().members) if (m.role !== "follower") out[m.email] = m.name;
  return out;
}

/** Everyone on the trip (email -> name and today's role). Followers are role "family". */
export function parseAccounts(_env?: Env): Record<string, Account> {
  const out: Record<string, Account> = {};
  for (const m of rosterNow().members) out[m.email] = { name: m.name, role: appRole(m.role), ...(m.addedBy ? { addedBy: m.addedBy } : {}) };
  return out;
}

/**
 * Who this email is on the current trip, from its members. A database failure throws: it must never read as "not on the
 * trip", which makes the app forget the account on that device (callers answer 500/503 instead, which the app retries).
 */
export async function accountFor(env: Env, email: string): Promise<Account | undefined> {
  const m = (await ensureRoster(env)).byEmail.get(normalizeEmail(email));
  return m ? { name: m.name, role: appRole(m.role), ...(m.addedBy ? { addedBy: m.addedBy } : {}) } : undefined;
}

export function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  const len = Math.max(x.length, y.length);
  for (let i = 0; i < len; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/** The trip's owner: where the code used to check the trip administrator (ADMIN_EMAIL). */
export const isAdmin = (c: Ctx) => c.get("tripRole") === "owner";

// ---------- who is calling ----------

/** The dev shortcut's explicit choice: the x-dev-user header, else a dev_user cookie. null = a cookie that does not decode (fails closed). */
function devChoice(req: Request): string | null | undefined {
  const header = req.headers.get("x-dev-user");
  if (header) return header;
  const cookie = req.headers.get("Cookie")?.match(/(?:^|;\s*)dev_user=([^;]+)/)?.[1];
  if (cookie) return safeDecode(cookie);
  return undefined;
}

/**
 * The account a session cookie names, with the headers to send back (a refreshed cookie). Null: no cookie, no secret, not a live session,
 * or the session of an account a platform admin turned off: `getSession` answers that as no session (worker/auth-instance.ts, its
 * `hooks.after`, roadmap Q.1), so a session row that outlived the turn-off authorizes nothing here or at /api/auth/get-session.
 */
export async function sessionUser(env: Env, req: Request): Promise<{ user: UserRow; headers: Headers } | null> {
  if (!/session_token/.test(req.headers.get("cookie") ?? "")) return null; // nothing to look up: skip building the library
  const secret = authSecret(env, new URL(req.url));
  if (!secret) return null;
  const auth = createAuth(env, req, secret);
  const out = await auth.api.getSession({ headers: req.headers, returnHeaders: true });
  const u = out.response?.user;
  return u ? { user: { id: u.id, email: u.email.toLowerCase(), name: u.name }, headers: out.headers } : null;
}

export type Identity = { user: UserRow; headers: Headers | null } | null;

/**
 * The account behind this request, or null: see the file comment. Never an account that is turned off, by any of its paths (the session
 * through `sessionUser`; the local-development picks through `userOnByEmail`). Every caller of a portal, trip or admin route is resolved
 * here. Throws when the database cannot be read. `explicitOnly` leaves out the local default account.
 */
export async function identityOf(env: Env, req: Request, opts: { explicitOnly?: boolean } = {}): Promise<Identity> {
  const dev = devAllowed(env, new URL(req.url));
  if (dev) {
    const choice = devChoice(req);
    if (choice === null) return null;
    if (choice !== undefined) {
      const user = await userOnByEmail(env, choice);
      return user ? { user, headers: null } : null;
    }
  }
  const real = await sessionUser(env, req);
  if (real) return real;
  // `explicitOnly`: the invitation page must tell "nobody is signed in" from the local default account (worker/invite-page.ts).
  if (dev && !opts.explicitOnly && env.DEV_USER_EMAIL?.trim()) {
    const user = await userOnByEmail(env, env.DEV_USER_EMAIL);
    return user ? { user, headers: null } : null;
  }
  return null;
}

export type Caller = { kind: "anonymous" } | { kind: "stranger"; user: UserRow } | { kind: "member"; user: UserRow; member: Member; headers: Headers | null };

/** Identity, then membership of the current trip (the request must be running inside it). */
export async function resolveCaller(env: Env, req: Request): Promise<Caller> {
  const id = await identityOf(env, req);
  if (!id) return { kind: "anonymous" };
  const member = (await ensureRoster(env)).byUser.get(id.user.id);
  return member ? { kind: "member", user: id.user, member, headers: id.headers } : { kind: "stranger", user: id.user };
}

// Triage: the operator's token (constant-time compare), or a run token for THIS trip (worker/agent.ts). A run's writes are recorded with its id.
export const triageAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const expected = c.env.TRIAGE_TOKEN;
  const header = c.req.header("Authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  const run = token ? await checkRunToken(c.env, token) : null;
  if (run && "refuse" in run) {
    log.reject(run.refuse === 403 ? "wrong_trip" : "bad_token");
    return c.json({ error: run.refuse === 403 ? "This run token is for another trip" : "Unauthorized" }, run.refuse);
  }
  if (!run && (!expected || !token || !timingSafeEqual(token, expected))) {
    log.reject("bad_token");
    return c.json({ error: "Unauthorized" }, 401);
  }
  c.set("agentRun", run?.run ?? null);
  await identify(c.env, "triage");
  await ensureRoster(c.env); // triage routes name travelers: they are the trip's owners and travelers
  await next();
  await recordRunWrite(c, c.res.status);
};

// Traveler auth for everything else.
/** What family members may reach of the journal: reading it, and translating a post they can see. */
const familyJournal = (method: string, path: string) =>
  (method === "GET" && path.startsWith("/api/journal")) || (method === "POST" && path === "/api/translate") || (method === "POST" && path === "/api/events") || (method === "POST" && path === "/api/logs") || familyJournalWrite(method, path);

/**
 * The only things family members may write (post-trip F1): a reaction on a post, a reply and deleting their own,
 * and their own "last seen" marker. worker/journal-social.ts checks each post is one they can see (404 otherwise)
 * and that a reply is theirs. Nothing else under /api/journal (posting, photos, deleting posts) is reachable.
 */
const FAMILY_JOURNAL_WRITES: [string, RegExp][] = [
  ["PUT", /^\/api\/journal\/[^/]+\/reactions\/[a-z]+$/],
  ["DELETE", /^\/api\/journal\/[^/]+\/reactions\/[a-z]+$/],
  ["POST", /^\/api\/journal\/[^/]+\/replies$/],
  ["DELETE", /^\/api\/journal\/[^/]+\/replies\/[^/]+$/],
  ["PUT", /^\/api\/journal\/seen$/],
];
export const familyJournalWrite = (method: string, path: string) => FAMILY_JOURNAL_WRITES.some(([m, re]) => m === method && re.test(path));

/** What family may read of presence: check-ins and Went/Skipped marks, by stop key and time (worker/presence.ts). Writes stay with travelers. */
const familyPresence = (method: string, path: string) => method === "GET" && path === "/api/presence";

/** Everyone's own notification settings (worker/notify-routes.ts scopes each to the caller). */
const NOTIFY_PATHS = ["/api/notify", "/api/notify/subscription", "/api/notify/prefs", "/api/notify/test"];

/** Paths a trip request may reach with no membership: they have gates of their own, or they are the way in. */
const OPEN_API = (path: string) =>
  path === "/api/health" || path === "/api/sign-in" || path.startsWith("/api/triage/") || path.startsWith("/api/admin/") || path.startsWith("/api/auth/") || path.startsWith("/api/dev/") || path.startsWith("/api/invitations/") || path.startsWith("/api/portal/");

export const userAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const path = c.req.path;
  // /api/admin/ is the operator's (worker/admin-trip-db.ts): it has its own gate and answers about any trip, whichever hostname it came in on.
  if (OPEN_API(path)) return next();

  let caller: Caller;
  try {
    caller = await resolveCaller(c.env, c.req.raw);
  } catch (e) {
    log.reject("account_lookup_failed");
    throw e;
  }
  if (caller.kind === "anonymous") {
    log.reject("no_identity");
    return c.json({ error: "Unauthorized" }, 401);
  }
  // `code` tells the app this is a real "not on the trip" (it then forgets this device's copy), unlike a WAF/challenge 403.
  if (caller.kind === "stranger") {
    log.reject("not_on_trip");
    return c.json({ error: "Forbidden: unknown traveler", code: "not_on_trip" }, 403);
  }
  const { member, user } = caller;
  const role: Role = appRole(member.role);
  await identify(c.env, role, user.email);
  c.set("user", member.name);
  c.set("email", user.email);
  c.set("userId", asPersonId(user.id));
  c.set("tripRole", member.role);
  c.set("role", role);
  c.set("addedBy", member.addedBy);
  for (const v of caller.headers?.getSetCookie() ?? []) c.header("set-cookie", v, { append: true });
  // Followers see the public plan (content JSON) but none of the people layer: votes, spends,
  // bookings, tickets, the private plan and the family list stay with the travelers. The weather is public, and they can read the journal (worker/journal.ts decides which posts).
  if (role !== "traveler" && path !== "/api/me" && path !== "/api/me/prefs" && path !== "/api/weather" && path !== "/api/trip/settings" && !path.startsWith("/api/img/") && !familyJournal(c.req.method, path) && !familyPresence(c.req.method, path) && !NOTIFY_PATHS.includes(path)) {
    log.reject("family_forbidden");
    return c.json({ error: "Only the travelers can see this" }, 403);
  }
  await next();
};
