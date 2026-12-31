/**
 * Response security headers (F14). One policy for the built app, applied once in the worker's fetch handler.
 *
 * What the app shell really loads, and so what it may: scripts, styles, fonts and workers from this origin,
 * MapLibre's styles and tiles from OpenFreeMap, data: fonts (small font slices) and data:/blob: images (MapLibre's controls, journal
 * previews), and one embed, TikTok, that only loads when someone taps play.
 *
 * The page's own inline script (the light/dark bootstrap) and style (the trip's theme, written per request by
 * worker/theme-delivery.ts) are allowed by a NONCE, fresh for every response, never by a hash and never by
 * 'unsafe-inline'. `style-src-attr 'none'` and `script-src-attr 'none'` forbid markup attributes outright: React and
 * MapLibre set styles through the CSSOM (`el.style.x = …`), which CSP does not govern, and the app writes no
 * `style="…"` text. Nothing here allows arbitrary inline script or style, or eval.
 *
 * Only HTML, API and error responses get a CSP. Scripts must not: a CSP on sw.js would become the service
 * worker's own policy and stop it fetching tiles for offline maps. A response that already has a CSP
 * keeps it (tickets are `sandbox`, the sign-in pages carry their own nonce policy).
 */
import { isLocalHostname } from "../src/shared/local-host";

const MAP_TILES = "https://tiles.openfreemap.org";

/** The nonce placeholder vite.config.ts (`html.cspNonce`) writes on the tags Vite makes; the Worker swaps in the real one. */
export const NONCE_PLACEHOLDER = "__CSP_NONCE__";

/** 128 random bits, base64. Fresh for every response that carries a nonce policy. */
export function newNonce(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...b));
}

/** The app shell's policy for one response, whose inline script and style carry `nonce`. */
export function appCsp(nonce: string): string {
  return [
    "default-src 'none'",
    `script-src 'self' 'nonce-${nonce}'`,
    "script-src-attr 'none'",
    `style-src 'self' 'nonce-${nonce}'`,
    "style-src-attr 'none'",
    // Vite may inline the smallest font slices into the CSS as data: fonts.
    "font-src 'self' data:",
    "img-src 'self' data: blob:",
    `connect-src 'self' ${MAP_TILES}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "frame-src https://www.tiktok.com",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** Text and JSON answers (errors, the API): nothing in them should ever load or run. */
export const LOCKED_CSP = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/**
 * The sign-in, invitation, not-on-trip and portal pages (worker/sign-in-pages.ts): one nonce'd style, one nonce'd script, calls to this origin only.
 * `challenge` (`challengeOrigin`, the sign-in check is on: worker/turnstile.ts): Turnstile's script and its frame from that one address, as
 * Cloudflare's CSP reference asks (script-src and frame-src; connect-src only for pre-clearance, which is not used).
 */
export const signInPageCsp = (nonce: string, challenge?: string) =>
  `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'${challenge ? ` ${challenge}` : ""}; script-src-attr 'none'; style-src-attr 'none'; connect-src 'self'; img-src data:;${challenge ? ` frame-src ${challenge};` : ""} base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

/**
 * The portal page (worker/portal.ts): the portal app's own script and stylesheet from this origin, the nonce'd theme block, and calls
 * to this origin only. No service worker, no map tiles, no frames, no manifest.
 */
export const portalCsp = (nonce: string) =>
  `default-src 'none'; script-src 'self' 'nonce-${nonce}'; script-src-attr 'none'; style-src 'self' 'nonce-${nonce}'; style-src-attr 'none'; font-src 'self' data:; img-src 'self' data:; connect-src 'self'; worker-src 'none'; manifest-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

/**
 * Encrypted only, on every address but this machine's own (`localhost`, `*.test`: src/shared/local-host.ts). Over plain http someone on
 * the same network could answer in the app's place and collect a sign-in code.
 */
const encryptedOnly = (url: URL) => !isLocalHostname(url.hostname);
/** Half a year, for this hostname alone: no `includeSubDomains`, since other addresses under it may not be this app's. */
export const HSTS = "max-age=15552000";

/** The answer to a plain http request to a deployed address: a read goes to the same address over https, a write is refused (its body was already sent in the clear, so it is not silently sent again). Null: carry on. */
export function plainHttpAnswer(req: Request): Response | null {
  const url = new URL(req.url);
  if (url.protocol !== "http:" || !encryptedOnly(url)) return null;
  if (req.method !== "GET" && req.method !== "HEAD") return Response.json({ error: "Use https" }, { status: 403, headers: { "cache-control": "no-store" } });
  url.protocol = "https:";
  return new Response(null, { status: 301, headers: { location: url.toString(), "cache-control": "no-store" } });
}

/** Adds HSTS to an https answer of a deployed address (a browser ignores it over http). */
export function withHsts(req: Request, res: Response): Response {
  const url = new URL(req.url);
  if (url.protocol !== "https:" || !encryptedOnly(url)) return res;
  const out = new Response(res.body, res);
  out.headers.set("strict-transport-security", HSTS);
  return out;
}

const isHtml = (res: Response) => (res.headers.get("content-type") ?? "").toLowerCase().includes("text/html");

/**
 * `viteDev`: Vite's dev server injects inline scripts into the shell, so the shell's CSP is built-app only.
 * Everything else still applies in dev. An HTML response that reaches here with no CSP of its own (the themed shell
 * and the sign-in pages always have one) gets the locked policy, so a page that forgot its policy loads nothing.
 */
export function withSecurityHeaders(res: Response, path: string, viteDev = false): Response {
  const out = new Response(res.body, res);
  const h = out.headers;
  h.set("x-content-type-options", "nosniff");
  if (!h.has("referrer-policy")) h.set("referrer-policy", "same-origin");
  h.set("x-frame-options", "DENY");
  if (!h.has("content-security-policy")) {
    if (isHtml(res)) {
      if (!viteDev) h.set("content-security-policy", LOCKED_CSP);
    } else if (path.startsWith("/api/") || res.status >= 400) {
      h.set("content-security-policy", LOCKED_CSP);
    }
  }
  return out;
}

/**
 * The local preview's device frame (roadmap O.3): the page shows the app in a frame of its own address. Only where the developer panel is
 * on (worker/dev.ts `devPanelAllowed`), a page may be framed by its own origin; everywhere else it stays "none" and DENY.
 */
export function allowSameOriginFrame(res: Response): Response {
  const out = new Response(res.body, res);
  out.headers.set("x-frame-options", "SAMEORIGIN");
  const csp = out.headers.get("content-security-policy");
  if (csp) out.headers.set("content-security-policy", csp.replace("frame-ancestors 'none'", "frame-ancestors 'self'"));
  return out;
}
