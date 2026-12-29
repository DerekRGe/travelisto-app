/**
 * A trip's sources (decided 2026-12-10): the sites the trip's owners want searched for new places and events. Each is a public site or a
 * section of one (a city guide, a what's-on page, a listings magazine), an optional short label, and which Explore lists it is good for.
 * They are part of the trip's profile (`sources`, src/shared/trip-profile.ts), so only an owner changes them, every traveler can read
 * them, and the routine reads them with the rest of the profile. The order is the owner's: the routine reads them first to last.
 *
 *   normaliseSourceUrl("Example.org/eat/")   // { ok: true, url: "https://example.org/eat" }
 *   normaliseSourceUrl("http://10.0.0.1")    // { ok: false, code: "source_private" }
 *
 * Nothing here names a site: the engine has no list of its own.
 */
import { z } from "zod";

/** The Explore lists a source can feed: places to eat, things to do and events, shops, places to stay. */
export const SOURCE_KINDS = ["food", "things", "shops", "hotels"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];
/** What a new source is good for until the owner says otherwise: everything but places to stay. */
export const DEFAULT_SOURCE_KINDS: readonly SourceKind[] = ["food", "things", "shops"];
/** The most sources one trip keeps. */
export const SOURCES_MAX = 20;
export const SOURCE_URL_MAX = 300;
export const SOURCE_LABEL_MAX = 60;

/** The kind a plan item row has (`plan_items.kind`, src/shared/plan/source.ts ITEM_KIND), for each Explore list a source can feed. */
export const SOURCE_ITEM_KIND = { food: "restaurant", things: "experience", shops: "shop", hotels: "hotel" } as const satisfies Record<SourceKind, string>;
export type DiscoverItemKind = (typeof SOURCE_ITEM_KIND)[SourceKind];
export const DISCOVER_ITEM_KINDS = Object.values(SOURCE_ITEM_KIND) as readonly DiscoverItemKind[];
export const sourceKindOfItem = (kind: string): SourceKind | undefined => SOURCE_KINDS.find((k) => SOURCE_ITEM_KIND[k] === kind);

export type SourceUrlProblem = "required" | "too_long" | "source_url" | "source_https" | "source_credentials" | "source_private";

/** Names that never leave a network, or are kept for tests and documentation: not a public site. */
const PRIVATE_SUFFIXES = [".local", ".localhost", ".internal", ".intranet", ".lan", ".home", ".corp", ".private", ".home.arpa", ".onion", ".test", ".invalid"];
const isIpLiteral = (host: string) => host.startsWith("[") || /^\d+(\.\d+){0,3}$/.test(host) || /^0x[0-9a-f]+$/i.test(host);

/**
 * A site's address as it is stored: https, a lower-case public host name, no sign-in details, no port, no fragment, and no slash at the
 * end. A bare domain ("example.org") and an http address become https. Refused: any other scheme, an address with a user name or
 * password, an IP address, a single-label or local name, and anything that is not an address. The same address always gives the same
 * text, and a stored address normalises to itself.
 */
export function normaliseSourceUrl(raw: string): { ok: true; url: string } | { ok: false; code: SourceUrlProblem } {
  const text = raw.trim();
  if (!text) return { ok: false, code: "required" };
  if (text.length > SOURCE_URL_MAX) return { ok: false, code: "too_long" };
  if (/[\s<>"\\^`{|}\p{Cc}]/u.test(text)) return { ok: false, code: "source_url" };
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(text)?.[1]?.toLowerCase();
  // "example.org:8080/x" reads as a scheme to the pattern above: only a scheme followed by "//" or a known one counts.
  const hasScheme = Boolean(scheme) && (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) || ["mailto", "javascript", "data", "file", "tel", "blob"].includes(scheme!));
  if (hasScheme && scheme !== "https" && scheme !== "http") return { ok: false, code: "source_https" };
  let u: URL;
  try {
    u = new URL(hasScheme ? text : `https://${text}`);
  } catch {
    return { ok: false, code: "source_url" };
  }
  if (u.username || u.password) return { ok: false, code: "source_credentials" };
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return { ok: false, code: "source_url" };
  if (u.port) return { ok: false, code: "source_private" };
  if (isIpLiteral(host) || host === "localhost" || !host.includes(".") || PRIVATE_SUFFIXES.some((s) => host.endsWith(s))) return { ok: false, code: "source_private" };
  // A public name: labels of letters, digits and hyphens (an international name arrives here as punycode), ending in a top-level name.
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/.test(host)) return { ok: false, code: "source_url" };
  const path = u.pathname.replace(/\/+$/, "");
  const url = `https://${host}${path}${u.search}`;
  return url.length > SOURCE_URL_MAX ? { ok: false, code: "too_long" } : { ok: true, url };
}

/** What a source is shown as: its label, else its host and the section's path. */
export function sourceName(s: { url: string; label: string | null }): string {
  if (s.label) return s.label;
  try {
    const u = new URL(s.url);
    return `${u.hostname.replace(/^www\./, "")}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    return s.url;
  }
}

const SourceUrl = z.string().transform((v, ctx) => {
  const r = normaliseSourceUrl(v);
  if (r.ok) return r.url;
  ctx.addIssue({ code: "custom", message: r.code });
  return z.NEVER;
});

export const TripSourceSchema = z
  .object({
    url: SourceUrl,
    /** What the owner calls it ("The city guide"). Empty: the site's own address is shown. */
    label: z.preprocess((v) => (typeof v === "string" && !v.trim() ? null : v), z.string().trim().max(SOURCE_LABEL_MAX, "too_long").regex(/^[^\p{Cc}<>]*$/u, "characters").nullable()).default(null),
    /** Which Explore lists it is good for, in the lists' own order, each once. */
    kinds: z
      .array(z.enum(SOURCE_KINDS, "invalid_value"))
      .min(1, "required")
      .default([...DEFAULT_SOURCE_KINDS])
      .transform((l) => SOURCE_KINDS.filter((k) => l.includes(k))),
  })
  .strict();
export type TripSource = z.infer<typeof TripSourceSchema>;

/** A trip's list: at most SOURCES_MAX, no address twice (after normalising). */
export const TripSourcesSchema = z
  .array(TripSourceSchema)
  .max(SOURCES_MAX, "too_many")
  .default([])
  .superRefine((list, ctx) => {
    const seen = new Set<string>();
    list.forEach((s, i) => {
      if (seen.has(s.url)) ctx.addIssue({ code: "custom", path: [i, "url"], message: "duplicate" });
      seen.add(s.url);
    });
  });
