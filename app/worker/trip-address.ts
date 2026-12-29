/**
 * A trip's address (roadmap 4.1; the Cloudflare half is 4.4): the label a person chooses, the domain it sits under, the labels nobody
 * may choose, and the one seam through which a hostname is attached to the Worker.
 *
 * Nothing here is a domain: the parent comes from the deployment's own settings (COOKIE_DOMAIN, else the portal's hostname minus
 * its first label), so a different deployment gets different addresses without a code change.
 *
 * Nothing here calls Cloudflare (decision 2026-12-04): a hostname is attached by hand in the dashboard, and the attacher of a
 * deployment only CONFIRMS that it has been (worker/address-proof.ts). docs/hosting/trip-addresses.md is the runbook.
 */
import { addressProblem, normalLabel, type AddressCheck } from "../src/shared/trip-setup";
import { normalHostname } from "../src/shared/trip-record";
import { isLocalHostname } from "./dev";
import { confirmingAttacher } from "./address-proof";
import type { Env } from "./env";

/** What the deployment's address settings are read from. */
export type AddressEnv = Pick<Env, "COOKIE_DOMAIN" | "PORTAL_HOST" | "APP_URL" | "HELP_URL" | "SIGN_IN_FROM" | "BOOKINGS_EMAIL" | "RESERVED_LABELS" | "DB">;

/**
 * The domain new trips are put under: the session cookie's domain when the deployment has one, else the portal's hostname without
 * its first label. null when neither is set (a deployment with no portal cannot create trips).
 */
export function parentDomain(env: Pick<Env, "COOKIE_DOMAIN" | "PORTAL_HOST">): string | null {
  const cookie = env.COOKIE_DOMAIN?.trim().replace(/^\./, "").toLowerCase();
  if (cookie) return normalHostname(cookie);
  const portal = env.PORTAL_HOST?.trim().toLowerCase();
  if (!portal) return null;
  const rest = portal.split(".").slice(1).join(".");
  return rest ? normalHostname(rest) : null;
}

/** `<label>.<parent>`: the hostname a chosen label would have. null when the deployment has no parent domain. */
export function hostnameFor(env: Pick<Env, "COOKIE_DOMAIN" | "PORTAL_HOST">, label: string): string | null {
  const parent = parentDomain(env);
  return parent ? `${normalLabel(label)}.${parent}` : null;
}

/**
 * Labels nobody may choose for a trip, whatever the deployment: names a person would expect to be the platform's or a mail or web
 * service of the deployment's domain, and the words a booking address and a sign-in page use.
 */
export const RESERVED_LABELS: readonly string[] = [
  "www", "api", "auth", "mail", "email", "admin", "administrator", "root", "booking", "bookings", "book", "reservations", "inbox", "smtp", "imap", "pop", "mx",
  "ns", "ns1", "ns2", "ftp", "cdn", "assets", "static", "files", "img", "images", "app", "apps", "portal", "travelisto", "dashboard", "login", "signin", "sign-in", "signup",
  "account", "accounts", "billing", "status", "help", "support", "docs", "blog", "dev", "staging", "stage", "test", "preview", "demo", "localhost", "webmaster", "postmaster", "abuse", "security", "noreply", "no-reply",
];

/** The first label of a host or address that sits under `parent` ("mail.example.test" under "example.test" is "mail"). */
function firstLabelUnder(host: string | null | undefined, parent: string): string | null {
  const h = host?.trim().toLowerCase().replace(/^.*@/, "").replace(/[>\s].*$/, "").replace(/^\./, "");
  if (!h || !h.endsWith(`.${parent}`)) return null;
  return h.slice(0, h.length - parent.length - 1).split(".")[0] || null;
}

/** The host part of a URL setting, or null. */
const hostOfUrl = (u: string | undefined): string | null => {
  try {
    return u?.trim() ? new URL(u.trim()).hostname : null;
  } catch {
    return null;
  }
};

/** The mail domain of "Name <a@mail.example.test>" or "a@mail.example.test". */
const hostOfAddress = (a: string | undefined): string | null => a?.match(/@([^>\s]+)/)?.[1] ?? null;

/**
 * The labels the operator lists in the optional RESERVED_LABELS setting: every hostname already in use on the zone that is not an engine trip
 * (the live trip apps), so nobody can choose it. Comma or space separated; an entry is a label ("some-app") or a full hostname under
 * the parent domain ("some-app.example.test"). What is not a valid label is dropped; names stay out of git because the setting is a secret.
 */
function configuredReservedLabels(raw: string | undefined, parent: string | null): string[] {
  const out = new Set<string>();
  for (const entry of (raw ?? "").toLowerCase().split(/[\s,;]+/)) {
    let label = entry.trim().replace(/\.$/, "");
    if (parent && label.endsWith(`.${parent}`)) label = label.slice(0, -parent.length - 1);
    if (/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) out.add(label);
  }
  return [...out];
}

/**
 * Every label that is taken by the deployment itself: the fixed list plus the first label of each name the deployment's settings
 * give (the portal, the app address, the help page, the sign-in mail domain, the booking mail domain) that sits under the parent, plus
 * the optional RESERVED_LABELS setting.
 */
export function reservedLabels(env: AddressEnv): Set<string> {
  const out = new Set<string>(RESERVED_LABELS);
  const parent = parentDomain(env);
  for (const label of configuredReservedLabels(env.RESERVED_LABELS, parent)) out.add(label);
  if (!parent) return out;
  for (const host of [env.PORTAL_HOST, hostOfUrl(env.APP_URL), hostOfUrl(env.HELP_URL), hostOfAddress(env.SIGN_IN_FROM), hostOfAddress(env.BOOKINGS_EMAIL)]) {
    const label = firstLabelUnder(host, parent);
    if (label) out.add(label);
  }
  return out;
}

/**
 * Is this label free to give a trip? "invalid" (how it is written), "reserved" (the deployment's), "taken" (a trip has the hostname),
 * else "free". The answer to "taken" names nothing about the trip that holds it.
 */
export async function addressStatus(env: AddressEnv, raw: string): Promise<AddressCheck> {
  const label = normalLabel(raw);
  const problem = addressProblem(label);
  if (problem) return { status: "invalid", problem };
  const hostname = hostnameFor(env, label);
  if (!hostname) return { status: "invalid", problem: "characters" };
  if (reservedLabels(env).has(label)) return { status: "reserved" };
  const row = await env.DB.prepare("SELECT 1 AS n FROM trips WHERE hostname=?").bind(hostname).first();
  return row ? { status: "taken" } : { status: "free", hostname };
}

// ---------- attaching the hostname ----------
/**
 * Makes a hostname reach this Worker. `attach` is safe to call again for a hostname it already attached (a retry after a failure
 * must not fail because it half-worked). An `error` is a code, never text from a remote service.
 */
export interface HostnameAttacher {
  attach(hostname: string): Promise<{ ok: true } | { error: "not_configured" | "refused" | "unavailable" }>;
}

let override: HostnameAttacher | null = null;
/** Tests (and nothing else) swap the attacher; `null` puts the deployment's own back. */
export function useHostnameAttacher(a: HostnameAttacher | null): void {
  override = a;
}
/**
 * The attacher this deployment uses: a local hostname needs nothing; any other is CONFIRMED (worker/address-proof.ts): it must already
 * reach this engine and serve that trip. Nothing is attached from here.
 */
export const hostnameAttacher = (env: Pick<Env, "DB" | "BETTER_AUTH_SECRET" | "DEV_USER_EMAIL" | "COOKIE_DOMAIN">): HostnameAttacher => {
  if (override) return override;
  const confirming = confirmingAttacher(env);
  return { attach: async (hostname) => (isLocalHostname(hostname) ? { ok: true } : confirming.attach(hostname)) };
};
