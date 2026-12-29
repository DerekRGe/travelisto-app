/**
 * Proof that a hostname reaches THIS engine and serves THIS trip (roadmap 4.4, docs/hosting/trip-addresses.md).
 *
 * The engine never attaches a hostname itself (decision 2026-12-04: the Worker holds no Cloudflare token). the operator adds it by hand in
 * the dashboard; this module is how the engine finds out that he has. A trip's own address answers `GET /api/address-proof?c=<challenge>`
 * with an HMAC of the challenge, the hostname and the trip id. Only this deployment holds the key, so another app on the same
 * hostname (an older trip app answers /api/health too) cannot give the right answer, and nobody without the key can use the route.
 *
 * The answer names nothing about the trip. The route is open before sign-in on every trip hostname, pending or live, and is
 * rate limited; on a hostname that is not a trip the Worker's bare 404 answers first, as for any path.
 *
 * The key is derived from the deployment's sign-in secret with a fixed label, never the secret itself.
 */
import { normalHostname } from "../src/shared/trip-record";
import { authSecret } from "./auth-instance";
import { timingSafeEqual } from "./auth";
import type { App, Env } from "./env";
import { log } from "./log";
import { withinRateLimit } from "./ratelimit";
import { currentTrip } from "./trip-context";
import type { HostnameAttacher } from "./trip-address";

const PROOF_PATH = "/api/address-proof";
const KEY_LABEL = "trip-engine/address-proof/v1";
/** A challenge: URL-safe characters only, long enough to be unique. */
const CHALLENGE = /^[A-Za-z0-9_-]{16,64}$/;
/** The route answers this many times a minute per hostname: the engine asks a few times, nobody else has a use for it. */
const PROOF_LIMIT_PER_MINUTE = 30;
const TIMEOUT_MS = 5_000;
const MAX_BODY = 512;

const enc = new TextEncoder();
const b64url = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const hmac = async (key: ArrayBuffer | Uint8Array, data: string) =>
  crypto.subtle.sign("HMAC", await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]), enc.encode(data));

/** The proof for a challenge: HMAC-SHA256 over challenge, hostname and trip id with the key derived from `secret`. */
async function addressProof(secret: string, challenge: string, hostname: string, tripId: string): Promise<string> {
  const key = await hmac(enc.encode(secret), KEY_LABEL);
  return b64url(await hmac(key, `${challenge}\n${normalHostname(hostname)}\n${tripId}`));
}

const noStore = { "cache-control": "no-store" } as const;

/** Registered ahead of the membership gate in worker/index.ts. */
export function registerAddressProofRoute(app: App) {
  app.get("/address-proof", async (c) => {
    const trip = currentTrip();
    const challenge = c.req.query("c") ?? "";
    const secret = authSecret(c.env, new URL(c.req.url));
    if (!trip || !secret || !CHALLENGE.test(challenge)) return c.json({ error: "Not found" }, 404, noStore);
    if (!(await withinRateLimit(c.env.DB, `address-proof:${trip.hostname}`, PROOF_LIMIT_PER_MINUTE))) {
      c.header("Retry-After", "60");
      return c.json({ error: "Too many requests" }, 429, noStore);
    }
    return c.json({ proof: await addressProof(secret, challenge, trip.hostname, trip.id) }, 200, noStore);
  });
}

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

/**
 * The attacher of a deployment that does not attach: `attach` makes nothing, it asks the hostname for a proof and says ok only when the
 * proof is the one this deployment computes for that hostname's trip. One request to `https://<hostname>/api/address-proof`, no
 * redirect followed, nothing else anywhere. `fetchFn` is for tests.
 */
export function confirmingAttacher(env: Pick<Env, "DB" | "BETTER_AUTH_SECRET" | "DEV_USER_EMAIL" | "COOKIE_DOMAIN">, fetchFn: Fetch = (u, i) => fetch(u, i)): HostnameAttacher {
  return {
    async attach(hostname) {
      const host = normalHostname(hostname);
      const secret = authSecret(env, new URL(`https://${host}/`));
      const row = await env.DB.prepare("SELECT id FROM trips WHERE hostname=?").bind(host).first<{ id: string }>();
      if (!secret || !row) return { error: "not_configured" };
      const challenge = b64url(crypto.getRandomValues(new Uint8Array(24)).buffer);
      let res: Response;
      try {
        res = await fetchFn(`https://${host}${PROOF_PATH}?c=${challenge}`, { method: "GET", redirect: "manual", headers: { accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      } catch {
        log.info("trip.address_checked", { result: "no_answer" });
        return { error: "unavailable" };
      }
      let proof: unknown = null;
      if (res.status === 200 && (res.headers.get("content-type") ?? "").includes("json")) {
        try {
          const text = await res.text();
          if (text.length <= MAX_BODY) proof = (JSON.parse(text) as { proof?: unknown }).proof;
        } catch {
          proof = null;
        }
      } else {
        await res.body?.cancel().catch(() => undefined);
      }
      const expected = await addressProof(secret, challenge, host, row.id);
      if (typeof proof === "string" && timingSafeEqual(proof, expected)) {
        log.info("trip.address_checked", { result: "confirmed" });
        return { ok: true };
      }
      log.info("trip.address_checked", { result: "not_this_engine" });
      return { error: "not_configured" };
    },
  };
}
