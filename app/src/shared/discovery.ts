/**
 * Discovery (decided 2026-12-10): the routine looks through the trip's own sites to search (src/shared/trip-sources.ts) for places and
 * events that fit the trip, and adds a few as suggested options in Explore. The limits and the shapes both sides use; the rules are the
 * Worker's (worker/discovery.ts), so a run cannot add a duplicate, an event outside the trip, or more than a handful.
 */
import { z } from "zod";
import { DISCOVER_ITEM_KINDS, normaliseSourceUrl, SOURCES_MAX, type DiscoverItemKind, type TripSource } from "./trip-sources";

/** A trip's sites are looked through at most this often. */
export const DISCOVER_EVERY_MS = 24 * 3_600_000;
/** An owner's change to the list is picked up once it has been left alone this long. */
export const DISCOVER_QUIET_MS = 2 * 60_000;
/** The most options one run adds, over every source. */
export const DISCOVER_RUN_CAP = 8;
/** The most options one run adds from one source. */
export const DISCOVER_SOURCE_CAP = 3;
/** The most pages one run reads on one source: a reader's visit, not a crawl. */
export const DISCOVER_PAGES_PER_SOURCE = 6;
/** How many pages the memory keeps; the oldest go first. */
export const DISCOVER_MEMORY_MAX = 2000;
/** How long a found option counts as new in the app (the Home card, the "New" mark). */
export const DISCOVER_NEW_DAYS = 14;

export type DiscoverReason = "first" | "daily" | "sources_changed" | "not_due" | "no_sources" | "trip_over";

/** GET /api/triage/discover: what a run needs before it looks. */
export interface DiscoverBrief {
  due: boolean;
  reason: DiscoverReason;
  /** When the sites were last looked through, or null. */
  last_done_at: string | null;
  /** The trip's sites, in the owner's order. */
  sources: TripSource[];
  /** Which list of sites this is (`sourcesRevision`). The report sends it back, so a list an owner changed meanwhile is still looked through. */
  revision: string;
  /** The trip's days: an event on another date is not for this trip. */
  dates: { start: string; end: string };
  caps: { per_run: number; per_source: number; pages_per_source: number };
  /** Pages already read, by source: do not read them again. */
  looked: Record<string, string[]>;
}

/** A page address as it is kept: public, https, tidy (the same rule as a source's own address). */
const pageUrl = z.string().transform((v, ctx) => {
  const r = normaliseSourceUrl(v);
  if (r.ok) return r.url;
  ctx.addIssue({ code: "custom", message: "must be a public https address" });
  return z.NEVER;
});
const shortText = (max: number) => z.string().trim().min(1).max(max);

/** A place or event a run means to add, before it writes anything. */
export const DiscoverCandidateSchema = z
  .object({
    kind: z.enum(DISCOVER_ITEM_KINDS as unknown as [DiscoverItemKind, ...DiscoverItemKind[]]),
    name: shortText(200),
    city: shortText(100),
    /** An event's day, or the day a place is meant for. */
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    /** The page it was found on. */
    page: pageUrl,
    /** The trip's source that page belongs to, as listed. */
    source: z.string().min(1).max(400),
  })
  .strict();
export type DiscoverCandidate = z.infer<typeof DiscoverCandidateSchema>;
export const DiscoverCheckBody = z.object({ candidates: z.array(DiscoverCandidateSchema).min(1).max(50) }).strict();

/**
 * POST /api/triage/discover: the list of sites the run looked through (the brief's `revision`), the pages it read, and the options it
 * found on them. An option is the row itself, as `plan add` would send it (`data.id` is its id): the Worker checks it and writes it to
 * the draft together with the report, or writes nothing. The Worker sets `status`, `suggested_by` and `source_url` (the page).
 */
export const DiscoverReportBody = z
  .object({
    revision: z.string().min(1).max(64),
    looked: z
      .array(z.object({ url: pageUrl, source: z.string().min(1).max(400) }).strict())
      .max(SOURCES_MAX * DISCOVER_PAGES_PER_SOURCE)
      .default([]),
    added: z
      .array(z.object({ kind: z.enum(DISCOVER_ITEM_KINDS as unknown as [DiscoverItemKind, ...DiscoverItemKind[]]), page: pageUrl, data: z.record(z.string(), z.unknown()) }).strict())
      .max(50)
      .default([]),
  })
  .strict();

/**
 * Which list of sites this is: the same text for the same sites, labels and lists in the same order, another for any other list. A run
 * reports the one it was given, so the Worker can tell a look through this list from a look through the one before an owner changed it.
 */
export function sourcesRevision(sources: readonly TripSource[]): string {
  // FNV-1a over the list as it is stored: a name for a list, not a secret.
  let h = 0x811c9dc5;
  for (const ch of JSON.stringify(sources.map((s) => [s.url, s.label, s.kinds]))) {
    h ^= ch.codePointAt(0) ?? 0;
    h = Math.imul(h, 0x01000193);
  }
  return `${sources.length}-${(h >>> 0).toString(16).padStart(8, "0")}`;
}

export type DiscoverVerdict =
  | { ok: true }
  | { ok: false; why: "unknown_source" | "wrong_site" | "kind_not_wanted" | "duplicate" | "outside_dates" | "source_cap" | "run_cap"; detail: string };

/** A name as it is compared: no accents, case or punctuation. */
export const foldName = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

export interface NamedOption {
  kind: string;
  name: string;
  city: string;
}

/** What comes between a name and where the place is: "Corner Noodles at Pier 3", "Corner Noodles, Pier 3", "Corner Noodles (Pier 3)".
 * Only what plainly says where: a colon, a dash or "by" as often starts another place's name ("Corner Noodles: Test Kitchen"). */
const WHERE = /\s*[,(@]\s*|\s+(?:at|in|near|en)\s+/giu;
/** The name itself, and the name without where it is, each time it could end. */
function namesOf(name: string): string[] {
  const bare = (s: string) => foldName(s).replace(/^the /, "");
  return [name, ...[...name.matchAll(WHERE)].map((m) => name.slice(0, m.index))].map(bare).filter(Boolean);
}

/**
 * One name and place, however written: what "the same option" means. A name that says where the place is ("Corner Noodles at Pier 3") is
 * the option without it. Two names that each say where are two places (a branch each), unless they say the same.
 */
export function sameOption(a: NamedOption, b: NamedOption): boolean {
  const index = optionIndex();
  index.add(a, "a");
  return index.find(b) !== undefined;
}

/** The options so far, each under its name and its name without where it is, so a list of candidates is not compared pair by pair. The first one added keeps a name. */
export function optionIndex() {
  const full = new Map<string, string>();
  const short = new Map<string, string>();
  const keysOf = (o: NamedOption) => namesOf(o.name).map((n) => `${o.kind}|${foldName(o.city)}|${n}`);
  const keep = (m: Map<string, string>, k: string, id: string) => {
    if (!m.has(k)) m.set(k, id);
  };
  return {
    add(o: NamedOption, id: string) {
      const [name, ...without] = keysOf(o);
      if (name === undefined) return;
      keep(full, name, id);
      for (const k of without) keep(short, k, id);
    },
    /** The id of the option this one is, or undefined. */
    find(o: NamedOption): string | undefined {
      const [name, ...without] = keysOf(o);
      if (name === undefined) return undefined;
      return full.get(name) ?? short.get(name) ?? without.map((k) => full.get(k)).find((id) => id !== undefined);
    },
  };
}

/**
 * Is the page part of the source? A source that is a whole site ("example.org") takes every page of that host, with or without "www.",
 * and of a host under it. A source that is a section ("example.org/eat") takes that host's pages at or under the section only:
 * "/eat" and "/eat/noodles", never "/eatery", "/drink" or another host. The owner listed the section, not the site around it.
 */
export function pageOnSource(page: string, source: string): boolean {
  try {
    const p = new URL(page);
    const s = new URL(source);
    const host = (u: URL) => u.hostname.toLowerCase().replace(/^www\./, "");
    const section = s.pathname.replace(/\/+$/, "");
    if (!section) return host(p) === host(s) || host(p).endsWith(`.${host(s)}`);
    return host(p) === host(s) && (p.pathname === section || p.pathname.startsWith(`${section}/`));
  } catch {
    return false;
  }
}
