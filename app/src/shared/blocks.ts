/**
 * Blocks: a stop with a start, an end and an unordered list of places, for an afternoon of shopping (or a food street)
 * where nobody can say whether a shop takes 30 minutes or two hours. In a day file:
 *
 *   - time: "13:00"
 *     end: "18:00"
 *     title: "Shopping · Anfu Road area"
 *     kind: shopping
 *     ref: sh-anfu-road            # optional: the street or area it's in
 *     refs: [sh-jellycat-looknow, sh-tagi, sh-wiggle-wiggle-anfu]
 *
 * Any stop with `refs` is a block. Its places have no times and no order in the file; the Day page lists them in a
 * walking order from the stop before (walkOrder), each with its own Went (stops.ts memberKey). Pure, unit-tested;
 * used by the build (scripts/build-content.ts), the Day page, the day maps and Edit day's suggestions.
 *
 *   clusters(shops)                       // walkable groups: single link, 800 m
 *   walkOrder(members, from)              // nearest neighbour from the stop before
 *   freeGap({ time: "11:30", end: "12:45" }, { time: "19:00" })   // { start: "12:45", end: "19:00" }
 *   stopTimeProblems(stops, lookup)       // { errors, warnings } for a day file
 *   placeShop(shop, dayBlocksOf(plan, lookup), { above, below, areas })   // join the nearest block, or start one
 */
import { timeMinutes } from "./stop-edits";
import { isOptionalTitle } from "./stops";

/** Two places this close (straight line) are one walk: the single-link rule for clusters. */
export const CLUSTER_KM = 0.8;
/** "Also nearby": researched places this close to any place of a block. */
export const NEARBY_KM = 0.8;
/** A place this far from every other place of its block is worth a warning in the build. */
export const SPREAD_KM = 1.2;

export interface LatLng {
  lat: number;
  lng: number;
}
export interface Spot {
  id: string;
  lat?: number | null;
  lng?: number | null;
}

const located = <T extends Spot>(s: T): s is T & LatLng => s.lat != null && s.lng != null;

/** Straight-line distance in km (haversine; WGS-84). */
export function distanceKm(a: LatLng, b: LatLng): number {
  const r = (d: number) => (d * Math.PI) / 180;
  const dLat = r(b.lat - a.lat);
  const dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Walkable groups of places: two places are in one group when a chain of places, each within `km` of the next, joins
 * them (single link). Only groups of two or more, largest first (then by their first place's id); places without
 * coordinates are left out.
 */
export function clusters<T extends Spot>(items: readonly T[], km = CLUSTER_KM): T[][] {
  const pts = items.filter(located);
  const parent = pts.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < pts.length; i++)
    for (let j = i + 1; j < pts.length; j++) if (distanceKm(pts[i], pts[j]) <= km) parent[find(i)] = find(j);
  const groups = new Map<number, T[]>();
  pts.forEach((p, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), p]));
  return [...groups.values()].filter((g) => g.length > 1).sort((a, b) => b.length - a.length || a[0].id.localeCompare(b[0].id));
}

/**
 * The block's places in a walking order: nearest first from `from` (the stop before the block), then nearest to the
 * last one each time. Without `from` it starts at the westernmost place. Places without coordinates come last, as given.
 */
export function walkOrder<T extends Spot>(members: readonly T[], from?: LatLng): T[] {
  const left = members.filter(located);
  const out: T[] = [];
  let here: LatLng | undefined = from;
  if (!here && left.length) here = [...left].sort((a, b) => a.lng - b.lng)[0];
  while (left.length) {
    let best = 0;
    for (let i = 1; i < left.length; i++) if (distanceKm(here!, left[i]) < distanceKm(here!, left[best])) best = i;
    const [next] = left.splice(best, 1);
    out.push(next);
    here = next;
  }
  return [...out, ...members.filter((m) => !located(m))];
}

/** Researched places within `km` of any place of the block, not in it, nearest first, with how far. */
export function nearbyFor<T extends Spot>(candidates: readonly T[], members: readonly Spot[], km = NEARBY_KM): { item: T; km: number }[] {
  const inBlock = new Set(members.map((m) => m.id));
  const pts = members.filter(located);
  if (!pts.length) return [];
  return candidates
    .filter((c) => located(c) && !inBlock.has(c.id))
    .map((c) => ({ item: c, km: Math.min(...pts.map((p) => distanceKm(p, c as T & LatLng))) }))
    .filter((x) => x.km <= km)
    .sort((a, b) => a.km - b.km || a.item.id.localeCompare(b.item.id));
}

const clock = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const round5 = (m: number) => Math.min(23 * 60 + 55, Math.max(6 * 60, Math.round(m / 5) * 5));

/**
 * The default start and end for a block added between two stops: the free gap between them. It starts when the stop
 * above ends (its `end`, else an hour after its start) and ends when the stop below starts. Without a stop below it
 * runs three hours; without either neighbour it is 13:00–17:00. A gap under half an hour still gets two hours from
 * its start (the traveler adjusts it).
 */
export function freeGap(above?: { time?: string; end?: string }, below?: { time?: string }): { start: string; end: string } {
  const aEnd = timeMinutes(above?.end);
  const aStart = timeMinutes(above?.time);
  const b = timeMinutes(below?.time);
  const start = round5(aEnd ?? (aStart !== undefined ? aStart + 60 : b !== undefined ? b - 180 : 13 * 60));
  let end = b !== undefined ? round5(b) : round5(start + 180);
  if (aStart === undefined && aEnd === undefined && b === undefined) end = 17 * 60;
  if (end - start < 30) end = round5(start + 120);
  return { start: clock(start), end: clock(end) };
}

/** The day's shopping blocks as planned now: dropped and moved-away stops don't count. `spots` are the places a shop could be near (its places and its anchor). */
export interface DayBlockSpots {
  key: string;
  time?: string;
  end?: string;
  refs: readonly string[];
  spots: readonly Spot[];
}

export function dayBlocksOf(
  planned: readonly { key: string; dropped?: unknown; movedOut?: unknown; stop: { time?: string; end?: string; ref?: string; refs?: readonly string[] } }[],
  lookup: (id: string) => Spot | undefined,
): DayBlockSpots[] {
  return planned
    .filter((p) => Array.isArray(p.stop.refs) && !p.dropped && !p.movedOut)
    .map((p) => {
      const ids = [...(p.stop.refs ?? []), ...(p.stop.ref ? [p.stop.ref] : [])];
      return { key: p.key, time: p.stop.time, end: p.stop.end, refs: p.stop.refs ?? [], spots: ids.flatMap((id) => lookup(id) ?? []) };
    });
}

/** A street, market or mall a block can be named after. */
export interface AreaSpot extends Spot {
  name: string;
}

/** What adding a shop to a day does: join the day's nearest shopping block, or start one. A shop never gets a time of its own. */
export type ShopPlacement =
  | { kind: "join"; blockKey: string }
  | {
      kind: "new";
      start: string;
      end: string;
      /** The street, market or mall that names the block: the shop itself (`self`) or the nearest one within a walk. */
      area?: { id: string; name: string; self: boolean };
    };

/**
 * Where a shop (or a shopping street or area) goes on a day. A block with a place within CLUSTER_KM (the single-link
 * walking rule) of the shop takes it; with several, the nearest. Otherwise a new block: start and end are the free gap
 * between `above` and `below` (freeGap), named after the shop if it is a street, market or mall, else the nearest one
 * of `areas` within a walk. A shop without coordinates can't be near anything, so it starts a block.
 */
export function placeShop(
  shop: Spot & { name?: string; isArea?: boolean },
  blocks: readonly DayBlockSpots[],
  around: { above?: { time?: string; end?: string }; below?: { time?: string }; areas?: readonly AreaSpot[] } = {},
): ShopPlacement {
  if (located(shop)) {
    let best: { key: string; km: number } | undefined;
    for (const b of blocks) {
      const km = Math.min(Infinity, ...b.spots.filter(located).map((s) => distanceKm(shop, s)));
      if (km <= CLUSTER_KM && (!best || km < best.km)) best = { key: b.key, km };
    }
    if (best) return { kind: "join", blockKey: best.key };
  }
  const { start, end } = freeGap(around.above, around.below);
  if (shop.isArea && shop.name) return { kind: "new", start, end, area: { id: shop.id, name: shop.name, self: true } };
  const near = located(shop)
    ? (around.areas ?? [])
        .filter((a) => a.id !== shop.id && located(a))
        .map((a) => ({ a, km: distanceKm(shop, a as AreaSpot & LatLng) }))
        .filter((x) => x.km <= CLUSTER_KM)
        .sort((x, y) => x.km - y.km || x.a.id.localeCompare(y.a.id))[0]
    : undefined;
  return { kind: "new", start, end, ...(near ? { area: { id: near.a.id, name: near.a.name, self: false } } : {}) };
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** What the checks need to know about an item a stop or a block points at. */
export interface CheckedItem {
  status?: string;
  lat?: number | null;
  lng?: number | null;
}

interface CheckedStop {
  time?: string;
  end?: string;
  title: string;
  ref?: string;
  refs?: string[];
  group?: string;
  optional?: boolean;
}

/**
 * A day file's ends and blocks: `end` needs a clock `time` and comes after it; a stop with an end doesn't run into the
 * next timed stop of its part of the day (detours aside); every place of a block exists, isn't rejected and is listed
 * once. Warning: a place more than SPREAD_KM from every other place of its block.
 */
export function stopTimeProblems(stops: readonly CheckedStop[], lookup: (id: string) => CheckedItem | undefined): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  stops.forEach((s, i) => {
    const name = `stop "${s.title}"`;
    if (s.end !== undefined) {
      if (!HHMM.test(s.end)) errors.push(`${name}: end "${s.end}" isn't a time like "18:00"`);
      else if (!s.time || !HHMM.test(s.time)) errors.push(`${name}: has an end but no start time like "13:00"`);
      else if (s.end <= s.time) errors.push(`${name}: ends at ${s.end}, not after its start ${s.time}`);
      else {
        const next = stops.slice(i + 1).find((x) => x.group === s.group && !(x.optional || isOptionalTitle(x.title)) && x.time && HHMM.test(x.time));
        if (next?.time && next.time < s.end) errors.push(`${name}: ends at ${s.end}, after the next stop "${next.title}" starts at ${next.time}`);
      }
    }
    if (!s.refs) return;
    if (!s.refs.length) errors.push(`${name}: a block lists at least one place in refs`);
    if (!s.time || !s.end) errors.push(`${name}: a block needs both time and end`);
    const seen = new Set<string>();
    for (const id of s.refs) {
      if (seen.has(id)) errors.push(`${name}: lists "${id}" twice in refs`);
      seen.add(id);
      const it = lookup(id);
      if (!it) errors.push(`${name}: refs unknown id "${id}"`);
      else if (it.status === "rejected") errors.push(`${name}: refs "${id}", which is rejected`);
    }
    const pts = [...seen].map((id) => ({ id, ...lookup(id) })).filter(located);
    for (const p of pts) {
      const others = pts.filter((q) => q.id !== p.id);
      if (!others.length) continue;
      const km = Math.min(...others.map((q) => distanceKm(p, q)));
      if (km > SPREAD_KM) warnings.push(`${name}: "${p.id}" is ${km.toFixed(1)} km from the block's other places (more than a walk)`);
    }
  });
  return { errors, warnings };
}
