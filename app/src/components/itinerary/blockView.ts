/**
 * What the Day page, the day map and Edit day need to show a block (src/shared/blocks.ts) from the item index:
 * its places in walking order with the distance between them, the researched places around it it doesn't hold,
 * the point the day's route reaches it at, and the walkable groups of shops to suggest for a new block. Pure.
 *
 *   const b = blockInfo(key, stop, index, from, plan.memberOutcomes);  // { rows, nearby, point, anchor }
 *   shopGroups(index, "eastport", [stopA, stopB])                   // [{ name, anchor, members }, …] nearest first
 */
import type { IndexedItem, ItemKind } from "@/lib/items";
import { clusters, distanceKm, type LatLng, nearbyFor, walkOrder } from "@/shared/blocks";
import type { Shop } from "@/shared/schema";
import { memberKey, type StopOutcomeState } from "@/shared/stops";

export interface BlockRow {
  id: string;
  item?: IndexedItem;
  /** Its Went / Skip key (shared/stops.ts memberKey). */
  key: string;
  outcome?: StopOutcomeState;
  /** Straight-line km from the row above (or, for the first row, from the block's anchor when it has one). */
  km?: number;
  /** The first row's distance is from the anchor (the street or area the block is in). */
  fromAnchor?: boolean;
}

export interface BlockInfo {
  rows: BlockRow[];
  /** Researched places within NEARBY_KM of the block it doesn't hold (any status but rejected), nearest first. */
  nearby: { item: IndexedItem; km: number }[];
  /** Where the day's route reaches the block and leaves it: its first place in walking order, else its anchor. */
  point?: LatLng;
  anchor?: IndexedItem;
}

/** "13:00–18:00" (a stop with an end after its start), else its time. */
export const timeRange = (s: { time?: string; end?: string }) => (s.time && s.end && /^\d{2}:\d{2}$/.test(s.time) && s.end > s.time ? `${s.time}–${s.end}` : s.time);

/** A block's name as written ("Shopping · Anfu Road area"): only a bracketed note at the end goes (the card's note). */
export const blockName = (title: string) => title.replace(/\s*[(（][^()（）]*[)）]\s*$/, "").trim() || title;

const at = (i?:{ lat?: number; lng?: number }): LatLng | undefined => (i?.lat != null && i.lng != null ? { lat: i.lat, lng: i.lng } : undefined);
/** How many "Also nearby" rows a block shows. */
export const NEARBY_ROWS = 5;

/** The block's places in walking order from `from` (the stop before it), else from its anchor. */
export function blockInfo(
  stopKey: string,
  stop: { ref?: string; refs?: string[] },
  index: ReadonlyMap<string, IndexedItem>,
  from?: LatLng,
  outcomes?: Record<string, StopOutcomeState>,
): BlockInfo {
  const anchor = stop.ref ? index.get(stop.ref) : undefined;
  const items = (stop.refs ?? []).map((id) => ({ id, item: index.get(id), lat: index.get(id)?.lat, lng: index.get(id)?.lng }));
  const ordered = walkOrder(items, from ?? at(anchor));
  const anchorPt = anchor && !stop.refs?.includes(anchor.id) ? at(anchor) : undefined;
  const rows: BlockRow[] = ordered.map((m, i) => {
    const here = at(m);
    const before = i === 0 ? anchorPt : at(ordered[i - 1]);
    return {
      id: m.id,
      item: m.item,
      key: memberKey(stopKey, m.id),
      ...(outcomes?.[m.id] ? { outcome: outcomes[m.id] } : {}),
      ...(here && before ? { km: distanceKm(before, here), ...(i === 0 ? { fromAnchor: true } : {}) } : {}),
    };
  });
  const kinds = new Set<ItemKind>(rows.flatMap((r) => (r.item ? [r.item.kind] : [])));
  if (!kinds.size) kinds.add("shop");
  const members = rows.flatMap((r) => (r.item ? [r.item] : []));
  const candidates = [...index.values()].filter((i) => kinds.has(i.kind) && i.status !== "rejected" && i.id !== anchor?.id);
  const nearby = nearbyFor(candidates, members.length ? members : anchor ? [anchor] : []);
  return { rows, nearby, point: at(rows.find((r) => at(r.item))?.item) ?? at(anchor), ...(anchor ? { anchor } : {}) };
}

/** A walkable group of shops to suggest for a new block. */
export interface ShopGroup {
  /** "Anfu Road", or "near Jellycat staircase (LOOKNOW)" (`near` true) when no street or market names it. */
  name: string;
  near: boolean;
  /** A street, market or mall in the group, which becomes the block's `ref` (the area it's in). */
  anchor?: IndexedItem;
  /** The shops it holds (the anchor left out). */
  members: IndexedItem[];
  /** km from the nearest of the day's other stops. */
  km?: number;
}

const AREA_KINDS = new Set(["street", "market", "mall"]);

/**
 * Walkable groups (single link, 800 m) of the city's shops that aren't rejected, nearest first to any of `near` (the
 * day's other stops). A street, market or mall names the group and becomes its anchor; otherwise it's named after its
 * first shop.
 */
export function shopGroups(index: ReadonlyMap<string, IndexedItem>, city: string | undefined, near: readonly LatLng[], limit = 4): ShopGroup[] {
  const shops = [...index.values()].filter((i) => i.kind === "shop" && i.status !== "rejected" && (!city || i.city === city));
  const groups = clusters(shops).map((g): ShopGroup => {
    const anchor = g.find((i) => AREA_KINDS.has((i.item as Shop | undefined)?.kind ?? ""));
    const members = g.filter((i) => i !== anchor);
    const km = near.length ? Math.min(...g.flatMap((i) => near.map((p) => distanceKm(p, { lat: i.lat!, lng: i.lng! })))) : undefined;
    return { name: anchor?.name_en ?? members[0].name_en, near: !anchor, ...(anchor ? { anchor } : {}), members, ...(km !== undefined ? { km } : {}) };
  });
  return groups.filter((g) => g.members.length > 0).sort((a, b) => (a.km ?? 0) - (b.km ?? 0) || b.members.length - a.members.length).slice(0, limit);
}
