/**
 * The portal (roadmap 2.5): what the signed-in account's own list of trips and invitations is made of, and the page that shows it.
 *
 * The portal host is not a trip (worker/index.ts). Its page is the portal app, a second HTML entry of the one build
 * (`portal.html`, src/portal/): it never loads the trip app, `src/boot.ts` or a trip's settings, and registers no service worker.
 * The Worker fills the shell in the same way as a trip's (a nonce on every tag, the neutral theme, the language) and sends
 * a policy of its own (worker/headers.ts `portalCsp`).
 *
 * What a person is sent: their own memberships (with each trip's name, dates and a small summary of its look), and the pending
 * invitations to their own address. Never a trip they are not on, and never a trip's settings or theme in full.
 */
import type { Lang } from "../src/shared/api";
import { logoSvg } from "../src/shared/brand-art";
import type { AdminTrip, GalleryLook, PortalInvitation, PortalLook, PortalLookMode, PortalTripCard } from "../src/shared/portal";
import { parseTheme, resolveRoles, themeCss, type Theme } from "../src/shared/theme";
import { NEUTRAL_THEME, PORTAL_THEME } from "../src/shared/theme-presets";
import { acceptInvitationById, forgetRoster, grantsOf, membershipsOf, normalizeEmail, pendingInvitationsForEmail } from "./accounts";
import { acceptFenced, tripUrl } from "./account-routes";
import { identityOf } from "./auth";
import type { App, Ctx, Env } from "./env";
import { log } from "./log";
import { passportOnJoin } from "./trip-profile";
import { newNonce, NONCE_PLACEHOLDER, portalCsp } from "./headers";

const noStore = { "cache-control": "no-store" } as const;

/** A trip's name, short name and dates from its settings JSON, without trusting the row to still parse. */
function summaryOf(id: string, settingsJson: string): { name: string; shortName: string; dates: { start: string; end: string } | null } {
  try {
    const s = JSON.parse(settingsJson) as { name?: unknown; shortName?: unknown; dates?: { start?: unknown; end?: unknown } };
    const name = typeof s.name === "string" && s.name ? s.name : id;
    const iso = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
    const start = iso(s.dates?.start);
    const end = iso(s.dates?.end);
    return { name, shortName: typeof s.shortName === "string" && s.shortName ? s.shortName : name, dates: start && end ? { start, end } : null };
  } catch {
    return { name: id, shortName: id, dates: null };
  }
}

const lookMode = (theme: Theme, mode: "light" | "dark"): PortalLookMode => {
  const r = resolveRoles(theme, mode);
  return { tile: r["accent-fill"]!, glyph: r["on-accent"]!, paper: r.paper!, ink: r.ink!, accent: r["accent-text"] ?? r.accent! };
};

/** A trip's card look: the colours of each mode and the seal, from the trip's checked theme (the neutral one when it has none or it no longer parses). */
export function lookOf(themeJson: string | null): PortalLook {
  let theme = NEUTRAL_THEME;
  if (themeJson) {
    try {
      theme = parseTheme(JSON.parse(themeJson));
    } catch {
      theme = NEUTRAL_THEME;
    }
  }
  return lookOfTheme(theme);
}

/** The card look of a checked theme (the setup form's gallery cards use it too). */
export function lookOfTheme(theme: Theme): PortalLook {
  const mark = theme.hero === "own" ? theme.art?.hero?.mark : undefined;
  return { ...(theme.seal ? { seal: theme.seal } : {}), hero: theme.hero, ...(mark ? { mark } : {}), light: lookMode(theme, "light"), dark: lookMode(theme, "dark") };
}

/** A gallery entry as the picker is sent it: the card summary and the whole look. `userId`: whose entries are marked mine. */
export function galleryLookOf(t: { id: string; name: string; theme: Theme; createdBy: string | null }, userId: string): GalleryLook {
  return { id: t.id, name: t.name, look: lookOfTheme(t.theme), theme: t.theme, builtIn: t.createdBy === null, mine: t.createdBy === userId };
}

async function signedIn(c: Ctx) {
  const id = await identityOf(c.env, c.req.raw);
  if (!id) {
    log.reject("no_identity");
    return null;
  }
  return id.user;
}

/** The signed-in account's own trips and grants, and nothing about any other trip. */
export async function portalTrips(c: Ctx): Promise<Response> {
  const user = await signedIn(c);
  if (!user) return c.json({ error: "Unauthorized" }, 401, noStore);
  const rows = await membershipsOf(c.env, user.id);
  const trips: PortalTripCard[] = rows.map((r) => ({
    id: r.trip_id,
    hostname: r.hostname,
    ...summaryOf(r.trip_id, r.settings),
    role: r.role,
    status: r.status,
    url: tripUrl(c.req.raw, r.hostname),
    look: lookOf(r.theme),
  }));
  const grants = (await grantsOf(c.env, user.id)).map((g) => ({ grant: g.grant, max_trips: g.max_trips }));
  return c.json({ email: user.email, trips, grants }, 200, noStore);
}

/** Routes on every hostname, ahead of the membership gate (registered from worker/account-routes.ts). */
export function registerPortalRoutes(app: App) {
  app.get("/portal/trips", (c) => portalTrips(c));

  app.get("/portal/invitations", async (c) => {
    const user = await signedIn(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401, noStore);
    const rows = await pendingInvitationsForEmail(c.env, user.email);
    const invitations: PortalInvitation[] = rows.map((r) => ({ id: r.id, trip_name: summaryOf(r.trip_id, r.settings).name, role: r.role, invited_by: r.inviter, expires_at: r.expires_at }));
    return c.json({ invitations }, 200, noStore);
  });

  // Accept from the portal: the signed-in address is the one invited, so no token is needed. The answer says where the trip is.
  app.post("/portal/invitations/:id/accept", async (c) => {
    const user = await signedIn(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401, noStore);
    const id = c.req.param("id")!;
    // Fenced (Q.17 R-d): a trip whose delete is open cannot be joined; an archived one can, without its database being written.
    const invited = await c.env.DB.prepare("SELECT trip_id FROM invitations WHERE id=? AND email=?").bind(id, normalizeEmail(user.email)).first<{ trip_id: string }>();
    const r = await acceptFenced(c, invited?.trip_id, () => acceptInvitationById(c.env, id, user));
    if (r instanceof Response) return r;
    if (!r.ok) {
      log.info("auth.invitation", { action: "refused" }, { outcome: "rejected" });
      if (r.reason === "name_taken") return c.json({ error: "That name is already taken on this trip. Ask for a new invitation.", code: "name_taken" }, 409, noStore);
      return c.json({ error: "This invitation can't be used", code: "invitation_unusable" }, 410, noStore);
    }
    forgetRoster();
    log.info("auth.invitation", { action: "accepted" });
    if (r.open) await passportOnJoin(c.env, r.tripId, r.displayName, user.id);
    const row = (await membershipsOf(c.env, user.id)).find((m) => m.trip_id === r.tripId);
    return c.json({ ok: true, role: r.role, url: row ? tripUrl(c.req.raw, row.hostname) : null }, 200, noStore);
  });
}

/** The operator's read-only list of trips (GET /api/admin/trips): who is on each and when it was last backed up. Nothing here changes a trip. */
export async function adminTrips(env: Env): Promise<AdminTrip[]> {
  const { results } = await env.DB.prepare(
    "SELECT t.id AS id, t.hostname AS hostname, t.settings AS settings, t.last_backup_at AS last_backup_at, t.status AS status, t.created_at AS created_at, t.address_note AS address_note, (SELECT COUNT(*) FROM trip_members m WHERE m.trip_id=t.id AND m.left_at IS NULL) AS members FROM trips t ORDER BY t.created_at, t.id",
  ).all<{ id: string; hostname: string; settings: string; last_backup_at: string | null; status: "live" | "pending_address"; created_at: string; address_note: string | null; members: number }>();
  return results.map((r) => ({ id: r.id, hostname: r.hostname, name: summaryOf(r.id, r.settings).name, members: r.members, last_backup_at: r.last_backup_at, status: r.status, created_at: r.created_at, address_note: r.address_note }));
}

// ---------- the page ----------

/** The addresses the portal app answers at; every other path on the portal host is a 404. Client-side routes of src/portal/. */
const PORTAL_PAGES = new Set(["/", "/admin", "/admin/trips", "/admin/people", "/admin/looks", "/admin/catalogue", "/new", "/help"]);
/** A trip's admin page (roadmap U.5a): `/admin/trips/<trip id>`. */
const ADMIN_TRIP_PAGE = /^\/admin\/trips\/[a-z0-9][a-z0-9-]{0,62}$/;
/** Is this a page of the portal app (after the trailing slash is dropped)? */
export const isPortalPage = (page: string) => PORTAL_PAGES.has(page) || ADMIN_TRIP_PAGE.test(page);
/** Where the help page is, from any address of the engine (the portal's address and /help); null when the engine has no portal address (roadmap U.6). */
export const helpUrlFor = (req: Request, env: Pick<Env, "PORTAL_HOST">): string | null => (env.PORTAL_HOST?.trim() ? tripUrl(req, env.PORTAL_HOST.trim(), "/help") : null);
/** Pages anyone may open without signing in (roadmap U.6): the help page, for someone whose code has not come. */
export const PORTAL_PUBLIC_PAGES: ReadonlySet<string> = new Set(["/help"]);
/** Built files the portal page loads: the app's script, style and fonts, and the backdrop patterns the theme picker's preview draws (public, they hold nothing about a person or a trip). */
export const isPortalAsset = (path: string) => path.startsWith("/assets/") || path.startsWith("/motifs/");

/**
 * What Vite's dev server answers on the portal's address in local development: its own modules (/@vite/client, /@react-refresh,
 * /@id/…, /@fs/…), the source (/src/…), dependencies (/node_modules/…) and any file. Anything else that is not a portal page is the
 * portal's "no page here", as in a deployment (a page-like address must not fall through to the trip app's shell).
 */
export const isDevModulePath = (path: string) => /^\/(?:@|src\/|node_modules\/)/.test(path) || /\.[a-z0-9]+$/i.test(path);

/** The portal shell for one response: Travelisto's own theme, the language, a nonce on every tag, and no service worker. */
export function renderPortalShell(html: string, lang: Lang, nonce: string): string {
  const put = (s: string, re: RegExp, to: string) => s.replace(re, () => to);
  let out = html;
  out = out.replace(/<html\b([^>]*?)\blang="[^"]*"/, (_m, before: string) => `<html${before}lang="${lang === "es-MX" ? "es-MX" : "en"}"`);
  // The build's own registration script (vite-plugin-pwa) is not wanted here: the portal has no service worker. Dropped as text; worker-src is 'none' as well.
  out = out.replace(/<script\b[^>]*\b(?:registerSW\.js|sw\.js)[^>]*>\s*<\/script>/g, "");
  out = out.replaceAll(NONCE_PLACEHOLDER, nonce);
  out = out.replace(/<(script|style)\b((?:(?!\bnonce=)[^>])*)>/g, (_m, name, rest) => `<${name} nonce="${nonce}"${rest}>`);
  return out.replace("</head>", () => `<style nonce="${nonce}">${themeCss(PORTAL_THEME)}</style></head>`);
}

/** Read the built portal.html; the asset host may answer a redirect to its pretty address (`/portal`), which is followed once. */
async function portalHtml(env: Pick<Env, "ASSETS">, url: URL): Promise<string | null> {
  let res = await env.ASSETS.fetch(new Request(new URL("/portal.html", url), { method: "GET", redirect: "manual" }));
  const next = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
  if (next) res = await env.ASSETS.fetch(new Request(new URL(next, url), { method: "GET", redirect: "manual" }));
  if (!res.ok || !(res.headers.get("content-type") ?? "").toLowerCase().includes("text/html")) return null;
  return res.text();
}

export async function portalShell(req: Request, env: Pick<Env, "ASSETS">, lang: Lang, dev: boolean): Promise<Response | null> {
  const html = await portalHtml(env, new URL(req.url));
  if (html === null) return null;
  const nonce = newNonce();
  const headers = new Headers({ "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store" });
  if (!dev) headers.set("content-security-policy", portalCsp(nonce));
  return new Response(renderPortalShell(html, lang, nonce), { status: 200, headers });
}

/** Travelisto's icon, for the portal's tab: its own, no trip's. */
export const portalIconSvg = () => logoSvg({ seal: "Tr", glyph: PORTAL_THEME.light.paper, tile: PORTAL_THEME.light.ink }).replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"');
