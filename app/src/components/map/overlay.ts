/**
 * The Map page on a picked day: what to lay over the day's plan (post-trip review: "what's near us that we could add"),
 * and the Near list under the map. Pure, unit-tested.
 *
 *   const found = overlayCandidates(index, { cities: dayCities(day.city, stops, index), exclude: onDay });
 *   const pins = found.filter((c) => layers.has(c.layer)).map((c) => overlayPin(c, href(c.item.id)));
 *   const rows = nearRows(pins, me ? [me] : stopPins);   // nearest first, with walking or ride minutes
 */
import { distanceKm, estimateTravel, type TravelEstimate } from "@/lib/geo";
import { isDecided, type IndexedItem } from "@/lib/items";
import type { Place } from "@/shared/schema";
import { CATEGORY, categoryOf, iconOf } from "./categories";
import type { MapPin } from "./types";

/** The day overlays, in chip order. Ids match the whole-trip layers (`?layers=` keeps one name for each). */
export const OVERLAYS = ["food", "sights", "shopping"] as const;
export type OverlayId = (typeof OVERLAYS)[number];

/** Which overlay a researched item belongs to, if any. */
export function overlayOf(i: Pick<IndexedItem, "kind" | "item">): OverlayId | null {
  if (i.kind === "restaurant") return "food";
  if (i.kind === "shop") return "shopping";
  if (i.kind === "experience") return "sights";
  if (i.kind === "place") {
    const k = (i.item as Place | undefined)?.kind;
    return k === "sight" || k === "area" ? "sights" : null;
  }
  return null;
}

/** The cities a day's overlays draw from: the day's own city and the city of every stop (a day trip, a travel day). */
export function dayCities(dayCity: string | undefined, refs: (string | undefined)[], index: Map<string, IndexedItem>): Set<string> {
  const out = new Set<string>();
  if (dayCity && dayCity !== "transit") out.add(dayCity);
  for (const r of refs) {
    const i = r ? index.get(r) : undefined;
    if (i?.city && i.kind !== "transport") out.add(i.city);
  }
  return out;
}

export interface OverlayCandidate {
  item: IndexedItem;
  layer: OverlayId;
}

/**
 * Every researched item in `cities` that an overlay can show: on the map (coordinates), not rejected, and not
 * already on the day (`exclude`, the day's refs). `decidedOnly` (family after the trip) keeps only what was chosen.
 */
export function overlayCandidates(
  index: Map<string, IndexedItem>,
  { cities, exclude, decidedOnly = false }: { cities: ReadonlySet<string>; exclude: ReadonlySet<string>; decidedOnly?: boolean },
): OverlayCandidate[] {
  const out: OverlayCandidate[] = [];
  for (const item of index.values()) {
    if (item.lat == null || item.lng == null || !item.city || !cities.has(item.city) || exclude.has(item.id)) continue;
    if (item.status === "rejected" || (decidedOnly && !(item.status && isDecided(item.status)))) continue;
    const layer = overlayOf(item);
    if (layer) out.push({ item, layer });
  }
  return out.sort((a, b) => a.item.name_en.localeCompare(b.item.name_en));
}

/** An overlay's pin: the category colour, outlined (it isn't on the day), with its name on the map. */
export function overlayPin({ item }: OverlayCandidate, href: string): MapPin {
  const cat = categoryOf(item);
  return {
    id: item.id,
    lat: item.lat!,
    lng: item.lng!,
    label: item.name_en,
    labelLocal: item.name_local,
    kind: item.kind,
    color: CATEGORY[cat].color,
    icon: iconOf(item, cat),
    look: "outline",
    showLabel: true,
    href,
  };
}

type LatLng = { lat: number; lng: number };

/** The nearest of `to` from `from`, and how far (undefined when `to` is empty). */
export function nearest<T extends LatLng>(from: LatLng, to: readonly T[]): { to: T; km: number } | undefined {
  let best: { to: T; km: number } | undefined;
  for (const p of to) {
    const km = distanceKm(from, p);
    if (!best || km < best.km) best = { to: p, km };
  }
  return best;
}

export interface NearRow {
  pin: MapPin;
  /** From the nearest origin; undefined with no origin, and for a pin that is itself an origin (a day's stop). */
  km?: number;
  /** On foot up to ~1.8 km, else a taxi or the metro (lib/geo estimateTravel); undefined when it's right there or too far. */
  travel?: TravelEstimate;
}

/**
 * The list under the map: every plotted pin but me, nearest first to any of `origins` (me, else the day's stops, else
 * the city's centre). Pins that are origins themselves come first, in the order given. Ties and the no-origin case
 * keep the order given.
 */
export function nearRows(pins: readonly MapPin[], origins: readonly LatLng[]): NearRow[] {
  const rows = pins
    .filter((p) => p.look !== "me")
    .map((pin, i) => {
      if (origins.includes(pin)) return { i, by: -1, row: { pin } as NearRow };
      const n = origins.length ? nearest(pin, origins) : undefined;
      return { i, by: n?.km ?? 0, row: { pin, km: n?.km, travel: n ? estimateTravel(n.to, pin) : undefined } as NearRow };
    });
  if (origins.length) rows.sort((a, b) => a.by - b.by || a.i - b.i);
  return rows.map((r) => r.row);
}
