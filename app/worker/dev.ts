/**
 * The one place that decides whether a request may use the local-development shortcuts: the `x-dev-user` header, the
 * `dev_user` cookie, the default dev identity, captured mail and the route that reads it (`/api/dev/mail`).
 *
 * All three must hold, and none of them can be set by whoever sends the request:
 *   1. `DEV_USER_EMAIL` is set. Nothing in wrangler.jsonc sets it; only a developer's `.dev.vars` (and the test servers'
 *      generated config) does. A test (worker/dev.test.ts) reads wrangler.jsonc and fails if it ever appears there.
 *   2. `COOKIE_DOMAIN` is NOT set. A deployment that shares its sign-in across a parent domain is a real deployment.
 *   3. The hostname the request arrived on is this machine or a reserved test name: `localhost`, `127.0.0.1`, `[::1]`,
 *      `*.localhost`, `*.test`. The Worker only runs a request for a hostname in the trips index (or the portal host),
 *      and an operator would have to attach a `.test` name (which cannot exist on the public internet) to reach this.
 * So a production deployment is closed to it three ways: no variable, a cookie domain, and a public hostname.
 */
import { isLocalHostname } from "../src/shared/local-host";
import type { Env } from "./env";

/** `localhost`, loopback addresses, `*.localhost` and the reserved `.test` top-level domain (src/shared/local-host.ts). */
export { isLocalHostname };

/** Whether this request may use the development shortcuts (see the file comment). */
export const devAllowed = (env: Pick<Env, "DEV_USER_EMAIL" | "COOKIE_DOMAIN">, url: URL): boolean =>
  Boolean(env.DEV_USER_EMAIL?.trim()) && !env.COOKIE_DOMAIN?.trim() && isLocalHostname(url.hostname);

/**
 * Whether the developer panel's routes and its chosen day are on (worker/dev-routes.ts): the development shortcuts above AND `DEV_PANEL=1`,
 * which only `npm run preview:local` sets. A deployed Worker is closed to it however the panel is switched.
 */
export const devPanelAllowed = (env: Pick<Env, "DEV_USER_EMAIL" | "COOKIE_DOMAIN" | "DEV_PANEL">, url: URL): boolean => devAllowed(env, url) && env.DEV_PANEL?.trim() === "1";

/** Whether calls that leave the Worker are switched off (`DEV_NO_OUTBOUND=1`): only where the developer panel is, so a deployed Worker can never have them off. */
export const devOutboundOff = (env: Pick<Env, "DEV_USER_EMAIL" | "COOKIE_DOMAIN" | "DEV_PANEL" | "DEV_NO_OUTBOUND">, url: URL): boolean => devPanelAllowed(env, url) && env.DEV_NO_OUTBOUND?.trim() === "1";
