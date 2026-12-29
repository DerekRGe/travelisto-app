/**
 * Helpers over the ContentBundle: one index of every tracked item by id,
 * city lookups, grouping, status metadata and hrefs.
 *
 *   const idx = useItemIndex();            // Map<id, IndexedItem>
 *   const cities = useCities();            // ordered City[] (route order first)
 *   groupByCity(items, cities)             // [{ city, items }]
 *   STATUS.chosen.label / .zh / .tone      // labels (in the current language) & colours
 *   statusBucket("booked") === "decided"   // StatusTabs bucket
 */
import { useMemo } from "react";
import type { ContentBundle, Destination, Experience, Hotel, ItemStatus, Place, Restaurant, Shop, TransportLeg } from "@/shared/schema";
import { t } from "@/i18n";
import { useContent } from "./content";
import { fmtDate, fmtDay, fmtRange } from "./dates";
import { tripNights, withNights } from "@/shared/nights";
import { sleepStops, tripRoute, type Stay, type TripRoute } from "@/shared/stays";
import { tripSettings } from "@/shared/trip-settings";

// ------------------------------------------------------------------ status
export type StatusBucket = "decided" | "shortlisted" | "suggested" | "rejected";

export interface StatusMeta {
  label: string;
  zh: string;
  /** CSS colour (a token var) */
  tone: string;
  soft: string;
  order: number;
  bucket: StatusBucket;
  /** Seal style badge (chosen / booked / confirmed) */
  seal: boolean;
}

// Labels are getters so they follow the current language (src/i18n); the rest is fixed.
export const STATUS: Record<ItemStatus, StatusMeta> = {
  // An item shows four states (Idea · Shortlist · Chosen · Not going): booked and confirmed read "Chosen" (a filled seal; the ticket mark says booked).
  confirmed: { get label() { return t.common.status.chosen; }, zh: "", tone: "var(--positive)", soft: "var(--positive-soft)", order: 0, bucket: "decided", seal: true },
  booked: { get label() { return t.common.status.chosen; }, zh: "", tone: "var(--positive)", soft: "var(--positive-soft)", order: 1, bucket: "decided", seal: true },
  chosen: { get label() { return t.common.status.chosen; }, zh: "", tone: "var(--positive)", soft: "var(--positive-soft)", order: 2, bucket: "decided", seal: true },
  shortlisted: { get label() { return t.common.status.shortlisted; }, zh: "", tone: "var(--highlight)", soft: "var(--highlight-soft)", order: 3, bucket: "shortlisted", seal: false },
  suggested: { get label() { return t.common.status.suggested; }, zh: "", tone: "var(--ink-3)", soft: "var(--sunken)", order: 4, bucket: "suggested", seal: false },
  rejected: { get label() { return t.common.status.rejected; }, zh: "", tone: "var(--ink-3)", soft: "var(--sunken)", order: 5, bucket: "rejected", seal: false },
};

export const DAY_STATUS = {
  idea: { get label() { return t.common.status.idea; }, zh: "", tone: "var(--ink-3)", soft: "var(--sunken)" },
  planned: { get label() { return t.common.status.planned; }, zh: "", tone: "var(--highlight)", soft: "var(--highlight-soft)" },
  booked: { get label() { return t.common.status.booked; }, zh: "", tone: "var(--positive)", soft: "var(--positive-soft)" },
  confirmed: { get label() { return t.common.status.confirmed; }, zh: "", tone: "var(--positive)", soft: "var(--positive-soft)" },
} as const;

export const BUCKETS: { id: StatusBucket; label: string; zh: string }[] = [
  { id: "decided", get label() { return t.explore.decided; }, zh: "" },
  { id: "shortlisted", get label() { return t.common.status.shortlisted; }, zh: "" },
  { id: "suggested", get label() { return t.common.status.suggested; }, zh: "" },
  { id: "rejected", get label() { return t.common.status.rejected; }, zh: "" },
];

export const statusBucket = (s: ItemStatus): StatusBucket => STATUS[s]?.bucket ?? "suggested";
export const isDecided = (s: ItemStatus) => statusBucket(s) === "decided";
export const isBooked = (s: ItemStatus) => s === "booked" || s === "confirmed";
export const byStatus = (a: { status: ItemStatus }, b: { status: ItemStatus }) => STATUS[a.status].order - STATUS[b.status].order;

// ------------------------------------------------------------------ cities
export interface City {
  slug: string;
  name_en: string;
  name_local?: string;
  lat?: number;
  lng?: number;
  /** Route order (1..n) for chosen cities: the order the day files first visit them (src/shared/stays.ts). */
  order?: number;
  status?: ItemStatus;
  /** First day visited, from the day files (the destination row's, before there are day files). */
  arrive?: string;
  /** The morning after the last night there, or the last day visited (none for a one-day visit). */
  depart?: string;
  /** Nights slept there by the day files' `overnight` hotels (the row's `nights` before there are day files). */
  nights?: number;
  /** Each unbroken run of nights (a city slept in twice, apart, has two). */
  stays?: Stay[];
  /** Every day the city is visited, from the day files. */
  visits?: string[];
  /** For a city we sleep in: its number on the route, in the order of the first night there (src/shared/stays.ts sleepStops, the maps' pins). */
  sleep?: number;
  destination?: Destination;
}

/**
 * Fallback names and coordinates while data/destinations.csv is still being filled: the trip's weather towns
 * (settings `weatherCities`, which carry coordinates), named from their slug ("lake-view" -> "Lake View").
 */
const knownCity = (slug: string): Omit<City, "slug"> | undefined => {
  const w = tripSettings().weatherCities.find((c) => c.city === slug);
  return w ? { name_en: slug.split("-").map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(" "), lat: w.lat, lng: w.lng } : undefined;
};

/** "Westfield" / "Pinegrove & Riverbend" / "northgate" -> "westfield" / "pinegrove-riverbend" / "northgate" */
export function citySlug(name: string | undefined): string {
  return (name ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/** Destination rows use ids like "dest-northgate"; everything else (item.city, routes) uses "northgate". */
export const destSlug = (d: { id: string }) => d.id.replace(/^dest-/, "");

const routeCache = new WeakMap<ContentBundle, TripRoute>();

/**
 * The trip's route from the day files (src/shared/stays.ts): nights per city, each stay, the order the cities are
 * visited in and the legs between them. The one source for all of these; destination rows only fill in before
 * there are day files (the build fails when they disagree).
 */
export function tripRouteOf(content: ContentBundle | undefined): TripRoute {
  if (!content) return { visits: [], stays: [], path: [], legs: [], steps: [] };
  const cached = routeCache.get(content);
  if (cached) return cached;
  const cityOf = new Map<string, string>();
  for (const list of [content.hotels, content.restaurants, content.experiences, content.shopping, content.places ?? []])
    for (const x of list as { id: string; city?: string }[]) if (x.city) cityOf.set(x.id, x.city);
  for (const d of content.destinations) cityOf.set(d.id, destSlug(d));
  const known = new Set(content.destinations.filter((d) => isDecided(d.status)).map(destSlug));
  // The nights as every page shows them (src/shared/nights.ts): the same bed for the route as for the day.
  const days = withNights(content.days ?? [], tripNights(content.days ?? [], content.hotels));
  const route = tripRoute(days, (id) => cityOf.get(id), (s) => known.has(s));
  routeCache.set(content, route);
  return route;
}

export function buildCities(content: ContentBundle | undefined): City[] {
  const map = new Map<string, City>();
  const route = tripRouteOf(content);
  const visits = new Map(route.visits.map((v) => [v.city, v]));
  const sleeps = new Map(sleepStops(route).map((s) => [s.city, s.number]));
  for (const d of content?.destinations ?? []) {
    const slug = destSlug(d);
    const v = isDecided(d.status) ? visits.get(slug) : undefined;
    map.set(slug, {
      slug,
      name_en: d.name_en,
      name_local: d.name_local,
      lat: d.lat,
      lng: d.lng,
      status: d.status,
      destination: d,
      ...(v
        ? { order: v.order, arrive: v.arrive, depart: v.depart, nights: v.nights, stays: v.stays, visits: v.dates, ...(sleeps.has(slug) ? { sleep: sleeps.get(slug) } : {}) }
        : // Not on the day files (yet): the row's own plan, offset so the visited cities come first.
          { order: d.order != null ? d.order + (route.visits.length ? 1000 : 0) : undefined, arrive: d.arrive, depart: d.depart, nights: d.nights }),
    });
  }
  const seen = (slug: string, display?: string) => {
    if (!slug || map.has(slug)) return;
    const k = knownCity(slug);
    map.set(slug, { slug, ...(k ?? { name_en: display ?? slug }) });
  };
  content?.hotels.forEach((h) => seen(citySlug(h.city), h.city));
  for (const list of [content?.restaurants, content?.experiences, content?.shopping]) list?.forEach((x) => seen(x.city));
  return [...map.values()].sort(
    (a, b) =>
      (a.order ?? 99) - (b.order ?? 99) ||
      (a.status === "rejected" ? 1 : 0) - (b.status === "rejected" ? 1 : 0) ||
      a.name_en.localeCompare(b.name_en),
  );
}

/** "9–10, 12–13 Feb" for a city slept in twice, "10, 12 Feb" for one visited on two days without a night, "13–14 Feb" for one stay. */
export function stayDates(c: City): string | undefined {
  const month = (iso: string) => iso.slice(0, 7);
  const day = (iso: string) => String(Number(iso.slice(8, 10)));
  if (c.stays?.length) {
    const s = c.stays;
    const same = s.every((x) => month(x.checkIn) === month(x.checkOut) && month(x.checkIn) === month(s[0].checkIn));
    if (same && s.length > 1) return [...s.slice(0, -1).map((x) => `${day(x.checkIn)}–${day(x.checkOut)}`), fmtRange(s.at(-1)!.checkIn, s.at(-1)!.checkOut)].join(", ");
    return s.map((x) => fmtRange(x.checkIn, x.checkOut)).join(", ");
  }
  if (c.visits?.length) {
    const v = c.visits;
    if (v.every((d) => month(d) === month(v[0])) && v.length > 1) return [...v.slice(0, -1).map(day), fmtDate(v.at(-1))].join(", ");
    return v.map((d) => fmtDate(d)).join(", ");
  }
  return c.arrive ? fmtRange(c.arrive, c.depart ?? c.arrive) : undefined;
}

/** The dates to search a hotel in this city for: its first stay (a city slept in twice has a hotel search per stay). */
export function cityStayDates(c: City | undefined): { checkIn: string; checkOut: string } | undefined {
  const s = c?.stays?.[0];
  if (s) return { checkIn: s.checkIn, checkOut: s.checkOut };
  return !c?.visits?.length && c?.arrive && c.depart && c.nights ? { checkIn: c.arrive, checkOut: c.depart } : undefined;
}

export function useCities(): City[] {
  const { data } = useContent();
  return useMemo(() => buildCities(data), [data]);
}

/** Cities the day files visit, in trip order (day trips like Lakeside included, "transit" days skipped). */
export function itineraryCities(cities: City[], days: { date: string; city: string }[]): City[] {
  const slugs = [...days].sort((a, b) => a.date.localeCompare(b.date)).map((d) => citySlug(d.city));
  const bySlug = new Map(cities.map((c) => [c.slug, c]));
  const out = [...new Set(slugs)].flatMap((s) => bySlug.get(s) ?? []).filter((c) => c.status !== "rejected");
  return out.length > 0 ? out : routeCities(cities);
}

export function useItineraryCities(): City[] {
  const { data } = useContent();
  const cities = useCities();
  return useMemo(() => itineraryCities(cities, data?.days ?? []), [cities, data]);
}

/**
 * Chosen cities in route order (the trip): by the first night there (src/shared/nights.ts, the maps' numbers), a place we
 * only pass through by the day we reach it; before there are day files, by the destination rows' order.
 */
export function routeCities(cities: City[]): City[] {
  // Cities the day files visit (order under 1000, src/lib/items.ts buildCities) by date; the rest after them, by their row.
  const when = (c: City) => (c.order! < 1000 ? (c.stays?.[0]?.checkIn ?? c.arrive ?? "") : "~");
  return cities
    .filter((c) => c.order != null && c.status && isDecided(c.status) && c.lat != null && c.lng != null)
    .sort((a, b) => when(a).localeCompare(when(b)) || a.order! - b.order!);
}

/** Whether an item can be put on the map: it has both coordinates. One of the two alone is no place. */
export const hasSpot = (i: { lat?: number | null; lng?: number | null }): boolean => typeof i.lat === "number" && typeof i.lng === "number";

/** A city's English name and [lng, lat]: one of ours, else a known place (one of the trip's weather towns). */
export function cityPoint(cities: City[], slug: string): { name: string; pt: [number, number] } | undefined {
  const s = citySlug(slug);
  const c = cities.find((x) => x.slug === s && x.lat != null && x.lng != null) ?? (knownCity(s) ? { slug: s, ...knownCity(s)! } : undefined);
  return c?.lat != null && c.lng != null ? { name: c.name_en, pt: [c.lng, c.lat] } : undefined;
}

export function cityName(cities: City[], slug?: string): { en: string; zh?: string } {
  if (!slug) return { en: "" };
  const s = citySlug(slug);
  const c = cities.find((x) => x.slug === s) ?? (knownCity(s) ? { slug: s, ...knownCity(s)! } : undefined);
  return c ? { en: c.name_en, zh: c.name_local } : { en: slug };
}

// ------------------------------------------------------------------ index
export type ItemKind = "destination" | "hotel" | "restaurant" | "shop" | "experience" | "transport" | "place";

export const KIND_META: Record<ItemKind, { label: string; zh: string; route: string; pin: string }> = {
  destination: { get label() { return t.explore.kinds.destination; }, zh: "", route: "/destinations", pin: "var(--accent)" },
  hotel: { get label() { return t.explore.kinds.hotel; }, zh: "", route: "/hotels", pin: "var(--cat-hotel)" },
  restaurant: { get label() { return t.explore.kinds.restaurant; }, zh: "", route: "/food", pin: "var(--cat-food)" },
  shop: { get label() { return t.explore.kinds.shop; }, zh: "", route: "/shopping", pin: "var(--cat-shop)" },
  experience: { get label() { return t.explore.kinds.experience; }, zh: "", route: "/experiences", pin: "var(--cat-sight)" },
  transport: { get label() { return t.explore.kinds.transport; }, zh: "", route: "/transport", pin: "var(--cat-transport)" },
  place: { get label() { return t.explore.kinds.place; }, zh: "", route: "/destinations", pin: "var(--cat-place)" },
};

export interface IndexedItem {
  id: string;
  kind: ItemKind;
  name_en: string;
  name_local?: string;
  /** City slug */
  city?: string;
  status?: ItemStatus;
  lat?: number;
  lng?: number;
  href: string;
  item: Destination | Hotel | Restaurant | Shop | Experience | TransportLeg | Place;
}

/** Canonical link to an item: its feature page with #id (ItemCard renders id={item.id}). */
export function itemHref(kind: ItemKind, id: string): string {
  if (kind === "destination") return `/destinations/${id.replace(/^dest-/, "")}`;
  return `${KIND_META[kind].route}#${id}`;
}

export function legName(l: TransportLeg): string {
  return `${l.number ? `${l.number} ` : ""}${legRoute(l)}`;
}
/** The route alone, "Faraway → Northgate", for titles that show the flight numbers elsewhere. */
export function legRoute(l: TransportLeg): string {
  // Same-city transfers (airport → hotel): name the places instead of the city.
  if (l.from_city === l.to_city && (l.from_place || l.to_place)) {
    const short = (p?: string) => (p ?? cap(l.from_city)).split(/[(（,，]/)[0].trim();
    return `${short(l.from_place)} → ${short(l.to_place)}`;
  }
  // A hire car or a drive that ends where it began has one place: "Lakehouse", not "Lakehouse → Lakehouse".
  if (l.from_city === l.to_city) return cap(l.from_city);
  return `${cap(l.from_city)} → ${cap(l.to_city)}`;
}
const cap = (s: string) => knownCity(s)?.name_en ?? s.charAt(0).toUpperCase() + s.slice(1);

export function buildIndex(c: ContentBundle | undefined): Map<string, IndexedItem> {
  const m = new Map<string, IndexedItem>();
  if (!c) return m;
  const add = (x: IndexedItem) => m.set(x.id, x);
  c.destinations.forEach((d) =>
    add({ id: d.id, kind: "destination", name_en: d.name_en, name_local: d.name_local, city: destSlug(d), status: d.status, lat: d.lat, lng: d.lng, href: itemHref("destination", destSlug(d)), item: d }),
  );
  c.hotels.forEach((h) =>
    add({ id: h.id, kind: "hotel", name_en: h.name_en, name_local: h.name_local, city: citySlug(h.city), status: h.status, lat: h.lat, lng: h.lng, href: itemHref("hotel", h.id), item: h }),
  );
  c.restaurants.forEach((r) =>
    add({ id: r.id, kind: "restaurant", name_en: r.name_en, name_local: r.name_local, city: r.city, status: r.status, lat: r.lat, lng: r.lng, href: itemHref("restaurant", r.id), item: r }),
  );
  c.shopping.forEach((s) =>
    add({ id: s.id, kind: "shop", name_en: s.name_en, name_local: s.name_local, city: s.city, status: s.status, lat: s.lat, lng: s.lng, href: itemHref("shop", s.id), item: s }),
  );
  c.experiences.forEach((e) =>
    add({ id: e.id, kind: "experience", name_en: e.name_en, name_local: e.name_local, city: e.city, status: e.status, lat: e.lat, lng: e.lng, href: itemHref("experience", e.id), item: e }),
  );
  c.transport.forEach((t) =>
    add({ id: t.id, kind: "transport", name_en: legName(t), city: t.from_city, status: t.status, lat: t.from_lat, lng: t.from_lng, href: itemHref("transport", t.id), item: t }),
  );
  c.places.forEach((p) =>
    add({ id: p.id, kind: "place", name_en: p.name_en, name_local: p.name_local, city: p.city, status: p.status, lat: p.lat, lng: p.lng, href: `/destinations/${citySlug(p.city)}#${p.id}`, item: p }),
  );
  return m;
}

export function useItemIndex(): Map<string, IndexedItem> {
  const { data } = useContent();
  return useMemo(() => buildIndex(data), [data]);
}

/** Something an idea became: an item whose `source` is the idea, or an itinerary day that names it. */
export interface PlanLink {
  key: string;
  /** "Restaurant", "Hotel", "Tue 17 Nov" */
  label: string;
  name: string;
  href: string;
}

/**
 * Everything each idea (backlog id) became in the plan: rows with `source: bl-…` (restaurants,
 * hotels, experiences, shops, transport, places), itinerary days whose text names the id (a tip
 * added to a day), and what a decided proposal made from the idea changed (its `affects`).
 */
export function buildPlanLinks(data: ContentBundle | undefined): Map<string, PlanLink[]> {
  const idx = buildIndex(data);
  const bySource = new Map<string, IndexedItem[]>();
  for (const x of idx.values()) {
    const src = (x.item as { source?: string }).source;
    if (src) bySource.set(src, [...(bySource.get(src) ?? []), x]);
  }
  const m = new Map<string, PlanLink[]>();
  const push = (id: string, l: PlanLink) => m.set(id, [...(m.get(id) ?? []), l]);
  for (const [src, items] of bySource) for (const x of items) push(src, { key: x.id, label: KIND_META[x.kind].label, name: x.name_en, href: x.href });
  const dayLink = (date: string): PlanLink | undefined => {
    const d = data?.days.find((x) => x.date === date);
    return d && { key: `day-${d.date}`, label: fmtDay(d.date), name: d.title, href: `/itinerary/${d.date}` };
  };
  for (const d of data?.days ?? []) {
    const ids = new Set(d.html.match(/\bbl-[a-z0-9]{4,}\b/g) ?? []);
    for (const id of ids) push(id, dayLink(d.date)!);
  }
  // A decided proposal: what it changed (a group decision: only the option everyone picked).
  for (const cs of data?.changesets ?? []) {
    if (!cs.accepted_on) continue;
    const picked = cs.options?.find((o) => o.id === cs.chosen);
    if (cs.options?.length && !picked) continue;
    const touched = picked ? [...picked.affects, ...cs.affects.filter((a) => a.startsWith("/"))] : cs.affects;
    for (const a of touched) {
      const it = idx.get(a);
      const day = a.match(/^\/itinerary\/(\d{4}-\d{2}-\d{2})$/)?.[1];
      const link = it ? { key: it.id, label: KIND_META[it.kind].label, name: it.name_en, href: it.href } : day ? dayLink(day) : undefined;
      if (link) for (const id of cs.backlog_ids) push(id, link);
    }
  }
  // One link per thing, however many ways it was linked.
  for (const [id, links] of m) m.set(id, links.filter((l, i) => links.findIndex((x) => x.key === l.key) === i));
  return m;
}

export function usePlanLinks(): Map<string, PlanLink[]> {
  const { data } = useContent();
  return useMemo(() => buildPlanLinks(data), [data]);
}

/** Group any items with a `city` into route order. Items without a known city go last. */
export function groupByCity<T>(items: T[], cities: City[], getCity: (x: T) => string | undefined = (x) => (x as { city?: string }).city) {
  const groups = new Map<string, T[]>();
  for (const it of items) {
    const slug = citySlug(getCity(it)) || "other";
    if (!groups.has(slug)) groups.set(slug, []);
    groups.get(slug)!.push(it);
  }
  const rank = (slug: string) => {
    const i = cities.findIndex((c) => c.slug === slug);
    return i === -1 ? 999 : i;
  };
  return [...groups.entries()]
    .sort((a, b) => rank(a[0]) - rank(b[0]))
    .map(([slug, list]) => ({ slug, city: cityName(cities, slug), items: list }));
}
