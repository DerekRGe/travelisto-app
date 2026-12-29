/**
 * The plan bundle split by role (docs/architecture-review.md, phase 4).
 *
 *   public  (content.json + pages.json): everyone signed in, family included. No bookings or budget
 *           pages, no budget rows, and no price or booking fields on items.
 *   private (private.json): travelers only, served by the worker at /api/plan/private. The budget,
 *           the bookings/ and budget/ pages, and the price fields stripped from the public items.
 *
 * The build calls splitPlan(); the app calls mergePrivate() when the private part arrives.
 * Prices that appear in markdown prose (research pages, item notes) stay in the public part, except
 * lines ending in `<!-- travelers-only -->` (the group's budget figures): the build drops those from
 * the public page and puts the full page in the private part, which replaces it for travelers.
 */
import type { Budget, ContentBundle, Page, PageMeta } from "./schema";

/** Route groups whose pages only travelers get. */
export const PRIVATE_GROUPS = ["bookings", "budget"] as const;

/** Per collection: the item fields that only travelers get (prices and booking links). */
export const PRIVATE_FIELDS = {
  hotels: ["est_local_night", "booking_url"],
  restaurants: ["price_local_pp"],
  experiences: ["price_local_pp"],
  transport: ["price_local_pp"],
} as const satisfies Partial<Record<keyof ContentBundle, readonly string[]>>;

type PricedCollection = keyof typeof PRIVATE_FIELDS;

export interface PrivatePlan {
  generatedAt: string;
  budget: Budget;
  /** Full pages (html included): the private groups, plus the full version of any page with travelers-only lines. */
  pages: Page[];
  /** item id → the private fields removed from it in the public bundle. */
  fields: Record<string, Record<string, string>>;
  /** The full trip overview, when it has travelers-only lines. */
  overviewHtml?: string;
}

export const isPrivateGroup = (group: string) => (PRIVATE_GROUPS as readonly string[]).includes(group);

const meta = ({ html: _h, headings: _hd, tasks: _t, ...m }: Page): PageMeta => m;

export function splitPlan(
  bundle: ContentBundle,
  pages: Page[],
  /** Full versions of public pages that have travelers-only lines. */
  fullPages: Page[] = [],
): { bundle: ContentBundle; pages: Page[]; private: PrivatePlan } {
  const fields: PrivatePlan["fields"] = {};
  const strip = <K extends PricedCollection>(key: K): ContentBundle[K] =>
    (bundle[key] as { id: string }[]).map((row) => {
      const out: Record<string, unknown> = { ...row };
      for (const f of PRIVATE_FIELDS[key]) {
        const v = out[f];
        if (v !== undefined && v !== "") (fields[row.id] ??= {})[f] = String(v);
        delete out[f];
      }
      return out;
    }) as ContentBundle[K];

  const privatePages = [...pages.filter((p) => isPrivateGroup(p.group)), ...fullPages];
  const fullOverview = fullPages.find((p) => p.slug === "overview")?.html;
  return {
    bundle: {
      ...bundle,
      hotels: strip("hotels"),
      restaurants: strip("restaurants"),
      experiences: strip("experiences"),
      transport: strip("transport"),
      budget: { rows: [], summaryHtml: "" },
      pages: bundle.pages.filter((p) => !isPrivateGroup(p.group)),
    },
    pages: pages.filter((p) => !isPrivateGroup(p.group)),
    private: { generatedAt: bundle.generatedAt, budget: bundle.budget, pages: privatePages, fields, ...(fullOverview ? { overviewHtml: fullOverview } : {}) },
  };
}

/** The travelers' view: the public bundle with the private part folded back in. */
export function mergePrivate(bundle: ContentBundle, priv: PrivatePlan | null | undefined): ContentBundle {
  if (!priv) return bundle;
  const fill = <K extends PricedCollection>(key: K): ContentBundle[K] =>
    (bundle[key] as { id: string }[]).map((row) => (priv.fields[row.id] ? { ...row, ...priv.fields[row.id] } : row)) as ContentBundle[K];
  const known = new Set(bundle.pages.map((p) => p.slug));
  return {
    ...bundle,
    trip: priv.overviewHtml ? { ...bundle.trip, overviewHtml: priv.overviewHtml } : bundle.trip,
    hotels: fill("hotels"),
    restaurants: fill("restaurants"),
    experiences: fill("experiences"),
    transport: fill("transport"),
    budget: priv.budget,
    pages: [...bundle.pages, ...priv.pages.filter((p) => !known.has(p.slug)).map(meta)],
  };
}

/** Private pages are added, and a page's full version replaces its public one. */
export function mergePrivatePages(pages: Page[], priv: PrivatePlan | null | undefined): Page[] {
  if (!priv) return pages;
  const full = new Map(priv.pages.map((p) => [p.slug, p]));
  const known = new Set(pages.map((p) => p.slug));
  return [...pages.map((p) => full.get(p.slug) ?? p), ...priv.pages.filter((p) => !known.has(p.slug))];
}
