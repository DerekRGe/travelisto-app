/**
 * Explore options a traveler added by hand (the quick add), as the people layer serves them (`explore_added` in /api/state).
 *
 * A hand-added option is ONE row of the plan's draft (`plan_items`), checked by the item's schema when it was written. It is not copied
 * anywhere: until a publish carries it, /api/state reads that row and serves it beside the published plan, so the whole group sees it
 * in Explore at once and can react to it; the app joins the two here (`withExploreAdded`). Once published it comes with the plan like
 * every other row and is no longer served here. Nothing else of the draft is served this way.
 *
 * `details_coming` is the "New · details coming" mark: true until the routine says it has filled the row in (`plan_changes.details_at`,
 * migration 0099), whether or not the row has been published meanwhile.
 *
 * /api/state is for travelers only (worker/auth.ts), so a follower never receives this list: they see a hand-added option when a
 * publish puts it in the plan they are served, by the rules that plan already follows.
 */
import type { ContentBundle } from "./schema";

/** The item kinds the quick add writes, by the collection of the plan each belongs to. */
export const EXPLORE_ADDED_COLLECTION = { restaurant: "restaurants", hotel: "hotels", experience: "experiences", shop: "shopping" } as const;
export type ExploreAddedKind = keyof typeof EXPLORE_ADDED_COLLECTION;
export const isExploreAddedKind = (kind: string | undefined): kind is ExploreAddedKind => !!kind && Object.hasOwn(EXPLORE_ADDED_COLLECTION, kind);

export type ExploreAddedItem = Record<string, unknown> & { id: string; status: string; name_en: string };

export interface ExploreAdded {
  id: string;
  kind: ExploreAddedKind;
  /** The routine has not filled this option in yet. */
  details_coming: boolean;
  /** The option as the plan's schema reads its draft row, while no published version holds it; people are account ids, as in the plan. */
  item?: ExploreAddedItem;
}

/**
 * A draft row as the lists read it, for the copy the adder's own phone shows before the server has answered: the cells as they are,
 * empty ones left out, the coordinates as numbers. The server's copy (parsed by the schema) replaces it at the next sync.
 */
export function itemOfDraftRow(row: Record<string, string>): ExploreAddedItem | null {
  if (!row.id || !row.name_en || !row.status) return null;
  const item: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) if (v !== "" && v !== undefined && v !== null) item[k] = v;
  for (const k of ["lat", "lng"] as const) {
    if (item[k] === undefined) continue;
    const n = Number(item[k]);
    if (Number.isFinite(n)) item[k] = n;
    else delete item[k];
  }
  return item as ExploreAddedItem;
}

/** The list with one option added, or put in place of the entry with its id. */
export function withAdded(list: readonly ExploreAdded[] | undefined, entry: ExploreAdded): ExploreAdded[] {
  return [...(list ?? []).filter((e) => e.id !== entry.id), entry];
}

/**
 * The options to join to the plan on this page: those the people layer serves now, and those it served a moment ago (`before`, what
 * this returned last time) for as long as the page's plan is older than the trip's current publish.
 *
 * A publish takes an option out of `explore_added` and puts it in the plan, and the page learns the first from /api/state before it
 * has read the second: without this the option would leave its list until the new plan arrived, or for as long as an old copy of
 * the plan kept being served. `planAt` is the `generatedAt` of the plan on the page and `publishedAt` the state's `plan_published_at`;
 * a published plan's files carry their publish time, so the two compare. Once the page holds that plan nothing is kept: the row is
 * the plan's (`withExploreAdded` lets the published row win, so it is never listed twice), and an option that left the list for
 * another reason (turned down, with no publish) leaves at once.
 */
export function keepAdded(before: readonly ExploreAdded[], now: readonly ExploreAdded[] | undefined, planAt: string | undefined, publishedAt: string | null | undefined): ExploreAdded[] {
  const served = (now ?? []).filter((e) => e.item);
  if (!planAt || !publishedAt || planAt >= publishedAt) return served;
  const have = new Set(served.map((e) => e.id));
  return [...before.filter((e) => e.item && !have.has(e.id)), ...served];
}

const BUNDLE_ITEMS = ["destinations", "hotels", "restaurants", "shopping", "experiences", "transport", "places"] as const;

/**
 * The published plan with the hand-added options no publish holds yet, each at the end of its own collection. An id the plan already
 * has (of any kind: ids share one name space) is the plan's: the published row wins, and the entry only carries its mark.
 */
export function withExploreAdded<T extends ContentBundle>(bundle: T, added: readonly ExploreAdded[] | undefined): T {
  const fresh = (added ?? []).filter((e) => e.item && isExploreAddedKind(e.kind));
  if (!fresh.length) return bundle;
  const taken = new Set<string>();
  for (const c of BUNDLE_ITEMS) for (const r of (bundle[c] ?? []) as { id: string }[]) taken.add(r.id);
  const out = { ...bundle } as unknown as Record<string, unknown>;
  let changed = false;
  for (const e of fresh) {
    if (taken.has(e.id)) continue;
    taken.add(e.id);
    const c = EXPLORE_ADDED_COLLECTION[e.kind];
    out[c] = [...((out[c] as unknown[] | undefined) ?? []), e.item];
    changed = true;
  }
  return changed ? (out as unknown as T) : bundle;
}
