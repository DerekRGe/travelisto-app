/**
 * A change must come from the address it is for. The session cookie is set for the parent domain, so a page on any other address
 * under it is "same site" to the browser and its requests carry the cookie: SameSite=Lax does not stop them. A request with no body
 * (publish the plan, for one) needs no preflight either. So every write is refused when the browser says another origin sent it.
 *
 * One rule, on both `/api` apps, ahead of every route and gate (worker/api-apps.ts, "Middleware order"):
 *   - `Origin` present: it must be this request's own origin, exactly. Another trip, the portal, a sibling app and "null" are refused.
 *   - `Origin` absent: `Sec-Fetch-Site`, when present, must be `same-origin` or `none`. A command-line client sends neither and passes:
 *     it is not a browser holding someone's cookie.
 * Reads (GET, HEAD, OPTIONS) pass, so a GET must never change anything another site could want changed.
 */
import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "./env";
import { log } from "./log";

const READS = ["GET", "HEAD", "OPTIONS"];

/** Whether this request is a write a browser sent from another origin. */
export function crossOriginWrite(req: Request): boolean {
  if (READS.includes(req.method)) return false;
  const origin = req.headers.get("origin");
  if (origin !== null) return origin !== new URL(req.url).origin;
  const site = req.headers.get("sec-fetch-site");
  return site !== null && site !== "same-origin" && site !== "none";
}

export const sameOriginWrites: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (crossOriginWrite(c.req.raw)) {
    log.reject("cross_origin");
    return c.json({ error: "Invalid origin", code: "INVALID_ORIGIN" }, 403, { "cache-control": "no-store" });
  }
  await next();
};
