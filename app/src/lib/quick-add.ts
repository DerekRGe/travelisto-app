/**
 * The quick add on the Explore pages: ONE form for every kind of Explore option, as a plan row. Pure, so it can be tested without a
 * screen. The kinds it offers come from the item kinds the Explore lists already have (`KIND_META`, `ITEM_KIND`), never a second list
 * of them; what each kind needs on top of the common fields (a restaurant's tier, a shop's kind) is the one default below, and the
 * person changes it later in Edit plan.
 *
 * A new option is a row of the plan's draft, written through the same path as every plan edit (`usePlanWrite`): status `suggested`
 * (an idea), by the person who added it. The whole group sees it in Explore at once, before any publish (src/shared/explore-added.ts),
 * marked as new until the routine has filled in its details and found its photo (worker/plan/routes.ts wakes it).
 */
import { ITEM_KIND, type ItemCollection, type Row } from "@/shared/plan/source";
import { type MapPoint, isShortMapLink, linkIn, readMapLink } from "@/shared/map-link";
import { destSlug, type ItemKind, KIND_META } from "./items";
import { freeId, slugify } from "./plan-forms";

/** The Explore kinds a person can add by hand, in the order Explore lists them. Cities and transport legs have forms of their own. */
export const QUICK_COLLECTIONS = ["restaurants", "hotels", "experiences", "shopping"] as const satisfies readonly ItemCollection[];
export type QuickCollection = (typeof QUICK_COLLECTIONS)[number];

/** The item kind (`KIND_META`) of a collection: "restaurants" is "restaurant", "shopping" is "shop". */
export const kindOfCollection = (c: QuickCollection): ItemKind => ITEM_KIND[c] as ItemKind;
/** The nav page (and so the one name) of a kind: its `KIND_META.route` without the slash. */
export const groupOfCollection = (c: QuickCollection): string => KIND_META[kindOfCollection(c)].route.slice(1);

/** Kinds whose rows carry where the idea came from (`origin` in src/shared/schema.ts). Hotels have no such columns. */
const HAS_ORIGIN: ReadonlySet<QuickCollection> = new Set(["restaurants", "experiences", "shopping"]);
/** The one value a required column starts with: changed in Edit plan, when it matters. */
const REQUIRED_DEFAULTS: Record<QuickCollection, Row> = {
  restaurants: { tier: "local" },
  hotels: {},
  experiences: { kind: "activity" },
  shopping: { kind: "store" },
};

/** What the map link field can say while someone types. */
export type LinkState = "empty" | "found" | "short" | "none";

export function linkState(text: string): LinkState {
  if (!text.trim()) return "empty";
  if (readMapLink(text)) return "found";
  return isShortMapLink(text) ? "short" : "none";
}

/** A link that may be kept on the row as its source: an http(s) address (a `geo:` link is not one). */
export function keptLink(text: string): string | undefined {
  const link = linkIn(text);
  return link && /^https?:\/\/\S+$/i.test(link) ? link.slice(0, 2000) : undefined;
}

/** The cities a new row may name: the plan's destinations (not rejected), by the short name rows use. */
export function quickCities(destinations: readonly Row[]): { slug: string; name: string }[] {
  return destinations.filter((d) => d.id && d.status !== "rejected").map((d) => ({ slug: destSlug({ id: d.id }), name: d.name_en || d.id }));
}

/** An option the plan already has under the name being typed. */
export interface Duplicate {
  collection: QuickCollection;
  id: string;
  name: string;
}

/** A name as two spellings of it compare: one form of each character, case and spacing aside. */
const sameText = (s: string | undefined) => (s ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

/**
 * The option already in that city under this name, of any Explore kind (the same place is sometimes a shop and a meal): the first
 * one found, the chosen kind's own list first. Names match when their slugs do ("Corner Noodles" and "corner  noodles!"), or when the
 * local-script name is the same text. A name with no Latin letters or digits has no slug, so it is compared as text with both name
 * fields: a row whose only name is in the local script holds it in `name_en`. A turned-down option counts: the person should see why
 * before adding it again.
 */
export function findDuplicate(items: Partial<Record<QuickCollection, { rows: readonly Row[] }>>, collection: QuickCollection, city: string, name: string): Duplicate | null {
  const typed = sameText(name);
  const slug = slugify(typed);
  if (!typed || !city) return null;
  const where = slugify(city);
  for (const c of [collection, ...QUICK_COLLECTIONS.filter((x) => x !== collection)]) {
    const hit = (items[c]?.rows ?? []).find((r) => r.id && slugify(r.city ?? "") === where && (slug ? slugify(r.name_en ?? "") === slug || sameText(r.name_local) === typed : sameText(r.name_local) === typed || sameText(r.name_en) === typed));
    if (hit) return { collection: c, id: hit.id, name: hit.name_en || hit.id };
  }
  return null;
}

export interface QuickInput {
  collection: QuickCollection;
  name: string;
  /** A city's short name (`quickCities`). */
  city: string;
  /** What was pasted in the map link field. */
  mapLink: string;
  /** Where the link points, when it is known (read from it, or from the Worker for a short link). */
  point?: Pick<MapPoint, "lat" | "lng"> | null;
  /** The account id of the person adding it (the plan names people by id). */
  me: string | null;
  /** The trip's today, ISO. */
  today: string;
  /** Every id in use, of any kind: ids share one name space. */
  taken: ReadonlySet<string>;
}

/** The row to write, with the key it is stored under. */
export function buildQuickRow(i: QuickInput): { coll: QuickCollection; key: string; row: Row } {
  const name = i.name.trim();
  const key = freeId(name, i.taken);
  const link = keptLink(i.mapLink);
  const row: Row = {
    id: key,
    status: "suggested",
    ...(i.me ? { suggested_by: i.me } : {}),
    city: i.city,
    name_en: name,
    ...REQUIRED_DEFAULTS[i.collection],
    ...(i.point ? { lat: String(i.point.lat), lng: String(i.point.lng) } : {}),
    ...(link ? { source_url: link } : {}),
    ...(HAS_ORIGIN.has(i.collection) ? { added_on: i.today, source_type: "idea" } : {}),
  };
  return { coll: i.collection, key, row };
}

/** What the person is told after adding it. */
export type Outcome = "plotted" | "not-plotted" | "no-link";

export const outcomeOf = (mapLink: string, point: unknown): Outcome => (!mapLink.trim() ? "no-link" : point ? "plotted" : "not-plotted");
