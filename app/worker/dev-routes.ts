/**
 * The local preview's developer panel, Worker side (roadmap O.2 and O.3). Everything here asks `devPanelAllowed` (worker/dev.ts: `devAllowed` and
 * `DEV_PANEL=1`) first and answers 404 where it says no: a deployed Worker has no `DEV_USER_EMAIL`, usually a `COOKIE_DOMAIN`, and a public
 * hostname, so it ignores the cookie and has none of these routes.
 *
 *   devClock               middleware: the `dev_today` cookie becomes the day the Worker thinks it is (src/shared/dev-clock.ts), or none
 *   GET /api/dev/state     what the panel shows: the chosen day, who is signed in, the sample accounts by the access the app's own rules give them,
 *                          and the trips the preview seeded (its trip switch)
 *   PUT /api/dev/today     { date } or { date: null }: sets or clears the cookie
 *   PUT /api/dev/user      { email } or { email: null }: sets or clears the `dev_user` cookie, the existing way a local request picks its account
 *   GET /api/dev/adopt     ?email=&to=: the same account on THIS host, then on to `to` (a path): the handoff to the portal, whose cookies are its own (see below)
 *   GET /api/dev/reset     clears that cookie and goes to the trip's front page: the way back from an account that is not a member (a page with no panel)
 *
 * The chosen day belongs to the request being served (its scope in worker/trip-context.ts, like the trip's settings): it is set at the start of
 * every request, and is none when the request may not use it. Overlapping requests never see each other's day.
 */
import type { MiddlewareHandler } from "hono";
import { z } from "zod";
import { DEV_TODAY_COOKIE, devToday, devTodayFromCookie, isCalendarDate } from "../src/shared/dev-clock";
import { ensureRoster, hasGrant, normalizeEmail, userOnByEmail, type TripRole } from "./accounts";
import { identityOf } from "./auth";
import { devOutboundOff, devPanelAllowed } from "./dev";
import { setOutboundOff } from "./log";
import type { App, AppEnv, Ctx, Env } from "./env";
import { err, parse } from "./http";
import { setRequestDevDay } from "./trip-context";

const noStore = { "cache-control": "no-store" } as const;
const allowed = (c: Ctx) => devPanelAllowed(c.env, new URL(c.req.url));
const MONTH = 60 * 60 * 24 * 30;

/** Per request: the chosen day when this request may use it, else the real day. */
export const devClock: MiddlewareHandler<AppEnv> = async (c, next) => {
  setRequestDevDay(allowed(c) ? devTodayFromCookie(c.req.header("cookie")) : null);
  setOutboundOff(devOutboundOff(c.env, new URL(c.req.url)));
  await next();
};

/** The `dev_user` cookie that signs a local request in as a seeded account (worker/auth.ts `devChoice`); no email clears it. */
const userCookie = (email: string | null) => `dev_user=${email === null ? "" : encodeURIComponent(email)}; Path=/; SameSite=Lax; Max-Age=${email === null ? 0 : MONTH}`;

/**
 * Cookies belong to a host, and the portal is another host from the trip (`portal.localhost` and `localhost`), so the account chosen in the bar
 * does not reach it. The page's link to the portal goes through here instead (src/lib/dev-tools.ts `portalHandoff`): the portal sets its own
 * `dev_user` cookie and carries on. On both hosts; 404 wherever the developer panel is off. `to` is a path on this host, never another address.
 */
export function registerDevAdoptRoute(app: App) {
  app.get("/dev/adopt", async (c) => {
    if (!allowed(c)) return c.json({ error: "Not found" }, 404, noStore);
    const raw = c.req.query("email") ?? "";
    if (raw !== "" && !(await userOnByEmail(c.env, raw))) return err(c, 400, "That account does not exist here");
    const to = c.req.query("to") ?? "/";
    c.header("set-cookie", userCookie(raw === "" ? null : normalizeEmail(raw)));
    c.header("cache-control", "no-store");
    return c.redirect(/^\/(?![/\\])/.test(to) ? to : "/", 302);
  });
}

const todayBody = z.object({ date: z.string().nullable() }).strict();
const userBody = z.object({ email: z.string().max(200).nullable() }).strict();

/** A sample account and what the app's own rules make of it on THIS trip: its role in the roster, and the platform grant from `account_grants`. */
export interface DevAccount {
  email: string;
  name: string;
  /** null: not on this trip. */
  role: TripRole | null;
  admin: boolean;
}

/** The order the panel lists them: by what the account can reach. */
const KIND_ORDER = ["owner", "traveler", "follower", "none+admin", "none"];

/**
 * The seeded accounts (the `seed-` ids `npm run db:local` makes), one for each kind of access, in the order of KIND_ORDER. Nothing here says what a
 * role may do: the role is the account's row in the trip's roster and the grant is its row in `account_grants`, and every route decides from those.
 */
export async function devAccounts(env: Env): Promise<DevAccount[]> {
  const rows = (
    await env.DB.prepare(`SELECT id, email, name FROM "user" u WHERE id LIKE 'seed-%' AND NOT EXISTS (SELECT 1 FROM account_disabled d WHERE d.user_id=u.id) ORDER BY id`).all<{ id: string; email: string; name: string }>()
  ).results;
  const roster = await ensureRoster(env);
  const byKind = new Map<string, DevAccount>();
  for (const r of rows) {
    const role = roster.byUser.get(r.id)?.role ?? null;
    const admin = await hasGrant(env, r.id, "platform.admin");
    const kind = role ?? (admin ? "none+admin" : "none");
    if (!byKind.has(kind)) byKind.set(kind, { email: r.email, name: r.name, role, admin });
  }
  return KIND_ORDER.flatMap((k) => byKind.get(k) ?? []);
}

/** Who this request is signed in as, by the rule every route uses (`identityOf`), unless the caller has just changed it. */
const signedInAs = async (c: Ctx, chosen?: string | null): Promise<string | null> => (chosen !== undefined ? chosen : ((await identityOf(c.env, c.req.raw))?.user.email ?? null));

/** A trip this machine serves, for the panel's trip switch: its name, its hostname, and whether this request is on it. */
export interface DevTrip {
  name: string;
  host: string;
  here: boolean;
}

/**
 * The trips the local preview seeded (`local-` ids, scripts/trip-seed.ts: the primary fixture trip and every other one, roadmap O.16f), at the
 * names a browser on this machine reaches (`localhost`, `*.localhost`), in the order of their ids. The primary trip's second address (127.0.0.1)
 * is left out: it is the same trip.
 */
export async function devTrips(env: Env, url: URL): Promise<DevTrip[]> {
  const rows = (await env.DB.prepare("SELECT id, hostname, settings FROM trips WHERE id LIKE 'local-%' ORDER BY id").all<{ id: string; hostname: string; settings: string }>()).results;
  return rows
    .filter((r) => r.hostname === "localhost" || r.hostname.endsWith(".localhost"))
    .map((r) => {
      let name = r.hostname;
      try {
        name = (JSON.parse(r.settings) as { name?: string }).name ?? name;
      } catch {
        // settings that do not parse: the hostname stands for the trip
      }
      return { name, host: r.hostname, here: r.hostname === url.hostname || (r.hostname === "localhost" && url.hostname === "127.0.0.1") };
    });
}

export const devState = async (c: Ctx, chosen?: string | null) => ({
  today: devToday(),
  as: await signedInAs(c, chosen),
  accounts: await devAccounts(c.env),
  trips: await devTrips(c.env, new URL(c.req.url)),
});

export function registerDevRoutes(app: App) {
  registerDevAdoptRoute(app);
  app.get("/dev/state", async (c) => (allowed(c) ? c.json(await devState(c), 200, noStore) : c.json({ error: "Not found" }, 404, noStore)));

  app.put("/dev/today", async (c) => {
    if (!allowed(c)) return c.json({ error: "Not found" }, 404, noStore);
    const [body, bad] = await parse(c, todayBody);
    if (bad) return bad;
    if (body.date !== null && !isCalendarDate(body.date)) return err(c, 400, "date must be a calendar date (YYYY-MM-DD) or null");
    setRequestDevDay(body.date);
    // Readable by the page too (not HttpOnly): it is a date, on this machine only.
    c.header("set-cookie", `${DEV_TODAY_COOKIE}=${body.date ?? ""}; Path=/; SameSite=Lax; Max-Age=${body.date === null ? 0 : MONTH}`);
    return c.json(await devState(c), 200, noStore);
  });

  // A page's way back (the "not on this trip" page, which has no panel on it): the default account again, then the trip's front page.
  app.get("/dev/reset", (c) => {
    if (!allowed(c)) return c.json({ error: "Not found" }, 404, noStore);
    c.header("set-cookie", "dev_user=; Path=/; SameSite=Lax; Max-Age=0");
    return c.redirect("/", 302);
  });

  // The existing local identity shortcut (worker/auth.ts `devChoice`): the `dev_user` cookie names a SEEDED account, and that account's own
  // membership and grants decide everything after. A cleared cookie goes back to the default account.
  app.put("/dev/user", async (c) => {
    if (!allowed(c)) return c.json({ error: "Not found" }, 404, noStore);
    const [body, bad] = await parse(c, userBody);
    if (bad) return bad;
    if (body.email !== null && !(await userOnByEmail(c.env, body.email))) return err(c, 400, "That account does not exist here");
    const email = body.email === null ? null : normalizeEmail(body.email);
    c.header("set-cookie", userCookie(email));
    const fallback = c.env.DEV_USER_EMAIL?.trim() ? normalizeEmail(c.env.DEV_USER_EMAIL) : null;
    return c.json(await devState(c, email ?? fallback), 200, noStore);
  });
}
