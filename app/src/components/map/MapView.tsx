/**
 * MapLibre implementation behind <TripMap/> (components/Map.tsx). Lazy-loaded.
 *
 * - OpenFreeMap vector tiles with English-only labels (Chinese stays in the pin card).
 * - DOM pins (numbers or icons), diffed by id so unchanged pins don't re-animate.
 * - Pin names are DOM labels inside each pin's marker, placed by lib/label-placement.ts (the same engine as the Home
 *   and family route maps): beside the pin on whichever side is free, never over another label, a pin, the zoom
 *   buttons or the attribution, and always wholly inside the map. When there's no room the least important label
 *   is dropped (its pin keeps the name on hover and in its aria-label). Placed again after every move/zoom/resize
 *   (debounced, on moveend: labels ride with their pins while the camera moves, so nothing flickers).
 *   MapLibre's own symbol collision can't keep labels inside the viewport or off our HTML controls, and canvas
 *   labels are invisible to screen readers and tests.
 * - `fit="local"` (day maps): a flight's far end (Faraway) isn't framed; it shows as an edge indicator.
 * - Clicking a pin opens <PinCard/>: a MapLibre popup on sm+ screens, a bottom
 *   card over the map on phones. Directions opens the shared DirectionsSheet.
 * - Optional controlled camera (`camera`) with interruptible two-step moves.
 * - Cooperative gestures by default, so inline maps never trap page scroll.
 */
import clsx from "clsx";
import { AnimatePresence, m } from "motion/react";
import { prefersReducedMotion, useReducedMotion } from "@/lib/reduce-motion";
import {
  LngLatBounds,
  Map as MLMap,
  Marker,
  NavigationControl,
  Popup,
  setWorkerUrl,
  type GeoJSONSource,
  type StyleSpecification,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { keepCreditSmall } from "./credit";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { t } from "@/i18n";
import { cityName, KIND_META, useCities, useItemIndex } from "@/lib/items";
import type { TransportLeg } from "@/shared/schema";
import { useOptionalPeople } from "@/lib/people";
import { useTheme } from "@/lib/theme";
import { DirectionsSheet } from "../DirectionsSheet";
import { useMedia } from "../explore/ViewToggle";
import { PHONE } from "@/lib/breakpoints";
import { placeLabels, type LabelRequest, type Rect } from "@/lib/label-placement";
import { mapLabelOf } from "@/shared/map-label";
import { edgeArrow, edgeSpot, splitFar } from "./fit";
import { pinIconSvg } from "./icons";
import { PinCard, type PinCardData } from "./PinCard";
import { describeItem } from "./pinInfo";
import { markerElement } from "./touch";
import type { MapLine, MapPin, MapProps } from "./types";
import { pointAlong } from "@/lib/geo";
import { tripSettings } from "@/shared/trip-settings";
import { NEUTRAL_THEME } from "@/shared/theme-presets";
import { CJK_COMPAT, CJK_RADICALS_TO_IDEOGRAPHS, CJK_SYMBOLS, FULLWIDTH, cjk } from "@/lib/cjk";

setWorkerUrl(workerUrl);

const STYLE_URL = { light: "https://tiles.openfreemap.org/styles/positron", dark: "https://tiles.openfreemap.org/styles/dark" };
const FALLBACK_STYLE = "https://tiles.openfreemap.org/styles/liberty";


const styleCache = new Map<string, Promise<StyleSpecification>>();

/** Fetch a style and rewrite place/POI labels to English (falling back to the latin / local name). */
function loadStyle(url: string): Promise<StyleSpecification> {
  if (!styleCache.has(url)) {
    styleCache.set(
      url,
      fetch(url)
        .then((r) => {
          if (!r.ok) throw new Error(`style ${r.status}`);
          return r.json() as Promise<StyleSpecification>;
        })
        .then(englishLabels)
        .catch((e) => {
          styleCache.delete(url);
          if (url === FALLBACK_STYLE) throw e;
          return loadStyle(FALLBACK_STYLE);
        }),
    );
  }
  return styleCache.get(url)!;
}

function englishLabels(style: StyleSpecification): StyleSpecification {
  const en = ["coalesce", ["get", "name:en"], ["get", "name_en"], ["get", "name:latin"], ["get", "name"]];
  const layers = style.layers.map((l) => {
    if (l.type !== "symbol" || !("source-layer" in l)) return l;
    if (!["place", "poi", "aerodrome_label", "water_name", "transportation_name", "mountain_peak", "park"].includes(l["source-layer"] ?? "")) return l;
    if (!l.layout?.["text-field"]) return l;
    return { ...l, layout: { ...l.layout, "text-field": en } } as typeof l;
  });
  return { ...style, layers } as StyleSpecification;
}

/** Resolve "var(--positive)" to a concrete colour for WebGL paint properties. */
function resolveColor(c: string | undefined, fallback = "--accent"): string {
  const v = c ?? `var(${fallback})`;
  const m = v.match(/^var\((--[\w-]+)\)$/);
  if (!m) return v;
  return getComputedStyle(document.documentElement).getPropertyValue(m[1]).trim() || NEUTRAL_THEME.light.accent;
}

/** One pass of a flight's pulse along its line: slow, so it reads as "on the way", not as an alert. */
const PULSE_MS = 7000;
const reducedMotion = prefersReducedMotion;
const pinColor = (p: MapPin) => p.color ?? (p.kind ? KIND_META[p.kind].pin : "var(--accent)");
const hasLabel = (p: MapPin) => p.look !== "me" && (p.showLabel ?? (p.number != null && p.size !== "sm"));
/**
 * Which labels win when there isn't room (lower first): the open pin, then the numbered stops in order, then other
 * labelled pins, then options and skipped stops, then small context dots. A pin's own `labelPriority` overrides.
 */
const labelRank = (p: MapPin, selected: boolean) =>
  selected ? 0 : (p.labelPriority ?? (p.number != null ? 1 + (Number(p.number) || 0) / 1000 : p.size === "sm" ? 4 : p.look === "outline" || p.muted ? 3 : 2));
/** Rendered pin diameter in px (keep in step with .map-pin in index.css). */
const pinPx = (p: MapPin) => (p.look === "me" ? 18 : p.size === "sm" ? 10 : p.number != null ? 26 : p.icon ? 26 : 14);

// ------------------------------------------------------------------ lines
interface LineFC {
  type: "FeatureCollection";
  features: {
    type: "Feature";
    properties: { id: string; color: string; dashed: boolean; width: number; opacity: number };
    geometry: { type: "LineString"; coordinates: number[][] };
  }[];
}

function linesToFC(lines: MapLine[], progress: number[] | null): LineFC {
  return {
    type: "FeatureCollection",
    features: lines
      .map((l, i) => {
        const p = progress ? progress[i] : 1;
        let coords = l.coordinates;
        if (p <= 0) coords = [];
        else if (p < 1) {
          const n = coords.length - 1;
          const f = p * n;
          const k = Math.floor(f);
          const t = f - k;
          const a = coords[k];
          const b = coords[Math.min(k + 1, n)];
          coords = [...coords.slice(0, k + 1), [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]];
        }
        return {
          type: "Feature" as const,
          properties: { id: l.id, color: resolveColor(l.color), dashed: !!l.dashed, width: l.width ?? 2.5, opacity: l.opacity ?? 1 },
          geometry: { type: "LineString" as const, coordinates: coords },
        };
      })
      .filter((f) => f.geometry.coordinates.length >= 2),
  };
}

function addLineLayers(map: MLMap, data: LineFC) {
  if (map.getSource("trip-lines")) {
    (map.getSource("trip-lines") as GeoJSONSource).setData(data);
    return;
  }
  const before = undefined;
  map.addSource("trip-lines", { type: "geojson", data });
  map.addLayer(
    {
      id: "trip-lines-casing",
      type: "line",
      source: "trip-lines",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": resolveColor("var(--paper)"), "line-width": ["+", ["get", "width"], 3], "line-opacity": ["*", 0.8, ["get", "opacity"]] },
      filter: ["!", ["get", "dashed"]],
    },
    before,
  );
  map.addLayer(
    {
      id: "trip-lines-solid",
      type: "line",
      source: "trip-lines",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": ["get", "color"], "line-width": ["get", "width"], "line-opacity": ["get", "opacity"] },
      filter: ["!", ["get", "dashed"]],
    },
    before,
  );
  map.addLayer(
    {
      id: "trip-lines-dashed",
      type: "line",
      source: "trip-lines",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": ["get", "color"], "line-width": ["get", "width"], "line-dasharray": [1.5, 2], "line-opacity": ["get", "opacity"] },
      filter: ["get", "dashed"],
    },
    before,
  );
}

// ------------------------------------------------------------------ pin labels
/** Map labels are English and short: drop Chinese characters and trailing "(…)" asides (both stay in the card). */
const mapLabel = (s: string) =>
  s
    .replace(cjk([CJK_RADICALS_TO_IDEOGRAPHS, CJK_COMPAT, CJK_SYMBOLS, FULLWIDTH], "+", "g"), " ")
    .replace(/\s*[(（][^)）]*[)）]\s*$/, "")
    .replace(/\s{2,}/g, " ")
    .trim() || s;

/** Show or hide the basemap's town and city names (not countries or regions). */
function setBasemapPlaces(map: MLMap, show: boolean) {
  for (const l of map.getStyle()?.layers ?? []) {
    if (l.type !== "symbol" || !("source-layer" in l) || l["source-layer"] !== "place" || /country|state|continent/.test(l.id)) continue;
    map.setLayoutProperty(l.id, "visibility", show ? "visible" : "none");
  }
}

// ------------------------------------------------------------------ camera
type Pt = [number, number];
type Pad = { top: number; right: number; bottom: number; left: number };
function frame(map: MLMap, pts: Pt[], o: { padding: Pad; maxZoom: number; duration: number; linear?: boolean; zoom?: number }) {
  if (!pts.length) return;
  const b = new LngLatBounds();
  pts.forEach((p) => b.extend(p));
  const sw = b.getSouthWest();
  const ne = b.getNorthEast();
  if (Math.abs(ne.lng - sw.lng) < 1e-4 && Math.abs(ne.lat - sw.lat) < 1e-4) {
    // A single point: fitBounds on zero-size bounds is degenerate, so centre on it.
    const opts = { center: b.getCenter(), zoom: Math.min(o.maxZoom, o.zoom ?? 13), duration: o.duration, essential: false };
    if (!o.duration) map.jumpTo(opts);
    else if (o.linear) map.easeTo(opts);
    else map.flyTo(opts);
    return;
  }
  map.fitBounds(b, { padding: o.padding, maxZoom: o.maxZoom, duration: o.duration, linear: !!o.linear, essential: false });
}

// ------------------------------------------------------------------ component
interface MarkerRec {
  marker: Marker;
  el: HTMLButtonElement;
  inner: HTMLElement;
  sig: string;
  pin: MapPin;
  /** The name beside the pin (placed by layoutLabels). */
  label?: HTMLElement;
  /** The label's measured size: measured again when the label's box changes size (the reader's text size, roadmap D.18a). */
  size?: { w: number; h: number };
}
/** A far pin shown at the map's edge (fit="local"). */
interface EdgeChip {
  id: string;
  x: number;
  y: number;
  arrow: string;
  label: string;
}
const chipSize = (label: string) => ({ w: Math.round(34 + label.length * 6.4), h: 26 });
/**
 * Which pin is drawn on top where two overlap: the open one, then the plan's numbered stops, then filled pins, and last
 * the outlined or faded ones (options, optional and skipped stops), so a skipped stop never hides the stop beside it.
 */
const pinLayer = (p: MapPin, selected: boolean) => (selected ? "3" : p.muted || p.look === "outline" ? "" : p.number != null ? "2" : "1");
const sigOf = (p: MapPin) => [pinColor(p), p.number ?? "", p.icon ?? "", p.size ?? "", p.muted ? 1 : 0, p.look ?? "", p.label, p.mapLabel ?? ""].join("|");
/** The name on the map: the pin's own short label, else its label shortened (src/shared/map-label.ts). The tap card and aria-label keep the full one. */
const shortName = (p: MapPin) => p.mapLabel ?? mapLabelOf(mapLabel(p.label));

export default function MapView({
  pins = [],
  lines = [],
  pulses = [],
  selectedId = null,
  onSelect,
  onDetails,
  animateLines = false,
  drawDuration = 2400,
  className,
  maxZoom = 14,
  selectZoom = 14,
  padding = 48,
  ariaLabel,
  gestures = "cooperative",
  camera,
  bare = false,
  localNames = false,
  cardInfo,
  cardActions,
  fit = "all",
  basemapPlaces = true,
}: MapProps) {
  const ref = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MLMap | null>(null);
  const markers = useRef(new Map<string, MarkerRec>());
  const popupRef = useRef<Popup | null>(null);
  const [popupEl] = useState(() => (typeof document !== "undefined" ? document.createElement("div") : null));
  const linesRef = useRef<LineFC | null>(null);
  const linesPropRef = useRef(lines);
  linesPropRef.current = lines;
  const pinsRef = useRef<MapPin[]>(pins);
  pinsRef.current = pins;
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const navigate = useNavigate();
  const isFamily = useOptionalPeople()?.isFamily ?? false;
  const { resolved } = useTheme();
  const index = useItemIndex();
  const cities = useCities();
  const phone = useMedia(PHONE);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [cardId, setCardId] = useState<string | null>(null);
  const cardIdRef = useRef(cardId);
  cardIdRef.current = cardId;
  const highlighted = selectedId ?? cardId;
  const highlightedRef = useRef(highlighted);
  highlightedRef.current = highlighted;
  const [directions, setDirections] = useState<MapPin | null>(null);
  const camToken = useRef(0);
  const clicked = useRef<string | null>(null);
  const [edges, setEdges] = useState<EdgeChip[]>([]);
  const edgesRef = useRef(edges);
  edgesRef.current = edges;
  /** fit="local": the pins at a flight's far end (not framed; shown as edge indicators when off screen). */
  const farIds = useMemo(() => {
    if (fit !== "local") return new Set<string>();
    const real = pins.filter((p) => p.look !== "me");
    const { far } = splitFar(real.map((p) => [p.lng, p.lat] as [number, number]));
    return new Set([...far].map((i) => real[i].id));
  }, [fit, pins]);
  const farRef = useRef(farIds);
  farRef.current = farIds;
  /** An edge indicator names the place, not the stop: "Faraway" for the flight that leaves from there. */
  const farNames = useMemo(() => {
    const out = new Map<string, string>();
    for (const p of pins) {
      if (!farIds.has(p.id)) continue;
      const it = index.get(p.itemId ?? p.id);
      const leg = it?.kind === "transport" ? (it.item as TransportLeg) : undefined;
      if (leg?.from_lat != null && leg.to_lat != null && leg.from_lng != null && leg.to_lng != null) {
        const atFrom = Math.hypot(p.lat - leg.from_lat, p.lng - leg.from_lng) <= Math.hypot(p.lat - leg.to_lat, p.lng - leg.to_lng);
        out.set(p.id, cityName(cities, atFrom ? leg.from_city : leg.to_city).en);
      } else out.set(p.id, mapLabel(p.label));
    }
    return out;
  }, [pins, farIds, index, cities]);
  const farNamesRef = useRef(farNames);
  farNamesRef.current = farNames;

  /** Frame padding: `padding` (at most a sixth of the map), plus room at the sides on a wide map, where most labels go. */
  const padFor = (): Pad => {
    const W = ref.current?.clientWidth ?? 300;
    const H = ref.current?.clientHeight ?? 300;
    const p = Math.min(padding, Math.min(W, H) / 6);
    const side = p + (W > 480 ? Math.min(56, W * 0.07) : 0);
    return { top: p, bottom: p, left: side, right: side };
  };

  const closeCard = () => setCardId(null);

  /**
   * Place every pin's label (lib/label-placement.ts) for the current view. Reads refs only, so it's stable. One read
   * pass (sizes, control boxes, projections), then one write pass (transforms, classes).
   */
  const layoutLabels = useCallback(() => {
    const map = mapRef.current;
    const box = ref.current;
    if (!map || !box) return;
    const W = box.clientWidth;
    const H = box.clientHeight;
    if (!W || !H) return;
    const recs = [...markers.current.values()];
    // --- read
    for (const r of recs) if (r.label && !r.size) r.size = { w: Math.ceil(r.label.offsetWidth), h: Math.ceil(r.label.offsetHeight) };
    const base = box.getBoundingClientRect();
    const rel = (b: DOMRect): Rect => ({ x0: b.left - base.left, y0: b.top - base.top, x1: b.right - base.left, y1: b.bottom - base.top });
    const host = box.closest("[data-map-host]") ?? box.parentElement;
    const obstacles = [...box.querySelectorAll(".maplibregl-ctrl"), ...(host?.querySelectorAll("[data-map-obstacle]") ?? [])]
      .map((el) => rel(el.getBoundingClientRect()))
      .filter((r) => r.x1 > r.x0 && r.y1 > r.y0);
    const sel = highlightedRef.current;
    const at = new Map(recs.map((r) => [r.pin.id, map.project([r.pin.lng, r.pin.lat])]));
    // Far pins off screen: an edge indicator each (fit="local").
    const chips: EdgeChip[] = [];
    for (const r of recs) {
      if (!farRef.current.has(r.pin.id)) continue;
      const p = at.get(r.pin.id)!;
      if (p.x >= 0 && p.x <= W && p.y >= 0 && p.y <= H) continue;
      const label = farNamesRef.current.get(r.pin.id) ?? mapLabel(r.pin.label);
      const { w, h } = chipSize(label);
      const spot = edgeSpot(p.x, p.y, W, H, w, h, 10);
      chips.push({ id: r.pin.id, x: Math.round(spot.x), y: Math.round(spot.y), arrow: edgeArrow(p.x - W / 2, p.y - H / 2), label });
      obstacles.push({ x0: spot.x, y0: spot.y, x1: spot.x + w, y1: spot.y + h });
    }
    const zoom = map.getZoom();
    const points = recs.map((r) => {
      const p = at.get(r.pin.id)!;
      return { id: r.pin.id, x: p.x, y: p.y, r: (pinPx(r.pin) * (r.pin.id === sel ? 1.25 : 1)) / 2 + 1 };
    });
    const requests: LabelRequest[] = recs.flatMap((r) => {
      const p = r.pin;
      if (!r.label || !r.size) return [];
      // Route-level pins (numbered, cities, ranked) are named at every zoom; other places once you're in a city.
      const lo = p.number != null || p.kind === "destination" || p.labelPriority != null;
      if (p.id !== sel && !(hasLabel(p) && (lo || zoom >= 7))) return [];
      const q = at.get(p.id)!;
      return [{ id: p.id, x: q.x, y: q.y, r: (pinPx(p) * (p.id === sel ? 1.25 : 1)) / 2, sizes: [r.size], priority: labelRank(p, p.id === sel) }];
    });
    const placed = new Map(placeLabels(requests, { bounds: { x0: 4, y0: 4, x1: W - 4, y1: H - 4 }, obstacles, points, gap: 4 }).map((p) => [p.id, p]));
    // --- write
    for (const r of recs) {
      const pl = placed.get(r.pin.id);
      r.el.classList.toggle("has-label", !!pl?.visible);
      if (!r.label) continue;
      if (!pl?.visible || !pl.box) {
        r.label.classList.remove("is-placed");
        continue;
      }
      const q = at.get(r.pin.id)!;
      r.label.style.transform = `translate(${Math.round(pl.box.x0 - q.x)}px, ${Math.round(pl.box.y0 - q.y)}px)`;
      r.label.dataset.anchor = pl.anchor;
      r.label.classList.add("is-placed");
    }
    const key = (c: EdgeChip[]) => c.map((x) => `${x.id}:${x.x}:${x.y}:${x.arrow}`).join("|");
    if (key(chips) !== key(edgesRef.current)) setEdges(chips);
  }, []);

  const layoutTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** Debounced: one placement after the camera settles (moveend) or the pins/selection/size change. */
  const scheduleLayout = useCallback(
    (delay = 40) => {
      clearTimeout(layoutTimer.current);
      layoutTimer.current = setTimeout(() => {
        const map = mapRef.current;
        if (!map || map.isMoving()) return; // the move's own moveend places them
        requestAnimationFrame(layoutLabels);
      }, delay);
    },
    [layoutLabels],
  );

  // The labels are in rem, so they change size with the reader's text size (roadmap D.18a): a label whose box no longer
  // matches its measured size is measured again and every label placed again, as the Home route map does (useMeasuredLabels).
  const labelObserver = useRef<ResizeObserver | null>(null);
  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const resized = new Set(entries.map((e) => e.target));
      let changed = false;
      for (const r of markers.current.values()) {
        if (!r.label || !r.size || !resized.has(r.label)) continue;
        if (Math.ceil(r.label.offsetWidth) === r.size.w && Math.ceil(r.label.offsetHeight) === r.size.h) continue;
        r.size = undefined;
        changed = true;
      }
      if (changed) scheduleLayout();
    });
    labelObserver.current = ro;
    return () => {
      ro.disconnect();
      labelObserver.current = null;
    };
  }, [scheduleLayout]);

  /** Phones: keep the pin above the bottom card. */
  const ensureVisible = useCallback((pin: MapPin) => {
    const map = mapRef.current;
    const box = ref.current;
    if (!map || !box || !matchMedia(PHONE).matches) return;
    const h = box.clientHeight;
    const cardH = Math.min(220, h * 0.6);
    const p = map.project([pin.lng, pin.lat]);
    if (p.y < h - cardH - 16 && p.y > 24) return;
    const dy = p.y - (h - cardH) / 2;
    map.panBy([0, dy], { duration: reducedMotion() ? 0 : 300, essential: false });
  }, []);

  // --- create map once
  // biome-ignore lint/correctness/useExhaustiveDependencies: run once; the theme effect below swaps styles and `gestures` only applies at construction.
  useEffect(() => {
    let cancelled = false;
    let map: MLMap | null = null;
    let stopCreditWatch: (() => void) | undefined;
    loadStyle(STYLE_URL[resolved])
      .then((style) => {
        if (cancelled || !ref.current) return;
        map = new MLMap({
          container: ref.current,
          style: structuredClone(style),
          center: tripSettings().map.home.center,
          zoom: tripSettings().map.home.zoom,
          attributionControl: { compact: true },
          cooperativeGestures: gestures !== "full",
          fadeDuration: 150,
          dragRotate: false,
          pitchWithRotate: false,
          locale: t.map.controls,
          localIdeographFontFamily: "'PingFang SC', 'Noto Sans SC', 'Microsoft YaHei', sans-serif",
        });
        map.touchZoomRotate.disableRotation();
        // OpenFreeMap's style occasionally references this optional POI sprite
        // without shipping it. A transparent fallback prevents repeated console
        // warnings while keeping the base-map label layer intact.
        map.on("styleimagemissing", (event) => {
          if (event.id === "circle-11" && !map?.hasImage(event.id)) {
            map?.addImage(event.id, { width: 1, height: 1, data: new Uint8Array(4) });
          }
        });
        map.addControl(new NavigationControl({ showCompass: false }), "top-right");
        stopCreditWatch = keepCreditSmall(ref.current);
        map.on("load", () => {
          if (cancelled || !map) return;
          setReady(true);
        });
        map.on("moveend", () => scheduleLayout());
        map.on("resize", () => scheduleLayout(80));
        map.on("click", (e) => {
          if ((e.originalEvent.target as HTMLElement).closest(".maplibregl-marker, .pin-card")) return;
          if (cardIdRef.current) setCardId(null);
          onSelectRef.current?.(null);
        });
        // A drag / wheel / pinch cancels any pending step of a controlled camera move.
        map.on("movestart", (e) => {
          if ((e as { originalEvent?: Event }).originalEvent) camToken.current++;
        });
        mapRef.current = map;
        if (import.meta.env.DEV) (ref.current as HTMLElement & { __map?: MLMap }).__map = map;
      })
      .catch(() => !cancelled && setFailed(true));
    // Web fonts change the labels' sizes: measure again once they're in.
    document.fonts?.ready.then(() => {
      if (cancelled) return;
      for (const r of markers.current.values()) r.size = undefined;
      scheduleLayout();
    });
    return () => {
      cancelled = true;
      stopCreditWatch?.();
      clearTimeout(layoutTimer.current);
      popupRef.current?.remove();
      map?.remove();
      mapRef.current = null;
      markers.current.clear();
    };
  }, []);

  // --- theme switch: swap style, re-add our layers
  const themeRef = useRef(resolved);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || themeRef.current === resolved) return;
    themeRef.current = resolved;
    loadStyle(STYLE_URL[resolved]).then((style) => {
      map.setStyle(structuredClone(style), { diff: false });
      map.once("style.load", () => {
        setBasemapPlaces(map, basemapPlacesRef.current);
        // Current lines, not the ones from when the swap started (the style loads async).
        if (linesRef.current) addLineLayers(map, linesToFC(linesPropRef.current, null));
      });
    });
  }, [resolved, ready]);

  // --- the basemap's own town names: hidden where our pins name every place (the whole-trip maps)
  const basemapPlacesRef = useRef(basemapPlaces);
  basemapPlacesRef.current = basemapPlaces;
  useEffect(() => {
    const map = mapRef.current;
    if (map && ready) setBasemapPlaces(map, basemapPlaces);
  }, [ready, basemapPlaces]);

  // --- lines (+ progressive draw)
  const linesKey = useMemo(() => lines.map((l) => `${l.id}:${l.coordinates.join(";")}:${l.dashed}:${l.color}:${l.width}:${l.opacity}`).join("|"), [lines]);
  const drawn = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `linesKey` stands in for `lines` so a new array with the same content doesn't redraw.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    // Only the first draw animates; later changes (e.g. the itinerary's day path) just update.
    const animate = animateLines && !drawn.current && !reducedMotion() && lines.length > 0;
    if (lines.length) drawn.current = true;
    if (!animate) {
      linesRef.current = linesToFC(lines, null);
      addLineLayers(map, linesRef.current);
      return;
    }
    // Each line gets a share of the duration proportional to its length.
    const lens = lines.map((l) => l.coordinates.reduce((s, c, i, a) => (i ? s + Math.hypot(c[0] - a[i - 1][0], c[1] - a[i - 1][1]) : 0), 0) || 1);
    const total = lens.reduce((a, b) => a + b, 0);
    const starts: number[] = [];
    lens.reduce((acc, l) => (starts.push(acc), acc + l / total), 0);
    const ease = (t: number) => 1 - Math.pow(1 - t, 3);
    let raf = 0;
    let t0 = 0;
    const delay = 250;
    const frameFn = (ts: number) => {
      if (!t0) t0 = ts;
      const t = Math.min(1, Math.max(0, (ts - t0 - delay) / drawDuration));
      const e = ease(t);
      const progress = lines.map((_, i) => Math.min(1, Math.max(0, (e - starts[i]) / (lens[i] / total))));
      linesRef.current = linesToFC(lines, progress);
      addLineLayers(map, linesRef.current);
      if (t < 1) raf = requestAnimationFrame(frameFn);
    };
    raf = requestAnimationFrame(frameFn);
    return () => {
      cancelAnimationFrame(raf);
      // Interrupted mid-draw: show the full lines.
      linesRef.current = linesToFC(lines, null);
      if (mapRef.current?.getSource("trip-lines")) addLineLayers(map, linesRef.current);
    };
  }, [ready, linesKey, animateLines, drawDuration]);

  // --- pulses: a flight under way. A small radial pulse (the family map's own, .journey-pulse) travels its line slowly and
  // repeats; the quiet dot marks the estimated position. Markers moved in an animation frame, no React state; the browser
  // stops the frames while the page is hidden. Reduced motion: the dot only.
  // The travelling pulse restarts only when the set of flights changes; the estimated position moves on its own (below).
  const pulsesKey = useMemo(() => pulses.map((p) => `${p.id}:${p.coordinates.length}:${p.coordinates[0]?.join(",")}:${p.coordinates.at(-1)?.join(",")}`).join("|"), [pulses]);
  const atKey = pulses.map((p) => `${p.id}:${p.at?.join(",") ?? ""}`).join("|");
  const pulsesRef = useRef(pulses);
  pulsesRef.current = pulses;
  const hereMarkers = useRef(new Map<string, Marker>());
  // The effective preference (the system's, or the local preview's override), so turning it on while a pulse runs cancels the loop and turning it off starts one.
  const reduceNow = useReducedMotion();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `pulsesKey` stands in for `pulses`.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !pulses.length) return;
    const made: Marker[] = [];
    const moving: { marker: Marker; path: [number, number][] }[] = [];
    for (const p of pulses) {
      const here = document.createElement("span");
      here.className = "map-flight-here";
      here.setAttribute("aria-hidden", "true");
      const hereMarker = new Marker({ element: here, anchor: "center" }).setLngLat(p.at ?? p.coordinates[0]);
      if (p.at) hereMarker.addTo(map);
      hereMarkers.current.set(p.id, hereMarker);
      made.push(hereMarker);
      if (reduceNow || p.coordinates.length < 2) continue;
      const el = document.createElement("span");
      el.className = "map-flight-pulse";
      el.setAttribute("aria-hidden", "true");
      for (const c of ["journey-pulse", "journey-pulse journey-pulse-late", "map-flight-pulse-core"]) {
        const ring = document.createElement("span");
        ring.className = c;
        el.append(ring);
      }
      const marker = new Marker({ element: el, anchor: "center" }).setLngLat(p.coordinates[0]).addTo(map);
      made.push(marker);
      moving.push({ marker, path: p.coordinates });
    }
    let raf = 0;
    const start = performance.now();
    const tick = (ts: number) => {
      const t = (((ts - start) % PULSE_MS) + PULSE_MS) % PULSE_MS / PULSE_MS;
      // Eased in and out within each pass, so it sets off and arrives gently.
      const share = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      for (const m of moving) m.marker.setLngLat(pointAlong(m.path, share));
      raf = requestAnimationFrame(tick);
    };
    if (moving.length) raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      for (const m of made) m.remove();
      hereMarkers.current.clear();
    };
  }, [ready, pulsesKey, reduceNow]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `atKey` stands in for the pulses' positions.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    for (const p of pulsesRef.current) {
      const m = hereMarkers.current.get(p.id);
      if (!m) continue;
      if (p.at) m.setLngLat(p.at).addTo(map);
      else m.remove();
    }
  }, [ready, atKey]);

  // --- pins (DOM markers, diffed by id) + label source
  const pinsKey = useMemo(() => pins.map((p) => `${p.id}:${p.lat}:${p.lng}:${sigOf(p)}:${p.showLabel ?? ""}:${p.kind ?? ""}`).join("|"), [pins]);
  const keyboardPin = highlighted ?? pins[0]?.id;
  const firstPins = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `pinsKey` stands in for `pins`; the highlight/tab stop is re-applied by the selection effect.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const reduce = reducedMotion();
    const next = new Map(pins.map((p) => [p.id, p]));
    for (const [id, rec] of markers.current)
      if (!next.has(id) || rec.sig !== sigOf(next.get(id)!)) {
        rec.marker.remove();
        if (rec.label) labelObserver.current?.unobserve(rec.label);
        markers.current.delete(id);
      }
    let added = 0;
    pins.forEach((pin) => {
      const existing = markers.current.get(pin.id);
      if (existing) {
        existing.pin = pin;
        const ll = existing.marker.getLngLat();
        if (ll.lat !== pin.lat || ll.lng !== pin.lng) existing.marker.setLngLat([pin.lng, pin.lat]);
        return;
      }
      // A 44 px button that takes the tap, the pin drawn in its middle (map/touch.ts).
      const el = markerElement();
      // Keep the map itself to one tab stop; the explicit browser below exposes
      // every location without making keyboard users tab through every pin.
      el.tabIndex = pin.id === keyboardPin ? 0 : -1;
      el.setAttribute("aria-label", pin.number != null ? `${pin.number}. ${pin.label}` : pin.label);
      const inner = document.createElement("span");
      const animate = !reduce && pin.size !== "sm";
      const me = pin.look === "me";
      if (me) el.tabIndex = -1;
      inner.className = clsx(
        "map-pin",
        me ? "is-me" : pin.size === "sm" ? "is-small" : pin.number != null ? "" : pin.icon ? "has-icon" : "is-dot",
        pin.look === "outline" && "is-outline",
        pin.muted && "is-muted",
        animate && !me && "map-pin-drop",
      );
      inner.style.setProperty("--pin", pinColor(pin));
      if (animate) inner.style.animationDelay = `${Math.min(added++, 10) * (firstPins.current ? 30 : 20)}ms`;
      if (pin.number != null) inner.textContent = String(pin.number);
      else if (pin.icon && pin.size !== "sm") inner.innerHTML = pinIconSvg(pin.icon, 14);
      el.append(inner);
      let label: HTMLElement | undefined;
      if (!me) {
        // The name on hover / keyboard focus, for a pin whose label had no room (hidden while the label shows).
        const tip = document.createElement("span");
        tip.className = "map-pin-tip";
        tip.textContent = mapLabel(pin.label);
        tip.setAttribute("aria-hidden", "true");
        el.append(tip);
        // The label beside the pin: placed (or left hidden) by layoutLabels.
        label = document.createElement("span");
        label.className = clsx("map-label", pin.size === "sm" && "is-minor");
        label.textContent = shortName(pin);
        label.setAttribute("aria-hidden", "true");
        label.dataset.mapLabel = "";
        el.append(label);
        labelObserver.current?.observe(label);
      }
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        if (me) return;
        const rec = markers.current.get(pin.id);
        clicked.current = pin.id;
        setCardId(pin.id);
        onSelectRef.current?.(pin.id);
        if (rec) ensureVisible(rec.pin);
      });
      const marker = new Marker({ element: el, anchor: "center" }).setLngLat([pin.lng, pin.lat]).addTo(map);
      markers.current.set(pin.id, { marker, el, inner, sig: sigOf(pin), pin, label });
    });
    firstPins.current = false;
    // The open card's pin went away: close it.
    if (cardIdRef.current && !next.has(cardIdRef.current)) setCardId(null);
    scheduleLayout(0);
    markers.current.forEach(({ inner, el, pin }, id) => {
      inner.classList.toggle("is-selected", id === highlighted);
      el.style.zIndex = pinLayer(pin, id === highlighted);
      el.tabIndex = id === keyboardPin ? 0 : -1;
    });
  }, [ready, pinsKey]);

  // --- fit bounds when the set of pins/lines changes (uncontrolled maps only)
  const fitted = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-fit only when the pin/line content changes, not on new arrays or padding/zoom props.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || camera !== undefined) return;
    const all: Pt[] = [...pins.map((p) => [p.lng, p.lat] as Pt), ...lines.flatMap((l) => l.coordinates)];
    // fit="local": leave a flight's far end out of the frame (it shows as an edge indicator).
    const isFar = fit === "local" ? splitFar(pins.filter((p) => p.look !== "me").map((p) => [p.lng, p.lat] as Pt)).isFar : () => false;
    // A line reaching the far end (the flight) isn't framed at all: its near half would still pull the frame across the sea.
    const pts = [...pins.map((p) => [p.lng, p.lat] as Pt), ...lines.filter((l) => !l.coordinates.some(isFar)).flatMap((l) => l.coordinates)].filter((p) => !isFar(p));
    if (!all.length) return;
    if (!pts.length) return;
    frame(map, pts, { padding: padFor(), maxZoom, duration: fitted.current && !reducedMotion() ? 600 : 0 });
    fitted.current = true;
  }, [ready, pinsKey, linesKey]);

  // --- controlled camera: interrupt, optionally frame `via`, then frame `bounds`
  const camFirst = useRef(true);
  const camKey = camera?.key;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a move starts only when `camera.key` changes; a new camera object with the same key must not restart it.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !camera || !camera.bounds.length) return;
    const token = ++camToken.current;
    map.stop();
    const pad = padFor();
    const mz = camera.maxZoom ?? maxZoom;
    const jump = reducedMotion() || camFirst.current;
    camFirst.current = false;
    if (jump) {
      frame(map, camera.bounds, { padding: pad, maxZoom: mz, duration: 0, zoom: camera.zoom });
      return;
    }
    if (!camera.via?.length) {
      frame(map, camera.bounds, { padding: pad, maxZoom: mz, duration: camera.mode === "ease" ? 650 : 1000, linear: camera.mode === "ease", zoom: camera.zoom });
      return;
    }
    // Two steps: out to frame both places, then in to the target.
    frame(map, camera.via, { padding: pad, maxZoom: mz, duration: 650, linear: true });
    let done = false;
    const step2 = () => {
      if (done || token !== camToken.current) return;
      done = true;
      frame(map, camera.bounds, { padding: pad, maxZoom: mz, duration: 900 });
    };
    // moveend normally; the timer covers a no-op first step (already framed) and hidden tabs.
    const onEnd = () => step2();
    map.once("moveend", onEnd);
    const t = setTimeout(step2, 760);
    return () => {
      clearTimeout(t);
      map.off("moveend", onEnd);
    };
  }, [ready, camKey]);

  // --- selection: highlight; a selection from outside the map (e.g. "Show on map") flies to the pin and opens its card
  const prevSelected = useRef<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `pinsKey` re-applies the highlight to rebuilt markers and retries a selection whose pin didn't exist yet.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    markers.current.forEach(({ inner, el, pin }, id) => {
      inner.classList.toggle("is-selected", id === highlighted);
      el.style.zIndex = pinLayer(pin, id === highlighted);
      el.tabIndex = id === keyboardPin ? 0 : -1;
    });
    scheduleLayout(0);
    if (prevSelected.current === selectedId) return;
    prevSelected.current = selectedId;
    if (!selectedId) {
      setCardId(null);
      return;
    }
    if (clicked.current === selectedId) {
      clicked.current = null;
      return;
    }
    const m = markers.current.get(selectedId);
    if (!m) {
      prevSelected.current = null; // retry once its pin exists
      return;
    }
    const zoom = Math.max(map.getZoom(), selectZoom);
    if (reducedMotion()) map.jumpTo({ center: [m.pin.lng, m.pin.lat], zoom });
    else map.flyTo({ center: [m.pin.lng, m.pin.lat], zoom, speed: 1.6, curve: 1.4, essential: false });
    setCardId(selectedId);
  }, [selectedId, ready, pinsKey, highlighted, keyboardPin, selectZoom, scheduleLayout]);

  // --- desktop popup hosting the React card
  const cardPin = cardId ? pins.find((p) => p.id === cardId) : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on the card pin's id/position so a new `pins` array doesn't reopen the popup.
  useEffect(() => {
    const map = mapRef.current;
    popupRef.current?.remove();
    popupRef.current = null;
    if (!map || !ready || !cardPin || phone || !popupEl) return;
    const popup = new Popup({
      offset: pinPx(cardPin) / 2 + 8,
      closeButton: false,
      closeOnClick: false,
      focusAfterOpen: false,
      maxWidth: "none",
      className: "pin-popup",
    })
      .setLngLat([cardPin.lng, cardPin.lat])
      .setDOMContent(popupEl)
      .addTo(map);
    popupRef.current = popup;
    // Auto-pan so the whole card is inside the map (the map clips it otherwise).
    const t = setTimeout(() => {
      const box = ref.current?.getBoundingClientRect();
      const r = popup.getElement()?.getBoundingClientRect();
      if (!box || !r) return;
      const m = 12;
      const dx = r.left < box.left + m ? r.left - box.left - m : r.right > box.right - m ? r.right - box.right + m : 0;
      const dy = r.top < box.top + m ? r.top - box.top - m : r.bottom > box.bottom - m ? r.bottom - box.bottom + m : 0;
      if (dx || dy) map.panBy([dx, dy], { duration: reducedMotion() ? 0 : 300, essential: false });
    }, 0);
    return () => {
      clearTimeout(t);
      popup.remove();
      if (popupRef.current === popup) popupRef.current = null;
    };
  }, [ready, cardPin?.id, cardPin?.lat, cardPin?.lng, phone, popupEl]);

  // Esc closes the card.
  useEffect(() => {
    if (!cardId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !directions) {
        setCardId(null);
        onSelectRef.current?.(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cardId, directions]);

  const card = useMemo<(PinCardData & { address_local?: string }) | null>(() => {
    if (!cardPin) return null;
    const item = index.get(cardPin.itemId ?? cardPin.id);
    const info = item ? describeItem(item, cities, { prices: !isFamily }) : {};
    const kindLine = cardPin.sublabel ?? [info.kindLabel, info.city].filter(Boolean).join(" · ");
    return {
      name: cardPin.label,
      nameLocal: localNames ? (cardPin.labelLocal ?? item?.name_local) : undefined,
      kindLine: kindLine || undefined,
      meta: cardPin.meta ?? info.meta,
      status: cardPin.status ?? item?.status,
      note: cardPin.note ?? info.note,
      color: pinColor(cardPin),
      address_local: cardPin.address_local ?? info.address_local,
      targetId: item?.id,
      estimate: info.estimate,
      link: info.link,
    };
  }, [cardPin, index, cities, isFamily, localNames]);

  const dismiss = () => {
    closeCard();
    onSelectRef.current?.(null);
  };
  const details = cardPin && (onDetails || cardPin.href)
    ? () => {
        const p = cardPin;
        closeCard();
        if (onDetails) onDetails(p);
        else navigate(p.href!);
      }
    : undefined;
  const cardNode = (variant: "popup" | "sheet") =>
    card && (
      <PinCard
        key={cardPin!.id}
        data={card}
        variant={variant}
        onClose={dismiss}
        onDirections={() => setDirections(cardPin!)}
        onDetails={details}
        info={cardInfo?.(cardPin!)}
        actions={cardActions?.(cardPin!)}
        compact={variant === "sheet" && (ref.current?.clientHeight ?? 999) < 420}
      />
    );
  const dirItem = directions ? index.get(directions.itemId ?? directions.id) : undefined;

  return (
    <div className={clsx("relative w-full overflow-hidden bg-sunken", !bare && "rounded-2xl border border-line", className ?? "h-[340px] sm:h-[440px]")}>
      <div ref={ref} className="h-full w-full" role="region" aria-label={ariaLabel ?? t.map.map} data-map-labels-root="" />
      {pins.length > 1 && (
        // For keyboard and screen-reader users: invisible until focused or open, so it never covers the page's own map controls.
        <details className="pointer-events-none absolute top-2 left-2 z-30 max-w-[min(18rem,calc(100%-1rem))] rounded-lg border border-line bg-card text-sm opacity-0 shadow focus-within:pointer-events-auto focus-within:opacity-100 open:pointer-events-auto open:opacity-100">
          <summary className="cursor-pointer px-3 py-2 font-medium text-ink">{t.map.browse(pins.length)}</summary>
          <ul className="max-h-56 overflow-y-auto border-t border-line p-1">
            {pins.filter((pin) => pin.look !== "me").map((pin) => (
              <li key={pin.id}>
                <button
                  type="button"
                  className="w-full rounded px-2 py-1.5 text-left text-ink-2 hover:bg-sunken hover:text-ink"
                  onClick={() => {
                    clicked.current = pin.id;
                    setCardId(pin.id);
                    onSelectRef.current?.(pin.id);
                    ensureVisible(pin);
                  }}
                >
                  {pin.number != null ? `${pin.number}. ` : ""}{mapLabel(pin.label)}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {/* fit="local": each far pin off screen (a flight's other end) as a chip on the edge towards it; tap to frame everything. */}
      {edges.map((c) => (
        <button
          key={c.id}
          type="button"
          data-map-obstacle
          className="map-edge press absolute z-[5] inline-flex items-center gap-1 rounded-full border border-line bg-card/95 px-2.5 text-xs font-medium whitespace-nowrap text-ink-2 shadow-card backdrop-blur-sm hover:text-ink"
          style={{ left: c.x, top: c.y, height: chipSize(c.label).h, maxWidth: chipSize(c.label).w + 8 }}
          aria-label={t.map.showFarPin(c.label)}
          onClick={() => {
            const map = mapRef.current;
            if (!map) return;
            const all: Pt[] = [...pinsRef.current.map((p) => [p.lng, p.lat] as Pt), ...linesPropRef.current.flatMap((l) => l.coordinates)];
            frame(map, all, { padding: padFor(), maxZoom, duration: reducedMotion() ? 0 : 900 });
          }}
        >
          <span aria-hidden className="text-ink-3">{c.arrow}</span>
          <span className="truncate">{c.label}</span>
        </button>
      ))}
      {!ready && !failed && <div className="skeleton absolute inset-0 rounded-none" aria-hidden />}
      {failed && (
        <div className="absolute inset-0 grid place-items-center p-6 text-center text-sm text-ink-3">
          {t.map.loadFailed}
        </div>
      )}
      {!phone && popupEl && card && createPortal(cardNode("popup"), popupEl)}
      <AnimatePresence>
        {phone && card && (
          <m.div
            key="sheet"
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 12 }}
            transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
            className="absolute inset-x-2 bottom-2 z-10 max-h-[70%] overflow-y-auto rounded-2xl border border-line bg-card shadow-float"
          >
            {cardNode("sheet")}
          </m.div>
        )}
      </AnimatePresence>
      {directions && (
        <DirectionsSheet
          open
          onClose={() => setDirections(null)}
          place={{
            name_en: directions.label,
            name_local: directions.labelLocal ?? dirItem?.name_local,
            address_local: directions.address_local ?? (dirItem?.item as { address_local?: string } | undefined)?.address_local,
            lat: directions.lat,
            lng: directions.lng,
          }}
        />
      )}
    </div>
  );
}
