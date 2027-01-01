/** Bindings and the Hono context types shared by every module. */
import { type Context, Hono } from "hono";
import type { Role } from "../src/shared/api";
import type { TripRole } from "./accounts";
import type { PersonId } from "./people";
import type { BlankSchema } from "hono/types";
import type { TripDbEnv } from "./trip-db/remote-d1";
import type { RoutineWaker } from "./routine-waker";

export interface Env extends TripDbEnv {
  /** The shared database: the trips index, logs, rate limits and caches (worker/table-homes.ts). A trip's own data is `tripData()`. */
  DB: D1Database;
  ASSETS: Fetcher;
  /** The operator's triage token (the operator's own scripts): every trip's /api/triage/*. The routine never holds it; it claims runs with AGENT_TOKEN. */
  TRIAGE_TOKEN: string;
  /**
   * The platform agent token (roadmap 5.0, worker/agent.ts): a secret held only by the routine's environment. On the portal host it
   * reads the work queue and claims a run for one trip; it reaches no trip itself. Unset = the agent's way in is closed.
   */
  AGENT_TOKEN?: string;
  /**
   * Sign-in (worker/auth-instance.ts, docs/hosting/configuration.md). BETTER_AUTH_SECRET signs the session cookie and hashes codes: a
   * secret (`wrangler secret put`), at least 32 random characters; without it sign-in answers 503 (except in local development).
   */
  BETTER_AUTH_SECRET?: string;
  /**
   * The sign-in check (worker/turnstile.ts, docs/hosting/self-hosting.md → "The sign-in check (Turnstile)"): a Cloudflare Turnstile widget's public
   * site key and its secret, both set with `wrangler secret put`. The check is on only when both are set; either missing = no check.
   */
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  /** Resend's API key, a secret. Unset = no mail is sent (local development captures it instead; elsewhere sign-in says "couldn't send"). */
  RESEND_API_KEY?: string;
  /** The From of the sign-in code and invitation emails, e.g. `Travelisto <signin@mail.example.test>`. A variable. */
  SIGN_IN_FROM?: string;
  /** The parent domain the session cookie is set for (e.g. `example.test`), so one sign-in covers the portal and every trip address under it. A variable. Unset: host-only cookies (local development). */
  COOKIE_DOMAIN?: string;
  /** The portal's hostname (e.g. `travelisto.example.test`): not a trip, it serves sign-in and the list of a person's trips. A variable. */
  PORTAL_HOST?: string;
  /**
   * Which place photos this deployment stores (src/shared/photo-rule.ts, roadmap O.9). A variable: `open` (the default, also when unset
   * or misspelt) takes a photo a person uploads or an openly licensed one; `credited` also takes a photo found online with its credit,
   * source page and date (the 2026-12-10 rule). Photos already stored keep showing whatever it says.
   */
  PHOTO_RULE?: string;
  /**
   * The map search the timer uses to put a hand-added option or an event's typed address on the map (worker/geocoder.ts, roadmap O.10e,
   * O.10f). A variable: `off` switches it off; anything else (also unset) uses OpenStreetMap's public Nominatim within its usage policy.
   */
  GEOCODER?: string;
  /**
   * `on` lets the timer send an event's typed address (it can be someone's home) to the map search. Anything else, also unset: an event's
   * address stays in the trip, and only the public name of a hand-added option goes out. A variable (decided 2026-12-15).
   */
  GEOCODE_EVENT_ADDRESSES?: string;
  /** A Nominatim-compatible endpoint (https, answers in WGS-84) used in place of the public one: a self-hoster's own or a paid one. A variable. */
  GEOCODER_URL?: string;
  /**
   * Local development only: the account that is signed in when a request names nobody (`x-dev-user` and the `dev_user` cookie name
   * others). Honoured only where worker/dev.ts allows it: never with COOKIE_DOMAIN set, never on a public hostname.
   */
  DEV_USER_EMAIL?: string;
  /**
   * Local preview only: "1" turns on the developer panel (a chosen day and a chosen account, worker/dev-routes.ts) where worker/dev.ts already allows
   * the development shortcuts. `npm run preview:local` sets it; nothing else does, and it is never set on a deployed Worker (a test reads wrangler.jsonc).
   */
  DEV_PANEL?: string;
  /**
   * Local preview only (the field guide, `npm run guide`): "1" makes every call that would leave the Worker fail at once
   * (worker/log.ts `outbound`), so a page cannot reach an outside service. Honoured only where the developer panel is (worker/dev.ts
   * `devOutboundOff`); never set on a deployed Worker.
   */
  DEV_NO_OUTBOUND?: string;
  /**
   * Bearer token of the operator command line (`npm run trip-db`, docs/hosting/trip-database.md): lets it reach /api/admin/ without a
   * browser sign-in. A secret (`wrangler secret put ADMIN_TOKEN`). Unset = that way in is closed; a signed-in account with the `platform.admin` grant still works.
   */
  ADMIN_TOKEN?: string;
  /** "off" stops the daily backup of every trip's database to R2 (worker/backup.ts). Unset = on whenever the bucket is bound. */
  BACKUPS?: string;
  /**
   * Which AI runs the assistant (worker/assistant.ts, roadmap G.2). A variable: `claude` (the default, also when unset or misspelt),
   * `chatgpt` or `gemini`. Only Claude's scheduled task can be woken by a request; for the others the Worker sends none.
   */
  ASSISTANT?: string;
  /** Automated triage (docs/automation.md): the Claude Code routine's API trigger, used when ASSISTANT is Claude. Unset = off. */
  ROUTINE_FIRE_URL?: string;
  ROUTINE_FIRE_TOKEN?: string;
  /** The one object that wakes the routine shortly after a write (worker/routine-waker.ts, roadmap 5.15). Unbound = only the timer wakes it. */
  ROUTINE_WAKER?: DurableObjectNamespace<RoutineWaker>;
  /**
   * The deployment's base booking address, e.g. `bookings@mail.example.test`: a secret (`wrangler secret put BOOKINGS_EMAIL`). Each trip's own
   * address is `bookings+<label>-<6>@mail.example.test` (worker/booking-address.ts). Unset = the feature is off: nothing about email is shown.
   */
  BOOKINGS_EMAIL?: string;
  /**
   * Labels nobody may choose for a trip, comma separated: the hostnames already in use on the zone that are not engine trips (the live
   * trip apps). Optional; a secret or variable set outside git (docs/hosting/configuration.md). The fixed list and the deployment's own names are
   * reserved anyway (worker/trip-address.ts).
   */
  RESERVED_LABELS?: string;
  /** Authentication-Results authserv-ids trusted as the receiving server's own (comma-separated). Default mx.cloudflare.net (worker/email-auth.ts). */
  EMAIL_AUTHSERV_IDS?: string;
  /** Received `by` servers that are the receiving server's own hops (comma-separated). Default Cloudflare's (worker/email-auth.ts). */
  EMAIL_RECEIVED_BY?: string;
  /** "true" once the trip owner has checked live booking emails pass the sender checks. Until then, emails are stored flagged for their confirmation. */
  EMAIL_AUTH_LIVE_VERIFIED?: string;
  /** Private R2 bucket for tickets (trip-engine-files). Optional until R2 is enabled on the account. */
  FILES?: R2Bucket;
  /** A second bucket: a daily copy of every file and backup in FILES (worker/file-copies.ts). Unset: no copy. */
  FILES_COPY?: R2Bucket;
  /**
   * "1" on PR preview versions only. CI's preview upload passes `--var PREVIEW:1` (.github/workflows/pull-request.yml);
   * it is deliberately not in wrangler.jsonc, so production never has it. A preview shares the live D1/R2,
   * so with this set the worker refuses every change (previewReadOnly).
   */
  PREVIEW?: string;
  /** Workers AI, for tap-to-translate (POST /api/translate). Missing in tests and plain local dev. */
  AI?: Ai;
  /** Web Push (worker/notify.ts, docs/hosting/self-hosting.md → Notifications). All three or none: without them notifications are off. */
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  /** mailto: or https: contact the push services can reach (RFC 8292). */
  VAPID_SUBJECT?: string;
  /** Email fallback for people whose push isn't working: the send_email binding (wrangler.jsonc) and the From address, a secret set outside git (docs/hosting/self-hosting.md → "Notifications"). Both or no email. */
  SEND_EMAIL?: SendEmail;
  NOTIFY_FROM?: string;
  /** Overrides the address used in links in invites and notification emails (e.g. https://trip.example.test). Unset: the address the trip is reached at. */
  APP_URL?: string;
  /** The public sign-in help page for invited relatives, one for the whole deployment (linked from the invite). Unset: the invite has no help line. */
  HELP_URL?: string;
  /** Feedback issues (docs/hosting/self-hosting.md → "Feedback as GitHub issues"): a fine-grained token limited to Issues on one repository, and that repository as owner/name. Unset: reports are kept and wait. */
  GITHUB_ISSUES_TOKEN?: string;
  GITHUB_ISSUES_REPO?: string;
  /** The engine's upstream repository as owner/name, for the "Report this upstream" link on feedback issues filed elsewhere (docs/hosting/configuration.md). Unset: the public upstream. "off": no link. */
  UPSTREAM_REPO?: string;
  /**
   * Logs (docs/logging.md): the secret behind the pseudonymous `actor` id on each log line (HMAC of the
   * sign-in email). Unset = lines carry no actor, never the email. Rotating it starts new actor ids.
   */
  LOG_ACTOR_KEY?: string;
  /** "debug" to write debug lines (cron step starts, quiet steps) to Workers Logs. Default info. */
  LOG_LEVEL?: string;
  /** D1 queries one invocation may make: unset = 50 (Workers Free); set 1000 on Workers Paid (worker/d1-budget.ts). */
  D1_QUERY_LIMIT?: string;
}

export interface Account { name: string; role: Role; addedBy?: string }
/** `user` is the person's display name on THIS trip; `userId` their account; `tripRole` their membership (null for an operator call). */
type Vars = { user: string; email: string; role: Role; addedBy: string | null; userId: PersonId; tripRole: TripRole | null; agentRun: string | null };
export type AppEnv = { Bindings: Env; Variables: Vars };
export type Ctx = Context<AppEnv>;

/** The `/api` Hono app every module registers its routes on. */
export type App = Hono<AppEnv, BlankSchema, "/api">;
