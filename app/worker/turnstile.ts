/**
 * The sign-in check (decided 2026-12-06, docs/decisions.md): a Cloudflare Turnstile token on every "send me a sign-in code" request,
 * checked before Better Auth runs, so an automated request is refused before anything is written to the database (neither the
 * library's per-client limiter nor the per-address cap counts it).
 *
 * - ON only when both `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET` are set. Either one missing: exactly the behaviour without the check
 *   (local development, the tests, and a deployment before its keys exist).
 * - The page sends the widget's token as `turnstileToken` in the JSON body (Better Auth's body schema drops a key it does not know).
 * - Accepted only when siteverify says `success` AND the hostname the widget was solved on is this request's own hostname.
 * - Fails closed: siteverify unreachable, slow (5 s), a 5xx, or refusing our own secret is "unavailable" (503), never a pass.
 * - Nothing about the person is logged: no address, no token, no client address.
 */
import type { Env } from "./env";
import { readAtMost } from "./http";
import { log } from "./log";

export const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";
export const TURNSTILE_SCRIPT = `${TURNSTILE_ORIGIN}/turnstile/v0/api.js?render=explicit`;
const SITEVERIFY = `${TURNSTILE_ORIGIN}/turnstile/v0/siteverify`;
const TIMEOUT_MS = 5_000;
/** Turnstile's tokens are at most 2048 characters. */
const MAX_TOKEN = 2048;
/** A code request is an email and a type: anything larger than this is not one. */
const MAX_BODY = 16 * 1024;

/** The public site key the page renders the widget with, or null when the check is off (either value missing). */
export function turnstileSiteKey(env: Pick<Env, "TURNSTILE_SITE_KEY" | "TURNSTILE_SECRET">): string | null {
  const site = env.TURNSTILE_SITE_KEY?.trim();
  return site && env.TURNSTILE_SECRET?.trim() ? site : null;
}

export type ChallengeResult = "ok" | "failed" | "unavailable";
type Why = "missing" | "invalid" | "hostname" | "unavailable" | "misconfigured";

/** The token the page sent, read from a copy of the request so the handler after this still reads the body. */
async function tokenOf(req: Request): Promise<string | null> {
  try {
    const body = JSON.parse(new TextDecoder().decode(await readAtMost(req.clone().body, MAX_BODY))) as unknown;
    const t = body && typeof body === "object" ? (body as { turnstileToken?: unknown }).turnstileToken : undefined;
    return typeof t === "string" && t.length > 0 && t.length <= MAX_TOKEN ? t : null;
  } catch {
    return null; // not JSON, or larger than a code request (BodyTooLarge): no token
  }
}

/** Ask siteverify about this request's token. "ok" only for a token Cloudflare accepts that was solved on this request's hostname. */
export async function checkChallenge(env: Pick<Env, "TURNSTILE_SECRET">, req: Request): Promise<ChallengeResult> {
  const refuse = (why: Why): ChallengeResult => {
    log.info("auth.challenge_refused", { why }, { outcome: "rejected" });
    return why === "unavailable" || why === "misconfigured" ? "unavailable" : "failed";
  };
  const token = await tokenOf(req);
  if (!token) return refuse("missing");
  const form = new URLSearchParams({ secret: env.TURNSTILE_SECRET!.trim(), response: token });
  const ip = req.headers.get("cf-connecting-ip");
  if (ip) form.set("remoteip", ip);
  let answer: { success?: unknown; hostname?: unknown; "error-codes"?: unknown };
  try {
    const res = await log.outbound("challenges.cloudflare.com", () => fetch(SITEVERIFY, { method: "POST", body: form, signal: AbortSignal.timeout(TIMEOUT_MS) }), { target: "turnstile" });
    if (!res.ok) return refuse("unavailable");
    answer = (await res.json()) as typeof answer;
  } catch {
    return refuse("unavailable");
  }
  const codes = Array.isArray(answer["error-codes"]) ? answer["error-codes"] : [];
  // Our own secret refused, or Cloudflare's own failure: not the visitor's fault, and not a pass.
  if (codes.some((c) => c === "missing-input-secret" || c === "invalid-input-secret" || c === "internal-error")) return refuse("misconfigured");
  if (answer.success !== true) return refuse("invalid");
  const here = new URL(req.url).hostname.toLowerCase();
  if (typeof answer.hostname !== "string" || answer.hostname.toLowerCase() !== here) return refuse("hostname");
  return "ok";
}
