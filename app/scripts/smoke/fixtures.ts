/**
 * Shared by the smoke server and specs: ports, throwaway accounts and the config each mode runs with. The accounts are rows in the
 * server's database (src/test/seed-people.ts, seeded by serve.ts); the dev header only picks which of them a local request is.
 */
export const PORT = Number(process.env.SMOKE_PORT ?? 8788);
export const LOCAL_URL = `http://127.0.0.1:${PORT}`;
export const GATED_URL = `http://127.0.0.1:${PORT + 1}`;

export const TRAVELER = "alex@example.com";
export const TRAVELER_2 = "blair@example.com";
export const FAMILY = "mum@example.com";
/** A real account that is on no trip. Local mode's default identity, so a request naming nobody is refused like an outsider. */
export const OUTSIDER = "outsider@example.com";

export function smokeVars(mode: "local" | "gated") {
  // "gated" is a deployment's shape: a cookie domain and a secret, so no development shortcut is open. The dev identity is set
  // too, on purpose: it must be ignored (the specs check). "local" is this machine: the shortcuts are open.
  const deployment = mode === "gated" ? { COOKIE_DOMAIN: "smoke.example.test", BETTER_AUTH_SECRET: "smoke-only-fake-secret-0123456789abcdef" } : {};
  // Local mode also names a portal host (a browser resolves *.localhost to this machine): scripts/smoke/portal.spec.ts.
  const portal = mode === "local" ? { PORTAL_HOST: "portal.localhost" } : {};
  return { ...deployment, ...portal, DEV_USER_EMAIL: mode === "gated" ? TRAVELER : OUTSIDER, TRIAGE_TOKEN: "smoke-triage-token" };
}

/** Local mode only. Browser pages use a `dev_user` cookie instead (see the shell test). */
export const asUser = (email: string) => ({ headers: { "x-dev-user": email } });
