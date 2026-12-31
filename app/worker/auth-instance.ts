/**
 * Better Auth, configured for this engine (roadmap 2.1; the proven configuration is trials/0.2-sign-in/RESULT.md).
 *
 * - Better Auth 1.7.29 on the shared D1 binding directly (its Kysely D1 dialect; no Drizzle). Its tables: migration 0052.
 * - Email code only: six digits, 5 minutes, 3 attempts, single use, stored hashed. No passwords, no magic links, no social
 *   providers (the plugin list is where they would be added; nothing unused is enabled). Only the routes in `ALLOWED_AUTH_ROUTES`
 *   are reachable, so the plugin's other endpoints (password reset, email change...) do not exist for a caller.
 * - Invitation only, in three layers, the first two so that an uninvited address gets no code and the answer is the same:
 *     1. `hooks.before` on the send route: a per-address cap, then "no account and no pending invitation" answers
 *        `{success:true}` having sent and stored nothing;
 *     2. `sendVerificationOTP` itself refuses an address with neither;
 *     3. `databaseHooks.user.create.before` (the source of truth): no pending invitation, no account row. Whatever path tries
 *        to create a user, this rule decides.
 * - An account a platform admin turned off (roadmap U.5b) is answered like an unknown address (no code), and
 *   `databaseHooks.session.create.before` refuses it a session even with a code it had before. A sign-in that passed that check
 *   while the account was being turned off has its session deleted by `databaseHooks.session.create.after`, and whatever session
 *   row an account that is off still has, `/get-session` answers it as no session (`hooks.after`), which is how every request
 *   resolves its caller (roadmap Q.1).
 * - One instance per request: `env` and the request's host only exist there. Constructing it costs no I/O (measured in
 *   worker/auth.test.ts: a few milliseconds at most), so nothing is cached across requests.
 * - The cookie: see `cookiePolicy`.
 */
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { emailOTP } from "better-auth/plugins/email-otp";
import { type Lang } from "../src/shared/api";
import { auth as en } from "../src/i18n/en/auth";
import { auth as esMX } from "../src/i18n/es-MX/auth";
import { endSessionIfOff, hasPendingInvitation, hashEmail, isAccountOff, normalizeEmail, userByEmail } from "./accounts";
import { CODE_MINUTES } from "./code-lifetime";
import { devAllowed } from "./dev";
import type { Env } from "./env";
import { log } from "./log";
import { codeEmail } from "./email-layout";
import { mailIsReal, sendMail } from "./mail";
import { withinRateLimit } from "./ratelimit";

/** The only Better Auth routes a caller can reach (everything else the plugin mounts answers 404). */
export const ALLOWED_AUTH_ROUTES: readonly { method: "GET" | "POST"; path: string }[] = [
  { method: "POST", path: "/email-otp/send-verification-otp" },
  { method: "POST", path: "/sign-in/email-otp" },
  { method: "GET", path: "/get-session" },
  { method: "POST", path: "/sign-out" },
];

export { CODE_MINUTES };
/** At most this many code requests per address per window, whoever asks (on top of Better Auth's per-client-address limit). */
export const CODE_CAP = { max: 5, windowMs: 60 * 60_000 } as const;
/** Used only where `devAllowed`: never a production secret, and never reachable there. */
const DEV_SECRET = "dev-only-secret-for-local-development-never-used-in-production";

export const authText = (lang: Lang) => (lang === "es-MX" ? esMX : en);
/** The language of a request: Mexican Spanish when the browser asks for Spanish first, else English; `?lang=` wins. */
export function langOfRequest(req: Request): Lang {
  const q = new URL(req.url).searchParams.get("lang");
  if (q === "es-MX" || q === "es") return "es-MX";
  if (q === "en") return "en";
  const first = (req.headers.get("accept-language") ?? "").split(",")[0]?.trim().toLowerCase() ?? "";
  return first.startsWith("es") ? "es-MX" : "en";
}

/**
 * Where the session cookie goes. `secure` is true whenever the deployment has a cookie domain (a real deployment) or the
 * request itself came over https; only plain http with no cookie domain (this machine) gets a non-Secure cookie. It is a
 * function of the deployment's configuration and the request, never of anything the caller can choose.
 * `domain` is the parent domain when the request's host is under it, so one sign-in covers the portal and every trip address;
 * a host outside it (an address the zone does not own) gets a host-only cookie.
 */
export function cookiePolicy(env: Pick<Env, "COOKIE_DOMAIN">, url: URL): { secure: boolean; domain: string | undefined } {
  const parent = env.COOKIE_DOMAIN?.trim().toLowerCase().replace(/^\./, "") || undefined;
  const host = url.hostname.toLowerCase();
  const inParent = parent !== undefined && (host === parent || host.endsWith(`.${parent}`));
  return { secure: parent !== undefined || url.protocol === "https:", domain: inParent ? parent : undefined };
}

/**
 * Does a browser's `Origin` header name an address that may call the sign-in routes? This request's own, the parent domain's
 * subdomains (https only) or the portal. Better Auth checks the origin of requests that carry a cookie; this covers the rest
 * (a code request has no cookie), so no other site can make a visitor's browser ask for a sign-in code. No header at all
 * (a script, not a browser) is not a cross-site request and passes.
 */
export function originAllowed(env: Pick<Env, "COOKIE_DOMAIN" | "PORTAL_HOST">, url: URL, origin: string | null): boolean {
  if (origin === null) return true;
  let o: URL;
  try {
    o = new URL(origin);
  } catch {
    return false;
  }
  if (o.origin === url.origin) return true;
  const parent = env.COOKIE_DOMAIN?.trim().toLowerCase().replace(/^\./, "");
  const portal = env.PORTAL_HOST?.trim().toLowerCase();
  if (o.protocol !== "https:") return false;
  return (Boolean(parent) && o.hostname.endsWith(`.${parent}`)) || (Boolean(portal) && o.hostname === portal);
}

/** The secret that signs cookies and hashes codes; null = auth is not configured here and every sign-in answer is 503. */
export function authSecret(env: Pick<Env, "BETTER_AUTH_SECRET" | "DEV_USER_EMAIL" | "COOKIE_DOMAIN">, url: URL): string | null {
  const s = env.BETTER_AUTH_SECRET?.trim();
  if (s) return s;
  return devAllowed(env, url) ? DEV_SECRET : null;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/**
 * A real send takes network time; an address that gets no send must not answer measurably faster. Only with a real sender
 * (a captured send takes no time either way). Not measured against the real service: see docs/hosting/self-hosting.md.
 */
const evenOutTiming = (env: Env) => (mailIsReal(env) ? sleep(250 + Math.floor(Math.random() * 200)) : Promise.resolve());

export function createAuth(env: Env, req: Request, secret: string) {
  const url = new URL(req.url);
  const pol = cookiePolicy(env, url);
  const local = devAllowed(env, url);
  const lang = langOfRequest(req);
  const text = authText(lang);
  const parent = env.COOKIE_DOMAIN?.trim().toLowerCase().replace(/^\./, "");
  const portal = env.PORTAL_HOST?.trim().toLowerCase();
  // Origins that may send a cookie-bearing request: this request's own, the parent domain's subdomains, the portal.
  const trustedOrigins = [url.origin, ...(parent ? [`https://*.${parent}`] : []), ...(portal ? [`https://${portal}`] : [])];

  let sendFailed = false;
  // An account a platform admin turned off is not known: no code, and the same answer as for any address (roadmap U.5b).
  const known = async (email: string) => {
    const user = await userByEmail(env, email);
    return user ? !(await isAccountOff(env, user.id)) : hasPendingInvitation(env, email);
  };

  return betterAuth({
    appName: text.product,
    secret,
    database: env.DB,
    baseURL: url.origin,
    trustedOrigins,
    emailAndPassword: { enabled: false },
    session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
    advanced: {
      // Off: the library compares its tables with the database once per instance, and an instance is built for every request here, so
      // every signed-in request paid about 120 statements for it. The same comparison is made in worker/auth-schema.test.ts instead.
      database: { validateSchema: false },
      useSecureCookies: pol.secure,
      crossSubDomainCookies: pol.domain ? { enabled: true, domain: pol.domain } : { enabled: false },
      defaultCookieAttributes: { sameSite: "lax", httpOnly: true, secure: pol.secure },
      // Behind Cloudflare the client's address is in this header; a client-supplied x-forwarded-for is never trusted.
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
    },
    // Better Auth's own limiter, per client address and path, kept in the shared database (memory is per isolate on Workers).
    // Local development has one shared address, so its limits are loose; a deployment's are the library's own for sending.
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: local ? 10_000 : 100,
      customRules: {
        "/email-otp/send-verification-otp": { window: 60, max: local ? 10_000 : 3 },
        "/sign-in/email-otp": { window: 60, max: local ? 10_000 : 10 },
      },
    },
    // The library's own diagnostics can carry addresses: they are dropped, and a failure is one registered line without them.
    logger: {
      level: "error",
      log: (level) => {
        if (level === "error") log.error("auth.library_error", new Error("better-auth reported an error"));
      },
    },
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: CODE_MINUTES * 60,
        allowedAttempts: 3,
        storeOTP: "hashed",
        // Sign-up stays enabled inside the plugin because an invited person has no account row yet; the invitation rule is ours (below).
        disableSignUp: false,
        async sendVerificationOTP({ email, otp, type }) {
          if (type !== "sign-in" || !(await known(email))) return; // second line of defence
          try {
            await sendMail(env, url, { to: normalizeEmail(email), ...codeEmail(lang, otp) });
          } catch (e) {
            // The library swallows an error thrown here (it logs it and answers success), so the failure is remembered and the
            // `after` hook below turns the answer into "couldn't send": never success for a code that was not sent.
            sendFailed = true;
            log.warn("auth.send_failed", { kind: "code", ...(e && typeof e === "object" && "status" in e && typeof e.status === "number" ? { status: e.status } : {}) });
          }
        },
      }),
    ],
    hooks: {
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path === "/email-otp/send-verification-otp" && sendFailed) throw new APIError("SERVICE_UNAVAILABLE", { message: "The code could not be sent", code: "SEND_FAILED" });
        // THE rule every session resolution rests on (roadmap Q.1): a session of an account that is off is no session. `getSession` is
        // how every identity is read from a cookie (worker/auth.ts `sessionUser`, and the /get-session route the apps call), so the
        // answer is the same as for a missing session wherever it is asked. One indexed lookup, only when there is a session.
        if (ctx.path === "/get-session") {
          const found = ctx.context.returned as { user?: { id?: unknown } } | null | undefined;
          if (found && typeof found.user?.id === "string" && (await isAccountOff(env, found.user.id))) return ctx.json(null);
        }
      }),
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/email-otp/send-verification-otp") return;
        const email = normalizeEmail(String(ctx.body?.email ?? ""));
        if (ctx.body?.type !== "sign-in" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new APIError("BAD_REQUEST", { message: "Invalid request", code: "INVALID_REQUEST" });
        const answerAsIfSent = async () => {
          await evenOutTiming(env);
          return ctx.json({ success: true });
        };
        // Counted for every address, invited or not, and answered the same either way: the cap cannot be used to learn who is invited.
        if (!(await withinRateLimit(env.DB, `code:${await hashEmail(email)}`, CODE_CAP.max, Date.now(), CODE_CAP.windowMs))) {
          log.info("auth.code_capped", {});
          return answerAsIfSent();
        }
        if (!(await known(email))) return answerAsIfSent(); // no code, no stored row, same answer
        return; // carry on to the endpoint, which sends
      }),
    },
    databaseHooks: {
      // The rule a sign-in rests on for an account that was turned off (roadmap U.5b): no session is made for it, whatever path asks.
      session: {
        create: {
          before: async (session) => {
            if (await isAccountOff(env, session.userId)) throw new APIError("FORBIDDEN", { message: "This account is turned off", code: "ACCOUNT_OFF" });
          },
          // The check above and the INSERT are two statements: the account can be turned off between them (roadmap Q.1). Turning off
          // ends the sessions that exist at that moment; this ends one written after it, and fails the sign-in. Either the turn-off's
          // batch ran after the INSERT and deleted the row, or it ran before this statement and the row is deleted here.
          after: async (session) => {
            if (await endSessionIfOff(env, session.id, session.userId)) throw new APIError("FORBIDDEN", { message: "This account is turned off", code: "ACCOUNT_OFF" });
          },
        },
      },
      user: {
        create: {
          // The rule an account's existence rests on. `return false` would also block, but the plugin then fails with a 500; throw instead.
          before: async (user) => {
            if (!(await hasPendingInvitation(env, user.email))) throw new APIError("FORBIDDEN", { message: "Invitation required", code: "INVITATION_REQUIRED" });
          },
        },
      },
    },
  });
}
