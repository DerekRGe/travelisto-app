/**
 * How a trip's look reaches the page, per request (roadmap 1.4; the approach proven by trials/0.3-theme-per-request).
 *
 * One build serves every trip. The built index.html is a trip-neutral shell; for each page request the Worker
 * fills it in from the trip it belongs to (worker/trip-context.ts):
 *   - a `<style nonce>` with the theme's colours and fonts as CSS custom properties (light, and dark under
 *     `[data-theme="dark"]`), written after the built stylesheet so it wins,
 *   - the `<title>`, the browser-bar colour, the home-screen name, the icon and manifest links,
 *   - the trip's storage key for light/dark mode, and what the app needs of the theme as a JSON data block (the drawing, seal letters and browser-bar colours: src/lib/trip-theme.ts),
 *   - this response's nonce on every script and style, and the CSP that names it (worker/headers.ts).
 * The page is `private, no-store`: it differs per hostname and carries a nonce, so no cache may keep or share it.
 * The service worker keeps its own copy for offline starts (vite.config.ts), headers included.
 *
 * The shell is edited as text, not with HTMLRewriter: the shell is a 2 kB file we control, the Worker tests run in Node
 * where HTMLRewriter does not exist, and every edit below is a plain, tested replacement. Every theme value reached
 * the schema first (src/shared/theme.ts), so what is written into the <style> is hex, font stacks and ids from fixed
 * lists; trip text (the name) is HTML-escaped. A look's own artwork (roadmap 5.17) is bounded numbers and path data only
 * (src/shared/theme-art.ts): its backdrop reaches the <style> as a percent-encoded `data:` image, its drawing the data block.
 *
 * Also here: the trip's web manifest, its SVG and PNG icons: the seal tile drawn from the look, or the trip's own image once its owner
 * chose one (roadmap 5.13, worker/trip-icon.ts).
 */
import { logoSvg } from "../src/shared/brand-art";
import { safeDecode } from "../src/shared/safe-decode";
import { pageTheme, resolveRoles, themeColors, themeCss, themeVersion, type Theme } from "../src/shared/theme";
import { appCsp, LOCKED_CSP, newNonce, NONCE_PLACEHOLDER } from "./headers";
import type { IconSize } from "../src/shared/trip-icon";
import type { FilesEnv } from "./files";
import { type IconKind, pngIcon } from "./png-icon";
import type { TripContext } from "./trip-context";
import { storedIconPng } from "./trip-icon";

const escHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
/** JSON for a <script> data block: `<` and the line separators can never end the block or the string. */
const jsonForScript = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

const icon = (path: string, v: string) => `${path}?v=${v}`;

/**
 * The `?v=` on every icon URL: the theme's version, and the trip's own icon's id when it has one (roadmap 5.13), so a new look or a new
 * icon is a new URL and the day-long cache never shows an old one. A trip without an icon keeps exactly the URLs it had.
 */
export const iconVersion = (trip: Pick<TripContext, "theme" | "icon">) => (trip.icon ? `${themeVersion(trip.theme)}.${trip.icon.id}` : themeVersion(trip.theme));

/** The shell with this trip's theme, name, icons and nonce filled in. */
export function renderShell(html: string, trip: TripContext, nonce: string): string {
  const { theme, settings } = trip;
  const v = iconVersion(trip);
  const colors = themeColors(theme);
  // Replacements by function, so nothing in a trip's text can act as a `$1` pattern.
  const put = (s: string, re: RegExp, to: string) => s.replace(re, () => to);
  let out = html;
  out = put(out, /<title>[\s\S]*?<\/title>/, `<title>${escHtml(settings.shortName)}</title>`);
  out = put(out, /<meta name="theme-color"[^>]*>/, `<meta name="theme-color" content="${colors.light}" data-dark="${colors.dark}" />`);
  out = put(out, /<meta name="apple-mobile-web-app-title"[^>]*>/, `<meta name="apple-mobile-web-app-title" content="${escHtml(settings.shortName)}" />`);
  // With its own image (roadmap 5.13) the page's icon is the 192 px PNG; without, the SVG seal tile.
  out = trip.icon
    ? put(out, /<link rel="icon" href="\/icons\/icon\.svg"[^>]*>/, `<link rel="icon" href="${icon("/icons/icon-192.png", v)}" type="image/png" />`)
    : put(out, /href="\/icons\/icon\.svg"/, `href="${icon("/icons/icon.svg", v)}"`);
  out = put(out, /href="\/icons\/apple-touch-icon\.png"/, `href="${icon("/icons/apple-touch-icon.png", v)}"`);
  out = out.replace(/<html\b([^>]*)>/, (_m, rest) => `<html${rest} data-theme-key="${settings.storagePrefix}:theme">`);
  out = out.replace(/(<script\b[^>]*\bid="trip-theme"[^>]*>)[\s\S]*?(<\/script>)/, (_m, open, close) => `${open}${jsonForScript({ ...pageTheme(theme), ...(trip.icon ? { icon: v } : {}) })}${close}`);
  // Nonce: the placeholder Vite wrote, then any inline script or style it did not (the file's own).
  out = out.replaceAll(NONCE_PLACEHOLDER, nonce);
  out = out.replace(/<(script|style)\b((?:(?!\bnonce=)[^>])*)>/g, (_m, name, rest) => `<${name} nonce="${nonce}"${rest}>`);
  return out.replace("</head>", () => `<style nonce="${nonce}">${themeCss(theme)}</style></head>`);
}

/**
 * The themed shell as a response. `csp: false` is for Vite dev, whose injected inline scripts the policy would block
 * (worker/headers.ts); a built app always sends it.
 */
export async function themedShell(shell: Response, trip: TripContext, opts: { csp: boolean }): Promise<Response> {
  const nonce = newNonce();
  const body = renderShell(await shell.text(), trip, nonce);
  const headers = new Headers({ "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store" });
  if (opts.csp) headers.set("content-security-policy", appCsp(nonce));
  return new Response(body, { status: 200, headers });
}

// ---------- manifest and icons ----------

/** The colours an icon is drawn in: the accent fill, and the colour printed on it. */
function iconColours(theme: Theme) {
  const roles = resolveRoles(theme, "light");
  return { tile: roles["accent-fill"], glyph: roles["on-accent"] };
}

/** The trip's installable-app manifest. Names come from the trip's settings, colours and icons from its theme. */
export function manifestFor(trip: TripContext) {
  const v = iconVersion(trip);
  const { light } = themeColors(trip.theme);
  const png = (name: string, sizes: string, purpose?: string) => ({ src: icon(`/icons/${name}`, v), sizes, type: "image/png", ...(purpose ? { purpose } : {}) });
  return {
    name: trip.settings.name,
    short_name: trip.settings.shortName,
    description: "Plan and follow a trip together.",
    lang: "en",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: light,
    theme_color: trip.theme.light.accent,
    // Share a link or pictures into the app from Instagram, TikTok or Photos; public/sw-share.js catches the POST
    // and the /share page takes over (pages/SharePage.tsx).
    share_target: {
      action: "/share",
      method: "POST",
      enctype: "multipart/form-data",
      params: { title: "title", text: "text", url: "url", files: [{ name: "media", accept: ["image/*"] }] },
    },
    shortcuts: [
      { name: "Add an idea", short_name: "Idea", url: "/backlog", icons: [png("icon-192.png", "192x192")] },
      { name: "Add a spend", short_name: "Spend", url: "/spend", icons: [png("icon-192.png", "192x192")] },
      { name: "Today", short_name: "Today", url: "/?from=shortcut", icons: [png("icon-192.png", "192x192")] },
    ],
    icons: [
      png("icon-192.png", "192x192"),
      png("icon-512.png", "512x512"),
      png("icon-maskable-512.png", "512x512", "maskable"),
      // The SVG is the seal tile: a trip with its own image lists only the PNGs, which are that image.
      ...(trip.icon ? [] : [{ src: icon("/icons/icon.svg", v), sizes: "any", type: "image/svg+xml" }]),
    ],
  };
}

/** The trip's icon as SVG: a rounded tile in the accent colour with the seal letters, or its drawing's mark (built-in or the look's own). */
export function iconSvg(theme: Theme): string {
  const c = iconColours(theme);
  return logoSvg({ seal: theme.seal, hero: theme.hero, own: theme.art?.hero, glyph: c.glyph, tile: c.tile }).replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"');
}

/**
 * Everything the static-site gate lets through (worker/assets.ts): the trip's own files, the themed page for every
 * route of the single-page app, and any other built file untouched. `dev`: Vite dev server (no page CSP).
 */
export async function serveStatic(req: Request, env: { ASSETS: Fetcher } & FilesEnv, trip: TripContext, dev: boolean): Promise<Response> {
  const url = new URL(req.url);
  if (req.method !== "GET" && req.method !== "HEAD") return env.ASSETS.fetch(req);
  const own = await themeAsset(url, trip, env);
  if (own) return own;
  // A page route (no file extension, or an address that is not valid text, which the router answers with its not-found
  // page): ask for the shell with none of the browser's validators, so the answer is always the whole page to rewrite,
  // never a 304.
  const malformed = safeDecode(url.pathname) === null;
  const isPage = malformed || !/\.[a-z0-9]+$/i.test(url.pathname);
  const res = await env.ASSETS.fetch(isPage ? new Request(new URL(malformed ? "/" : url.pathname, url), { method: "GET" }) : req);
  return res.ok && (res.headers.get("content-type") ?? "").toLowerCase().includes("text/html") ? themedShell(res, trip, { csp: !dev }) : res;
}

const ICON_CACHE = "public, max-age=86400";
const bytes = (b: Uint8Array, type: string) => new Response(b as BodyInit, { headers: { "content-type": type, "cache-control": ICON_CACHE } });

/**
 * One PNG icon: the trip's own image at that size when it has one (roadmap 5.13; the maskable icon is its 512 image, which keeps its
 * subject inside the safe area), else the drawn tile. An image its files no longer hold falls back to the tile, never a 500.
 */
async function pngOf(trip: TripContext, env: FilesEnv, size: IconSize, kind: IconKind): Promise<Response> {
  const stored = await storedIconPng(env, trip, size);
  if (stored) return new Response(stored, { headers: { "content-type": "image/png", "cache-control": ICON_CACHE, "x-content-type-options": "nosniff" } });
  return bytes(await pngIcon(size, kind, iconColours(trip.theme)), "image/png");
}

/**
 * The per-trip files: /manifest.webmanifest and /icons/*. Null for any other path. Icon URLs carry `?v=<theme version>` (and the
 * icon's id, `iconVersion`), so a changed theme or icon is a new URL and the day-long cache never shows an old icon.
 */
export async function themeAsset(url: URL, trip: TripContext, env: FilesEnv = {}): Promise<Response | null> {
  switch (url.pathname) {
    case "/manifest.webmanifest":
      return new Response(JSON.stringify(manifestFor(trip)), { headers: { "content-type": "application/manifest+json", "cache-control": "private, no-cache" } });
    case "/icons/icon.svg":
      return new Response(iconSvg(trip.theme), { headers: { "content-type": "image/svg+xml", "cache-control": ICON_CACHE, "content-security-policy": LOCKED_CSP } });
    case "/icons/icon-192.png":
      return pngOf(trip, env, 192, "any");
    case "/icons/icon-512.png":
      return pngOf(trip, env, 512, "any");
    case "/icons/icon-maskable-512.png":
      return pngOf(trip, env, 512, "maskable");
    case "/icons/apple-touch-icon.png":
      return pngOf(trip, env, 180, "maskable");
    default:
      return null;
  }
}
