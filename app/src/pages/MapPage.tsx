/**
 * /map: one map for the whole trip or one day, with a Near list under it.
 *
 * Whole trip: chosen and booked hotels (options on request), food, experiences and events, tour pickups, stations and
 * airports, sights and shopping, each in its category colour (components/map/categories.ts): filled when chosen,
 * outlined when it's still an option. Rejected items never show. The layer chips are the legend and carry a count;
 * city chips (route order) frame a city. The flights there and back (from home, through any connection, and home again)
 * are dashed great-circle lines with their places off the route named (lib/journey-flights.ts); one under way now pulses
 * along its line, and says so under the map. Family's whole trip is framed to take them in.
 *
 * A day (post-trip review: "what's near us that we could add"): that day's stops numbered as on the Day page, with the
 * route (optional stops on a branch, skipped ones faded) and the night's hotel, from useDayPlan so in-app edits count.
 * Over it, Food, Sights & experiences and Shopping in the day's cities: every researched place not already on the day.
 * A pin card or list row adds one to the day (today and tomorrow at once, later days as a suggestion).
 *
 * Location is off until tapped; then the map follows you (re-centring only on the first fix or a tap) and the list
 * sorts by distance from you. Deep links:
 *   /map?date=2026-11-18&layers=food,sights      a day with two overlays
 *   /map?date=trip&city=northgate&layers=hotels,food&options=1
 * On the trip, travelers open on today; `date=trip` is the whole trip. The old `?scope=today|tomorrow|trip` still works.
 */
import clsx from "clsx";
import { ArrowRight, Check, ChevronDown, ChevronLeft, ChevronRight, LocateFixed, Navigation } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import type { Experience, Hotel, Place, Restaurant, Shop } from "@/shared/schema";
import { DROP_IDEA_HREF } from "@/app/nav";
import { PageWord } from "@/components/PageWord";
import { DirectionsSheet } from "@/components/DirectionsSheet";
import { LoadError } from "@/components/LoadError";
import { MapSkeleton, TripMap, type MapCamera, type MapLine, type MapPin, type MapPulse } from "@/components/Map";
import { usePlaceName } from "@/components/family/When";
import { useAirports } from "@/lib/airports";
import { inAir, journeyBounds, journeyFlights, journeyMarks, needsAirports, underWay, type JourneyFlight } from "@/lib/journey-flights";
import { tripSettings } from "@/shared/trip-settings";
import { nightOf } from "@/lib/nights";
import { mapStops } from "@/components/itinerary/dayPins";
import { AddToDay } from "@/components/map/AddToDay";
import { nearPoints } from "@/components/map/fit";
import { LAYER, MAP_LAYERS, placeIcon, type LayerDef, type LayerId } from "@/components/map/layers";
import { NearList, travelLabel, type NearSection } from "@/components/map/NearList";
import { dayCities, nearest, nearRows, OVERLAYS, overlayCandidates, overlayPin, type OverlayId } from "@/components/map/overlay";
import { useLiveLocation } from "@/components/map/useLiveLocation";
import { useMedia } from "@/components/explore/ViewToggle";
import { PHONE } from "@/lib/breakpoints";
import { RoleEmptyState } from "@/components/RoleEmptyState";
import { locale, t } from "@/i18n";
import { iconOnly } from "@/components/ui/iconOnly";
import { useNow, useToday } from "@/lib/clock";
import { useContent } from "@/lib/content";
import { fmtDay } from "@/lib/dates";
import { useDayPlan } from "@/lib/day-plan";
import { centreLng, distanceKm, estimateTravel, nearLng } from "@/lib/geo";
import { cityName, cityPoint, citySlug, isDecided, routeCities, STATUS, useCities, useItemIndex } from "@/lib/items";
import { useRoleLinks } from "@/lib/links";
import { dayScopeMap, fmtDistance, type Here, herePin } from "@/lib/map-today";
import { useOptionalPeople } from "@/lib/people";
import { usePhase } from "@/lib/phase";
import { track } from "@/lib/track";
import { addDays } from "@/shared/stop-edits";

const DEFAULT_LAYERS: LayerId[] = ["hotels", "food", "experiences", "pickups", "stations"];
const NO_DAY = "0000-00-00";

interface Candidate {
  layer: LayerId;
  city: string;
  option: boolean;
  pin: MapPin;
}

type Pt = [number, number];

/**
 * A layer or overlay chip: the category colour and icon double as the legend. One "on" for every chip on the page
 * (S-F15): a check mark and the category's tint; off is plain. `outline`: a category's options, drawn as rings on the map,
 * so its icon is a ring too.
 */
function LayerChip({ def, label, on, count, outline = false, onClick }: { def: LayerDef; label: string; on: boolean; count: number; outline?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={clsx("chip press hit shrink-0", on ? "text-ink" : "border-line-strong bg-card text-ink-3 hover:border-ink-3")}
      style={on ? { borderColor: def.color, background: `color-mix(in oklab, ${def.color} 14%, var(--card))` } : undefined}
    >
      <span
        className={clsx("grid size-5 place-items-center rounded-full transition-colors duration-(--motion-fast)", outline ? "border-2 bg-card" : "text-card")}
        style={outline ? { borderColor: on ? def.color : "var(--line-strong)", color: on ? def.color : "var(--ink-3)" } : { background: on ? def.color : "var(--line-strong)" }}
        aria-hidden
      >
        <def.Icon size={outline ? 10 : 12} strokeWidth={2.5} />
      </span>
      {label}
      <span className="tabular-nums chip-count">{count}</span>
      {on && <Check size={14} strokeWidth={2.5} className="-mr-0.5 shrink-0" aria-hidden />}
    </button>
  );
}

export default function MapPage() {
  const { data, status, reload } = useContent();
  const cities = useCities();
  const index = useItemIndex();
  const links = useRoleLinks();
  const navigate = useNavigate();
  const phase = usePhase();
  const isFamily = !!useOptionalPeople()?.isFamily;
  // After the trip family see where we went, not the options we never chose.
  const visitedOnly = isFamily && phase.mode === "after";
  const phone = useMedia(PHONE);
  const today = useToday();
  const [params, setParams] = useSearchParams();
  const loc = useLiveLocation();
  const [selected, setSelected] = useState<string | null>(null);
  const [directions, setDirections] = useState<MapPin | null>(null);

  // --- which day: ?date=YYYY-MM-DD | trip (the old ?scope=today|tomorrow|trip too). On the trip, travelers open on today.
  const days = useMemo(() => [...(data?.days ?? [])].sort((a, b) => a.date.localeCompare(b.date)), [data]);
  const isDay = useCallback((d: string | null | undefined) => !!d && days.some((x) => x.date === d), [days]);
  const defaultDate = phase.mode === "trip" && !isFamily && isDay(today) ? today : null;
  const legacy = params.get("scope");
  const asked = params.get("date") ?? (legacy === "trip" ? "trip" : legacy === "tomorrow" ? addDays(today, 1) : legacy === "today" ? today : null);
  const date: string | null = asked === "trip" ? null : isDay(asked) ? asked : defaultDate;
  const day = date ? days.find((d) => d.date === date) : undefined;

  const update = (mut: (n: URLSearchParams) => void) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        mut(n);
        return n;
      },
      { replace: true, preventScrollReset: true },
    );
  const pickDay = (d: string | null) => {
    track("map.day", { detail: d == null ? "trip" : d === today ? "today" : d === addDays(today, 1) ? "tomorrow" : "other" });
    setSelected(null);
    update((n) => {
      n.delete("scope");
      n.delete("city");
      if (d === defaultDate) n.delete("date");
      else n.set("date", d ?? "trip");
    });
  };

  // --- layers (whole trip) and overlays (a day) share ?layers=
  const rawLayers = params.get("layers");
  const layers = useMemo(() => {
    if (rawLayers == null) return new Set(DEFAULT_LAYERS);
    return new Set(rawLayers.split(",").filter((x): x is LayerId => x in LAYER));
  }, [rawLayers]);
  const overlays = useMemo(() => {
    const raw = (rawLayers ?? "").split(",").map((x) => (x === "experiences" ? "sights" : x));
    return new Set(OVERLAYS.filter((o) => raw.includes(o)));
  }, [rawLayers]);
  const withOptions = params.get("options") === "1";
  const city = params.get("city") ? citySlug(params.get("city")!) : null;

  const toggleLayer = (id: LayerId) =>
    update((n) => {
      const next = new Set(layers);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      const list = MAP_LAYERS.map((l) => l.id).filter((x) => next.has(x));
      if (list.length === DEFAULT_LAYERS.length && DEFAULT_LAYERS.every((x) => next.has(x))) n.delete("layers");
      else n.set("layers", list.join(","));
    });
  const toggleOverlay = (id: OverlayId) => {
    const on = !overlays.has(id);
    track("map.overlay", { detail: `${id}:${on ? "on" : "off"}` });
    update((n) => {
      const list = OVERLAYS.filter((o) => (o === id ? on : overlays.has(o)));
      if (list.length) n.set("layers", list.join(","));
      else n.delete("layers");
    });
  };
  /** One place of the route: the whole trip's layers, framed on that city. */
  const pickCity = (slug: string) => {
    track("map.day", { detail: "city" });
    setSelected(null);
    update((n) => {
      n.delete("scope");
      n.set("city", slug);
      if (defaultDate) n.set("date", "trip");
      else n.delete("date");
    });
  };
  const setOptions = (on: boolean) => update((n) => (on ? n.set("options", "1") : n.delete("options")));

  // ================================================================ whole trip
  // Every mappable, non-rejected item, tagged with its layer.
  const all = useMemo<Candidate[]>(() => {
    if (!data) return [];
    const out: Candidate[] = [];
    const add = (layer: LayerId, x: { id: string; name_en: string; name_local?: string; lat?: number; lng?: number; status?: string }, kind: MapPin["kind"], citySlugValue: string, extra: Partial<MapPin> = {}) => {
      if (x.lat == null || x.lng == null || x.status === "rejected") return;
      const option = !!x.status && !isDecided(x.status as Hotel["status"]);
      if (visitedOnly && option) return;
      out.push({
        layer,
        city: citySlugValue,
        option,
        pin: {
          id: x.id,
          lat: x.lat,
          lng: x.lng,
          label: x.name_en,
          labelLocal: x.name_local,
          kind,
          color: LAYER[layer].color,
          icon: LAYER[layer].icon,
          showLabel: true,
          ...(option ? { look: "outline" as const } : {}),
          href: links.item(x.id),
          ...extra,
        },
      });
    };
    data.hotels.forEach((h: Hotel) => add("hotels", h, "hotel", citySlug(h.city)));
    data.restaurants.forEach((r: Restaurant) => add("food", r, "restaurant", r.city));
    data.experiences.forEach((e: Experience) => add(e.kind === "sight" ? "sights" : "experiences", e, "experience", e.city, e.kind === "sight" ? { icon: "sight" } : {}));
    data.shopping.forEach((s: Shop) => add("shopping", s, "shop", s.city));
    data.places.forEach((p: Place) => {
      const layer: LayerId | null = p.kind === "pickup" ? "pickups" : p.kind === "station" || p.kind === "airport" ? "stations" : p.kind === "sight" || p.kind === "area" ? "sights" : null;
      if (!layer) return;
      add(layer, p, "place", citySlug(p.city), { icon: placeIcon(p.kind), showLabel: layer !== "sights" });
    });
    return out;
  }, [data, links, visitedOnly]);

  const shownFor = useCallback((c: Candidate) => c.layer !== "hotels" || !c.option || withOptions, [withOptions]);
  const counts = useMemo(() => {
    const m = {} as Record<LayerId, number>;
    MAP_LAYERS.forEach((l) => (m[l.id] = 0));
    all.forEach((c) => shownFor(c) && m[c.layer]++);
    return m;
  }, [all, shownFor]);
  const hotelOptions = useMemo(() => all.filter((c) => c.layer === "hotels" && c.option).length, [all]);
  const visible = useMemo(() => all.filter((c) => layers.has(c.layer) && shownFor(c)), [all, layers, shownFor]);

  // City chips: the route first, then any other city we have something for.
  const route = useMemo(() => routeCities(cities), [cities]);
  const cityChips = useMemo(() => {
    const has = new Set(all.map((c) => c.city));
    return cities.filter((c) => c.status !== "rejected" && (route.includes(c) || has.has(c.slug)) && c.lat != null);
  }, [cities, route, all]);
  const cityPt = useCallback(
    (slug: string | null | undefined) => {
      const c = slug ? cities.find((x) => x.slug === citySlug(slug)) : undefined;
      return c?.lat != null && c.lng != null ? { lat: c.lat, lng: c.lng, name: c.name_en } : undefined;
    },
    [cities],
  );

  // ================================================================ the flights there and back (whole trip)
  // From the travelers' home city through any connection to the trip, and home again: a dashed great-circle line each, the
  // places off the route marked and named. A flight under way pulses along its line (MapView). Family's whole-trip map is
  // framed to take them in; the travelers' stays on the route (they use it to find places there), the lines running off it.
  // The whole-trip map sits on one continuous range of longitude, centred on the route (across the date line when it
  // straddles it): its pins, the flights' lines and pulses, and the camera all take the same shift (nearLng, journeyBounds).
  const refLng = useMemo(() => centreLng(route.map((c) => c.lng!)) ?? tripSettings().map.home.center[0], [route]);
  const now = useNow(60_000);
  const placeName = usePlaceName();
  // biome-ignore lint/correctness/useExhaustiveDependencies: placeName is a new function each render, built from `cities`.
  const journeyInput = useMemo(() => {
    if (!data) return undefined;
    const slugs = new Set([...route.map((c) => c.slug), ...data.days.map((d) => citySlug(d.city)).filter((s) => s && s !== "transit")]);
    return { transport: data.transport, places: data.places.filter((p) => p.status !== "rejected"), route: slugs, cityPt: (s: string) => cityPoint(cities, s)?.pt, nameOf: placeName, refLng };
  }, [data, route, cities, refLng]);
  // The world's airports (their own chunk) only for the whole trip, and only when a flight names an airport the plan does
  // not place, time or name itself (the home airport, a connection).
  const airports = useAirports(useMemo(() => !date && !!journeyInput && needsAirports(journeyInput), [date, journeyInput]));
  const flights = useMemo<JourneyFlight[]>(() => (journeyInput ? journeyFlights({ ...journeyInput, airports }) : []), [journeyInput, airports]);
  // Nothing is picked anywhere: no map yet, and no continent to guess (S-F27). Pins, the route and the flights come from the
  // plan; with none, say so.
  const blank = !!data && !date && all.length === 0 && route.length === 0 && flights.length === 0;
  const journey = useMemo(() => {
    if (date) return { lines: [] as MapLine[], pins: [] as MapPin[] };
    const lines = flights.map((f): MapLine => ({ id: `journey-${f.id}`, coordinates: f.path, dashed: true, color: "var(--accent)", width: 2, opacity: 0.75 }));
    const pins = journeyMarks(flights).map(
      (m): MapPin => ({
        id: `journey-${m.key}`,
        lng: m.pt[0],
        lat: m.pt[1],
        label: m.name,
        sublabel: m.connection ? t.map.journey.connection : t.map.journey.from,
        icon: "airport",
        color: "var(--accent)",
        showLabel: true,
        labelPriority: 1.5,
      }),
    );
    return { lines, pins };
  }, [date, flights]);
  const flying = useMemo(() => (date ? [] : flights.filter((f) => inAir(f, now))), [date, flights, now]);
  // The pulse runs along the flight under way only (a leg with connections: that hop), the ring at its estimated position.
  const pulses = useMemo(
    () =>
      flying.flatMap((f): MapPulse[] => {
        const on = underWay(f, now);
        return on ? [{ id: f.id, coordinates: on.path, at: on.at }] : [];
      }),
    [flying, now],
  );
  const whoLabel = (f: JourneyFlight) => (f.who === "all" ? t.family.now.everyone : new Intl.ListFormat(locale(), { style: "narrow", type: "conjunction" }).format(f.who));

  // ================================================================ a day
  const plan = useDayPlan(date ?? NO_DAY);
  const dayView = useMemo(() => {
    if (!data || !date) return { pins: [] as MapPin[], lines: [], unplotted: [] };
    const { hotel } = nightOf(data, date);
    const v = dayScopeMap(mapStops(plan.stops), index, hotel, hotel && links.item(hotel.id), date);
    // Family's "See details" goes to their own pages (lib/links.ts), never the travelers' feature pages.
    return { ...v, pins: v.pins.map((p) => (p.itemId ? { ...p, href: links.item(p.itemId) ?? p.href } : p)) };
  }, [data, date, plan.stops, index, links]);
  /** The day's stops on the route (for distances): not skipped ones. */
  const stopPins = useMemo(() => dayView.pins.filter((p) => p.id.startsWith("stop-") && !p.muted), [dayView.pins]);
  const cand = useMemo(() => {
    if (!date) return [];
    // A block's places are on the day too (src/shared/blocks.ts): never also in an overlay.
    const refs = plan.stops.flatMap((p) => [p.stop.ref, ...(p.stop.refs ?? [])]);
    return overlayCandidates(index, { cities: dayCities(day?.city, refs, index), exclude: new Set(refs.filter((r): r is string => !!r)), decidedOnly: visitedOnly });
  }, [date, day?.city, plan.stops, index, visitedOnly]);
  const candIds = useMemo(() => new Set(cand.map((c) => c.item.id)), [cand]);
  const overlayCounts = useMemo(() => {
    const m: Record<OverlayId, number> = { food: 0, sights: 0, shopping: 0 };
    for (const c of cand) m[c.layer]++;
    return m;
  }, [cand]);
  const overlayPins = useMemo(() => cand.filter((c) => overlays.has(c.layer)).map((c) => overlayPin(c, links.item(c.item.id) ?? c.item.href)), [cand, overlays, links]);

  // ================================================================ what's plotted
  const basePins = useMemo(() => (date ? [...overlayPins, ...dayView.pins] : visible.map((c) => c.pin)), [date, overlayPins, dayView.pins, visible]);
  // The flights' places are on the map but not in the list under it (nothing there to find or add).
  // The whole trip's pins take the camera's shift (refLng), so they sit in the world copy with the flights' lines.
  const mapPins = useMemo(() => {
    const shown = date ? basePins : basePins.map((p) => ({ ...p, lng: nearLng(p.lng, refLng) }));
    return journey.pins.length ? [...shown, ...journey.pins] : shown;
  }, [date, basePins, journey.pins, refLng]);
  const pins = useMemo(() => (loc.here ? [...mapPins, herePin(loc.here)] : mapPins), [mapPins, loc.here]);
  const lines = date ? dayView.lines : journey.lines.length ? journey.lines : undefined;
  // Each flight and where it goes: the camera frames the flights again when a stop is added or moves (the airport table
  // loading can give a flight drawn straight its connections), not only when a flight comes or goes.
  const journeyKey = flights.map((f) => `${f.id}:${f.stops.map((s) => `${s.key}@${s.pt.join(",")}`).join(">")}`).join(";");

  // --- camera: frame the day or the city when they change, never on a layer toggle or a location update.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reads the pins at those moments only; overlays and layer toggles must not move the camera.
  const baseCamera = useMemo<MapCamera | null>(() => {
    if (!data) return null;
    if (date) {
      // A flight day frames its Portugal part; the far end shows as an edge indicator (components/map/fit.ts).
      const pts = nearPoints(dayView.pins.map((p) => [p.lng, p.lat] as Pt));
      if (pts.length) return { key: `day:${date}`, bounds: pts, maxZoom: 15 };
      const c = cityPt(day?.city);
      return c ? { key: `day:${date}`, bounds: [[c.lng, c.lat]], maxZoom: 12 } : null;
    }
    if (city) {
      const inCity = visible.filter((c) => c.city === city).map((c) => [nearLng(c.pin.lng, refLng), c.pin.lat] as Pt);
      const c = cityPt(city);
      const pts = inCity.length ? inCity : c ? [[nearLng(c.lng, refLng), c.lat] as Pt] : [];
      if (pts.length) return { key: `city:${city}`, bounds: pts, maxZoom: pts.length === 1 ? 12 : 15 };
    }
    const pts = route.length ? route.map((c) => [c.lng!, c.lat!] as Pt) : basePins.map((p) => [p.lng, p.lat] as Pt);
    // Family see the whole journey: the flights from home and back are framed with the route (and with nothing else to frame,
    // everyone does). One longitude range for both, beside the route's centre: never a span round the world.
    if ((isFamily || !pts.length) && flights.length) return { key: `all:${journeyKey}`, bounds: journeyBounds(pts, flights.map((f) => f.path), refLng), maxZoom: 6 };
    return pts.length ? { key: "all", bounds: journeyBounds(pts, [], refLng), maxZoom: 6 } : null;
  }, [date, city, !!data, route.length, dayView.pins.length, journeyKey, refLng]);
  // Location re-centres the camera on the first fix and on a tap (where I was then), for the view it was asked in;
  // later fixes only move the dot.
  const view = date ?? `trip:${city ?? ""}`;
  const here = loc.here;
  const [meCam, setMeCam] = useState<{ n: number; view: string; pending: boolean; at?: Here }>({ n: 0, view: "", pending: false });
  useEffect(() => {
    if (here && meCam.pending) setMeCam((m) => ({ ...m, n: m.n + 1, pending: false, at: here }));
  }, [here, meCam.pending]);
  const camera = useMemo<MapCamera | null>(
    () => (meCam.at && meCam.view === view ? { key: `me:${meCam.n}`, bounds: [[meCam.at.lng, meCam.at.lat]], zoom: 15, maxZoom: 16 } : baseCamera),
    [baseCamera, meCam, view],
  );
  const locate = () => {
    track("map.locate", { detail: loc.on ? "recentre" : "on" });
    if (!loc.on) loc.start();
    setMeCam((m) => (here && loc.on ? { n: m.n + 1, view, pending: false, at: here } : { ...m, view, pending: true }));
  };
  const locateOff = () => {
    loc.stop();
    setMeCam({ n: 0, view: "", pending: false });
  };

  // --- the list: nearest to me, else to the day's stops (or its hotel), else to the city's middle
  const origin = useMemo(() => {
    if (here) return { pts: [here], note: t.map.near.byYou };
    if (date) {
      const pts = stopPins.length ? stopPins : dayView.pins.filter((p) => p.kind === "hotel").slice(0, 1);
      if (pts.length) return { pts, note: t.map.near.byPlan };
      const c = cityPt(day?.city);
      return c ? { pts: [c], note: t.map.near.byCity(c.name) } : { pts: [], note: t.map.near.unsorted };
    }
    const c = cityPt(city);
    return c ? { pts: [c], note: t.map.near.byCity(c.name) } : { pts: [], note: t.map.near.unsorted };
  }, [here, date, stopPins, dayView.pins, day?.city, city, cityPt]);
  const rows = useMemo(() => nearRows(basePins, origin.pts), [basePins, origin]);
  // The whole trip, not sorted by where I am: one group per place, in route order (S-F16). A day, a city or my location
  // already give the list an order a person can use.
  const sections = useMemo<NearSection[] | undefined>(() => {
    if (date || city || here) return undefined;
    const cityOf = new Map(all.map((c) => [c.pin.id, c.city]));
    const order = cityChips.map((c) => c.slug);
    const by = new Map<string, NearSection>();
    for (const row of rows) {
      const slug = cityOf.get(row.pin.id);
      const key = slug && order.includes(slug) ? slug : "";
      if (!by.has(key)) by.set(key, { key: key || "elsewhere", label: key ? cityName(cities, key).en : t.map.elsewhere, rows: [] });
      by.get(key)!.rows.push(row);
    }
    const rank = (k: string) => (k ? order.indexOf(k) : order.length);
    return [...by.entries()].sort((a, b) => rank(a[0]) - rank(b[0])).map(([, v]) => v);
  }, [date, city, here, all, cityChips, rows, cities]);

  // Selecting a pin (on the map or in the list) clears when it goes away.
  useEffect(() => {
    if (selected && !mapPins.some((p) => p.id === selected)) setSelected(null);
  }, [mapPins, selected]);

  /** What a row is, in a word ("Hotel", "Station", "Sight"): the list says it as well as the dot's colour (S-F16). */
  const kindWord = (pin: MapPin): string | undefined => {
    const it = index.get(pin.itemId ?? pin.id);
    if (!it) return undefined;
    if (it.kind === "place") return t.map.placeKind[(it.item as Place).kind] ?? t.map.placeKind.other;
    if (it.kind === "experience") return t.map.expKind[(it.item as Experience).kind] ?? t.map.kind.experience;
    return { hotel: t.map.kind.hotel, restaurant: t.map.kind.food, shop: t.map.kind.shopping, transport: t.map.kind.transport, destination: t.map.kind.city }[it.kind];
  };
  const statusOf = (pin: MapPin): string | undefined => {
    if (pin.id.startsWith("stop-")) {
      const n = t.map.near.stop(Number(pin.number));
      return pin.muted ? `${n} · ${t.map.near.skipped}` : pin.look === "outline" ? `${n} · ${t.map.near.optional}` : n;
    }
    if (date && pin.kind === "hotel" && !candIds.has(pin.id)) return t.itinerary.day.overnight;
    const s = index.get(pin.itemId ?? pin.id)?.status;
    return [kindWord(pin), s && STATUS[s].label].filter(Boolean).join(" · ") || undefined;
  };

  // --- the pin card's extra lines and Add, shared with the list's open row
  const cardInfo = (pin: MapPin) => {
    if (pin.look === "me") return null;
    const out: string[] = [];
    if (here) {
      const tr = estimateTravel(here, pin);
      out.push([t.map.near.fromYou(fmtDistance(distanceKm(here, pin))), tr && travelLabel(tr)].filter(Boolean).join(" · "));
    }
    if (date && !pin.id.startsWith("stop-")) {
      const n = nearest(pin, stopPins.filter((p) => p.id !== pin.id));
      if (n && n.km < 60) out.push(t.map.near.fromStop(fmtDistance(n.km), Number(n.to.number), n.to.label));
    }
    return out.length ? out.map((l) => <p key={l}>{l}</p>) : null;
  };
  const addFor = (pin: MapPin, className?: string) => {
    const item = date && candIds.has(pin.id) ? index.get(pin.id) : undefined;
    return item && date ? <AddToDay item={item} date={date} className={className} /> : null;
  };
  const rowActions = (pin: MapPin) => (
    <>
      <button type="button" onClick={() => setDirections(pin)} className="btn btn-secondary btn-sm">
        <Navigation size={14} aria-hidden /> {t.map.directions}
      </button>
      {pin.href && (
        <button type="button" onClick={() => navigate(pin.href!)} className="btn btn-secondary btn-sm">
          {t.map.seeDetails} <ArrowRight size={14} aria-hidden />
        </button>
      )}
      {addFor(pin)}
    </>
  );
  const dirItem = directions ? index.get(directions.itemId ?? directions.id) : undefined;

  // --- the day picker
  const dayLabel = (d: (typeof days)[number]) => {
    const label = t.map.day.option(fmtDay(d.date), d.city === "transit" ? "" : cityName(cities, d.city).en);
    return d.date === today ? t.map.day.today(label) : label;
  };
  const at = date ? days.findIndex((d) => d.date === date) : -1;
  const prevDay = at > 0 ? days[at - 1].date : null;
  const nextDay = at < days.length - 1 ? days[at + 1].date : null;

  const sectionTitle = here ? t.map.near.nearYou : date ? t.map.near.nearPlan : t.map.near.onMap;
  const focusCity = date ? (day?.city === "transit" ? "" : cityName(cities, day?.city).en) : city ? cityName(cities, city).en : "";

  return (
    <div className="space-y-2">
      <header className="flex flex-wrap items-baseline gap-x-2">
        <h1 className="shrink-0 font-display text-2xl font-medium whitespace-nowrap text-ink lg:text-3xl">
          {t.shell.nav.map.label}
          <PageWord page="map" className="ml-2 text-base text-ink-3" />
        </h1>
        {/* Beside the title, or under it, whole, when it does not fit there (large text, roadmap D.18a). */}
        <p className="hidden min-w-0 text-sm text-ink-3 sm:block">{t.map.lede}</p>
      </header>

      {/* One control for what the map shows (S-F15): the whole trip, one place, or one day; the arrows step through the days.
          The arrows, like the locate button on the map (under MapLibre's px zoom buttons), are icons in a 44px frame that keeps its
          size with large text, leaving the width to the words (roadmap D.18a). */}
      {!blank && (days.length > 0 || cityChips.length > 1) && (
        <div className="flex items-center gap-1">
          <button type="button" onClick={() => prevDay && pickDay(prevDay)} disabled={!prevDay} aria-label={t.map.day.prev} title={t.map.day.prev} {...iconOnly("previous")} className="btn btn-ghost hit grid size-[44px] min-h-[44px] shrink-0 place-items-center p-0">
            <ChevronLeft size={20} aria-hidden />
          </button>
          <label className="relative min-w-0 flex-1 sm:max-w-sm">
            <span className="sr-only">{t.map.day.label}</span>
            <select
              className="field min-h-11 w-full appearance-none truncate bg-none pr-[calc(min(1.25rem,24px)+16px)] font-semibold"
              value={date ?? (city ? `city:${city}` : "trip")}
              onChange={(e) => {
                const v = e.target.value;
                if (v.startsWith("city:")) pickCity(v.slice(5));
                else pickDay(v === "trip" ? null : v);
              }}
            >
              <option value="trip">{t.map.wholeTrip}</option>
              {cityChips.length > 1 && (
                <optgroup label={t.map.scope.places}>
                  {/* The route number, for the places we sleep: the same as the maps' pins (src/shared/nights.ts). */}
                  {cityChips.map((c) => (
                    <option key={c.slug} value={`city:${c.slug}`}>
                      {c.sleep ? `${c.sleep}. ${c.name_en}` : c.name_en}
                    </option>
                  ))}
                </optgroup>
              )}
              {days.length > 0 && (
                <optgroup label={t.map.scope.days}>
                  {days.map((d) => (
                    <option key={d.date} value={d.date}>
                      {dayLabel(d)}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
            {/* The 16px arrow 12px from the edge, and room for it on the right that grows with the text only a little (2.25rem at
                the normal size), so the place or day has the width with large text (roadmap D.18a). */}
            <ChevronDown size={16} aria-hidden className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-ink-3" />
          </label>
          <button
            type="button"
            onClick={() => (date ? nextDay && pickDay(nextDay) : days[0] && pickDay(days[0].date))}
            disabled={(!!date && !nextDay) || days.length === 0}
            aria-label={t.map.day.next}
            title={t.map.day.next}
            {...iconOnly("next")}
            className="btn btn-ghost hit grid size-[44px] min-h-[44px] shrink-0 place-items-center p-0"
          >
            <ChevronRight size={20} aria-hidden />
          </button>
        </div>
      )}

      {/* One row of chips at every width, scrolling sideways when it is longer than the screen. */}
      {date ? (
        cand.length > 0 && (
          <div className="scroll-x -mx-4 flex gap-1.5 px-4 py-1 sm:-mx-6 sm:px-6 lg:mx-0 lg:px-0" role="group" aria-label={t.map.overlays.label}>
            {OVERLAYS.filter((o) => overlayCounts[o] > 0).map((o) => (
              <LayerChip key={o} def={LAYER[o]} label={o === "sights" ? t.map.overlays.sights : LAYER[o].label} on={overlays.has(o)} count={overlayCounts[o]} onClick={() => toggleOverlay(o)} />
            ))}
          </div>
        )
      ) : (
        <div className="scroll-x -mx-4 flex gap-1.5 px-4 py-1 sm:-mx-6 sm:px-6 lg:mx-0 lg:px-0" role="group" aria-label={t.map.layersLabel}>
          {MAP_LAYERS.filter((l) => counts[l.id] > 0 || (l.id === "hotels" && hotelOptions > 0)).map((l) => {
            const on = layers.has(l.id);
            return (
              <span key={l.id} className="contents">
                <LayerChip def={l} label={l.label} on={on} count={counts[l.id]} onClick={() => toggleLayer(l.id)} />
                {l.id === "hotels" && on && hotelOptions > 0 && (
                  <LayerChip def={l} label={t.map.hotelOptions} on={withOptions} count={hotelOptions} outline onClick={() => setOptions(!withOptions)} />
                )}
              </span>
            );
          })}
        </div>
      )}

      {blank && (
        <RoleEmptyState
          words={t.empty.map}
          step={(label, role) => (
            <Link to={role === "owner" ? "/plan/edit" : DROP_IDEA_HREF} className="btn btn-secondary">
              {label}
            </Link>
          )}
        />
      )}
      {!blank && (
      <div className="relative -mx-4 h-[min(58dvh,34rem)] min-h-[18rem] sm:mx-0 lg:h-[min(64dvh,40rem)]">
        {!data && status === "error" ? (
          <LoadError onRetry={reload} className="m-4" />
        ) : !data ? (
          <MapSkeleton className="h-full" bare={phone} />
        ) : (
          <>
            <TripMap
              pins={pins}
              lines={lines}
              pulses={pulses}
              camera={camera}
              selectedId={selected}
              onSelect={setSelected}
              gestures="full"
              bare={phone}
              maxZoom={16}
              padding={56}
              className="h-full"
              localNames
              cardInfo={cardInfo}
              cardActions={(pin) => addFor(pin)}
              fit={date ? "local" : "all"}
              ariaLabel={date ? t.map.dayMap(fmtDay(date)) : t.map.tripMap(city ? (cities.find((c) => c.slug === city)?.name_en ?? city) : undefined)}
            />
            {basePins.length === 0 && (
              <p className="pointer-events-none absolute inset-x-4 top-3 z-10 mx-auto w-fit rounded-full bg-card/95 px-3 py-1.5 text-center text-sm text-ink-2 shadow-card">
                {date ? t.map.noDayPins : layers.size ? t.map.nothingInLayers : t.map.pickLayer}
              </p>
            )}
            {(loc.error || (loc.on && !here)) && (
              <p role="status" className="pointer-events-none absolute inset-x-3 top-3 z-10 mx-auto w-fit max-w-[calc(100%-4.5rem)] rounded-xl bg-card/95 px-3 py-2 text-sm text-ink shadow-card">
                {loc.error ? t.map.here[loc.error] : t.map.here.locating}
              </p>
            )}
            <button
              type="button"
              onClick={locate}
              aria-pressed={loc.on}
              aria-label={loc.on && here ? t.map.here.recentre : t.map.here.locate}
              title={loc.on && here ? t.map.here.recentre : t.map.here.locate}
              {...iconOnly("locate")}
              className={clsx(
                "press absolute top-[112px] right-2.5 z-10 grid size-[44px] place-items-center rounded-xl border shadow-card",
                loc.on ? "border-transparent bg-card text-(--me)" : "border-line bg-card text-ink-2",
              )}
            >
              <LocateFixed size={20} aria-hidden strokeWidth={loc.on ? 2.5 : 2} />
            </button>
          </>
        )}
      </div>
      )}

      {/* The pulse in words: who is in the air now, and between where (also for reduced motion and screen readers). */}
      {flying.length > 0 && (
        <div className="space-y-0.5 text-meta" data-testid="map-in-air">
          {flying.map((f) => (
            <p key={f.id} className="font-semibold text-ink">
              {t.map.journey.inAir(whoLabel(f), t.family.now.flying(f.stops[0].name, f.stops.at(-1)!.name))}
            </p>
          ))}
          <p className="text-ink-3">{t.map.journey.estimate}</p>
        </div>
      )}

      {date && dayView.unplotted.length > 0 && (
        <p className="text-meta text-ink-3">{t.map.notOnMap(dayView.unplotted.map((u) => `${u.n}. ${u.name}`).join(" · "))}</p>
      )}

      {data && rows.length > 0 && (
        <section aria-labelledby="near-title" className="pt-3">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <h2 id="near-title" className="font-display text-lead font-medium text-ink">
              {sectionTitle}
              {focusCity && !here && <span className="text-ink-3"> · {focusCity}</span>}
            </h2>
            {loc.on ? (
              <button type="button" onClick={locateOff} className="btn btn-ghost btn-sm -mr-2">
                {t.map.here.off}
              </button>
            ) : (
              <button type="button" onClick={locate} className="btn btn-ghost btn-sm -mr-2">
                <LocateFixed size={14} aria-hidden /> {t.map.here.useMine}
              </button>
            )}
          </div>
          <p className="mb-2 text-meta text-ink-3">{origin.note}</p>
          <NearList rows={rows} sections={sections} selectedId={selected} onSelect={setSelected} status={statusOf} actions={rowActions} />
        </section>
      )}

      {directions && (
        <DirectionsSheet
          open
          onClose={() => setDirections(null)}
          place={{
            name_en: directions.label,
            name_local: directions.labelLocal ?? dirItem?.name_local,
            address_local: (dirItem?.item as { address_local?: string } | undefined)?.address_local,
            lat: directions.lat,
            lng: directions.lng,
          }}
        />
      )}
    </div>
  );
}
