/**
 * Home hero backdrop: the whole trip on a static map (lib/trip-journey.ts). The page scrolls straight past it (the
 * map takes no pointer input); only the markers are links.
 *   - A numbered pin for each place we sleep, in the order of the first night ("1 Lisbon · 16 and 12 Feb · 2n"),
 *     a place slept in twice being one pin. The current or next one is highlighted.
 *   - A small dot for every other place we pass through, each once, named only when there's room.
 *   - One continuous line in travel order: the drives solid (the out-and-back to the mountains included), the
 *     flight north dashed.
 * Labels are placed by lib/label-placement.ts (the engine every map shares): beside the pin on the free side, never
 * over another label, a pin, the hero text or the attribution, always inside the map; a label without room drops
 * its dates, then itself (the link keeps its name for screen readers).
 * Once every stay is over (the post-trip Home) the route reads as travelled: nothing is dimmed.
 *
 * The route and markers are plain SVG/HTML on our own Web Mercator camera, so
 * they show immediately (and offline); the MapLibre basemap (HeroTiles) is
 * lazy-loaded behind them and fades in once its tiles arrive.
 */
import clsx from "clsx";
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { t } from "@/i18n";
import type { LngLat } from "@/lib/geo";
import type { City } from "@/lib/items";
import { placeLabels, type LabelSize, type Rect } from "@/lib/label-placement";
import { useTheme } from "@/lib/theme";
import { dayList, sleepDates, type JourneyPlace, type TripJourney } from "@/lib/trip-journey";
import { tripSettings } from "@/shared/trip-settings";
import { ROUTE_NUMBER, ROUTE_PIN_PX, ROUTE_TARGET, TOUCH_PX } from "@/components/map/touch";

const HeroTiles = lazy(() => import("./HeroTiles"));

// ------------------------------------------------------------------ projection
const TILE = 512; // MapLibre's world size at zoom 0
const mx = (lng: number) => (lng + 180) / 360;
const my = (lat: number) => {
  const s = Math.sin((lat * Math.PI) / 180);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
};
const lngOf = (x: number) => x * 360 - 180;
const latOf = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;

export interface Pad {
  top: number;
  right: number;
  bottom: number;
  left: number;
}
export interface Camera {
  center: [number, number];
  zoom: number;
  /** lng/lat -> container pixels */
  project: (p: LngLat) => [number, number];
}

/** Fit the points into the box (minus padding) the way MapLibre would, no pitch/bearing. */
export function fitCamera(points: LngLat[], w: number, h: number, pad: Pad, maxZoom = 6.5): Camera {
  const xs = points.map((p) => mx(p[0]));
  const ys = points.map((p) => my(p[1]));
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const bw = Math.max(1, w - pad.left - pad.right);
  const bh = Math.max(1, h - pad.top - pad.bottom);
  const scale = Math.min(bw / Math.max(x1 - x0, 1e-6), bh / Math.max(y1 - y0, 1e-6), TILE * 2 ** maxZoom);
  const boxCx = pad.left + bw / 2;
  const boxCy = pad.top + bh / 2;
  const cx = (x0 + x1) / 2 - (boxCx - w / 2) / scale;
  const cy = (y0 + y1) / 2 - (boxCy - h / 2) / scale;
  return {
    center: [lngOf(cx), latOf(cy)],
    zoom: Math.log2(scale / TILE),
    project: ([lng, lat]) => [(mx(lng) - cx) * scale + w / 2, (my(lat) - cy) * scale + h / 2],
  };
}

/**
 * The same fit for a map whose frame starts `mapTop` below the box's top: `center` and `zoom` are the frame's own (the tiles fill it),
 * `project` answers in the whole box, where the route is drawn. `pad` is the box's.
 */
export function fitCameraBelow(points: LngLat[], w: number, h: number, pad: Pad, mapTop: number): Camera {
  const fit = fitCamera(points, w, h - mapTop, { ...pad, top: pad.top - mapTop });
  return {
    ...fit,
    project: (p) => {
      const [x, y] = fit.project(p);
      return [x, y + mapTop];
    },
  };
}

/** How much of the hero's text the map lies behind on a phone: the text's whole height at the normal size, where it starts at the top. */
const MAP_BEHIND_TEXT = 144;

// ------------------------------------------------------------------ helpers
export function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const set = () => setSize((s) => (s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }));
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}

/** Draw the route in only on the first Home visit of a session. */
function useFirstVisit(key: string) {
  const [first] = useState(() => {
    try {
      if (sessionStorage.getItem(key)) return false;
      sessionStorage.setItem(key, "1");
      return true;
    } catch {
      return false;
    }
  });
  return first;
}

/** Mount the basemap after first paint and when the browser is idle; skip it on Save-Data. */
export function useIdleMount() {
  const [go, setGo] = useState(false);
  useEffect(() => {
    const nav = navigator as Navigator & { connection?: { saveData?: boolean } };
    if (nav.connection?.saveData) return;
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(() => setGo(true), { timeout: 1200 });
      return () => w.cancelIdleCallback?.(id);
    }
    const timer = setTimeout(() => setGo(true), 300);
    return () => clearTimeout(timer);
  }, []);
  return go;
}

// ------------------------------------------------------------------ labels (shared with the family journey map)
/**
 * The size of each label variant rendered inside `ref` as `[data-measure="id|variant"]` (off screen, invisible):
 * measured after render, again when `key` (the labels' text) changes, once the web fonts are in, and when a label's box changes
 * size (the reader's text size changed: roadmap D.18).
 */
export function useMeasuredLabels(ref: React.RefObject<HTMLElement | null>, key: string): Record<string, LabelSize[]> {
  const [fonts, setFonts] = useState(0);
  useEffect(() => {
    let live = true;
    document.fonts?.ready.then(() => live && setFonts((n) => n + 1));
    return () => {
      live = false;
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the labels to watch are the ones `key` renders
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let first = true;
    const ro = new ResizeObserver(() => {
      // The first call reports the boxes as they are; only a later change is news.
      if (first) first = false;
      else setFonts((n) => n + 1);
    });
    for (const m of el.querySelectorAll("[data-measure]")) ro.observe(m);
    return () => ro.disconnect();
  }, [key]);
  const [sizes, setSizes] = useState<Record<string, LabelSize[]>>({});
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` and `fonts` are what change the measured boxes
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const next: Record<string, LabelSize[]> = {};
    for (const m of el.querySelectorAll<HTMLElement>("[data-measure]")) {
      const [id, v] = m.dataset.measure!.split("|");
      (next[id] ??= [])[Number(v)] = { w: Math.ceil(m.offsetWidth), h: Math.ceil(m.offsetHeight) };
    }
    setSizes((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
  }, [key, fonts]);
  return sizes;
}

/** The box (in `box`'s pixels, padded 6px) around the visible text inside `text`: map labels keep clear of it. */
export function useTextRect(box: React.RefObject<HTMLElement | null>, text: React.RefObject<HTMLElement | null>, key: string): Rect | null {
  const [rect, setRect] = useState<Rect | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for the sizes and content that move the text
  useLayoutEffect(() => {
    const b = box.current?.getBoundingClientRect();
    const kids = text.current ? [...text.current.querySelectorAll<HTMLElement>("*")].filter((k) => k.childElementCount === 0 && k.offsetWidth > 0) : [];
    if (!b || !kids.length) return setRect(null);
    const rects = kids.map((k) => k.getBoundingClientRect());
    const next = {
      x0: Math.min(...rects.map((q) => q.left)) - b.left - 6,
      y0: Math.min(...rects.map((q) => q.top)) - b.top - 6,
      x1: Math.max(...rects.map((q) => q.right)) - b.left + 6,
      y1: Math.max(...rects.map((q) => q.bottom)) - b.top + 6,
    };
    setRect((old) => (old && JSON.stringify(old) === JSON.stringify(next) ? old : next));
  }, [key]);
  return rect;
}

// ------------------------------------------------------------------ component
/** Before there are day files: the route's cities in order (a city with nights is a numbered stop), joined by one line. */
export function journeyFromRoute(route: City[]): TripJourney {
  const placed = route.filter((c) => c.lat != null && c.lng != null);
  let n = 0;
  const all = placed.map(
    (c): JourneyPlace => ({
      slug: c.slug,
      name: c.name_en,
      lng: c.lng!,
      lat: c.lat!,
      dates: c.visits ?? (c.arrive ? [c.arrive] : []),
      ...(c.nights
        ? { sleep: { number: ++n, nights: c.nights, stays: c.stays ?? (c.arrive && c.depart ? [{ city: c.slug, checkIn: c.arrive, checkOut: c.depart, nights: c.nights }] : []) } }
        : {}),
    }),
  );
  return {
    sleeps: all.filter((p) => p.sleep),
    passes: all.filter((p) => !p.sleep),
    paths:
      placed.length > 1
        ? [{ id: "drive-0", mode: "drive", points: placed.map((c) => [c.lng!, c.lat!] as LngLat), places: placed.map((c) => c.slug), dates: placed.slice(1).map((c) => c.arrive ?? "") }]
        : [],
  };
}

/** Where we are today: the place we sleep tonight; otherwise the next place we sleep. */
export function focusSleep(sleeps: readonly JourneyPlace[], today: string): { slug: string; now: boolean } | undefined {
  const now = sleeps.find((p) => p.sleep?.stays.some((s) => s.checkIn <= today && today < s.checkOut));
  if (now) return { slug: now.slug, now: true };
  const next = sleeps
    .map((p) => ({ p, on: p.sleep?.stays.map((s) => s.checkIn).filter((d) => d > today).sort()[0] }))
    .filter((x) => !!x.on)
    .sort((a, b) => a.on!.localeCompare(b.on!))[0];
  return next ? { slug: next.p.slug, now: false } : undefined;
}

const SLEEP_R = ROUTE_PIN_PX / 2; // the numbered pin: 24px
const CREDIT_EDGE = 4; // the map credit's distance from the hero's bottom edge
const PASS_R = 4; // a place passed through: 8px
/** Half the tap target every place has, whatever its size (components/map/touch.ts): labels are placed from its corner. */
const HIT = TOUCH_PX / 2;
/** Sleep labels read best beside the pin; a pass label anywhere it fits. */
const SLEEP_ANCHORS = ["right", "left", "bottom-right", "top-right", "bottom-left", "top-left", "bottom", "top"] as const;

const toPath = (pts: [number, number][]) => pts.map(([x, y], k) => `${k === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`).join("");

/**
 * `journey`: the trip from the day files (lib/trip-journey.ts). Without it (before there are day files) the route's
 * cities are joined in order.
 */
export function RouteHeroMap({ route, journey: given, today, children, className }: { route: City[]; journey?: TripJourney; today: string; children: ReactNode; className?: string }) {
  const [box, { w, h }] = useSize<HTMLDivElement>();
  const [textBox, text] = useSize<HTMLDivElement>();
  const [creditBox, credit] = useSize<HTMLAnchorElement>();
  const { resolved } = useTheme();
  const drawIn = useFirstVisit(`${tripSettings().storagePrefix}:hero-drawn`);
  const mountTiles = useIdleMount();
  const [tiles, setTiles] = useState<"loading" | "ready" | "failed">("loading");
  const r = t.home.routeMap;

  const journey = useMemo(() => (given && (given.sleeps.length || given.passes.length) ? given : journeyFromRoute(route)), [given, route]);
  const { sleeps, passes, paths } = journey;
  const focus = focusSleep(sleeps, today);
  const finished = sleeps.length > 0 && sleeps.every((p) => !!p.sleep?.stays.length && p.sleep.stays.every((s) => s.checkOut <= today));
  const wide = w >= 720;

  // On a phone the text sits over the map's top. Tall text (a large text size, a long name) pushes the route down; a map still drawn from
  // the hero's top would then show another country above it, so the map starts lower too (roadmap D.19).
  const mapTop = wide ? 0 : Math.max(0, text.h - MAP_BEHIND_TEXT);
  const cam = useMemo(() => {
    if (!w || !h || sleeps.length + passes.length === 0) return null;
    // The southern pins, with the whole area a finger can tap, stay above the map's credit, which wraps onto more lines at a large text size (roadmap D.20).
    const bottom = Math.max(wide ? 44 : 36, credit.h + CREDIT_EDGE + HIT);
    const pad: Pad = wide ? { top: 48, right: 150, bottom, left: Math.round(w * 0.4) } : { top: Math.max(96, text.h + 40), right: 36, bottom, left: 36 };
    const pts = [...[...sleeps, ...passes].map((p) => [p.lng, p.lat] as LngLat), ...paths.flatMap((p) => p.points)];
    return fitCameraBelow(pts, w, h, pad, mapTop);
  }, [w, h, wide, sleeps, passes, paths, text.h, mapTop, credit.h]);

  // --- label text: a sleep stop's name (and Now / Next), then its dates and nights; a pass's name only
  const sleepLine = (p: JourneyPlace) => (p.sleep?.stays.length ? `${sleepDates(p.sleep.stays)} · ${r.nights(p.sleep.nights)}` : p.sleep ? r.nights(p.sleep.nights) : "");
  const tag = (p: JourneyPlace) => (focus?.slug === p.slug ? (focus.now ? r.now : r.next) : undefined);

  // --- each label's variants, measured off screen; and the hero text, which labels keep clear of
  const measureRef = useRef<HTMLDivElement>(null);
  const labelKey = [...sleeps.map((p) => `${p.slug}:${tag(p) ?? ""}:${sleepLine(p)}`), ...passes.map((p) => p.slug)].join("|");
  const sizes = useMeasuredLabels(measureRef, labelKey);
  const textRect = useTextRect(box, textBox, `${w}x${h}:${text.w}x${text.h}:${labelKey}`);

  const placed = useMemo(() => {
    if (!cam) return new Map<string, ReturnType<typeof placeLabels>[number]>();
    const at = (p: JourneyPlace) => cam.project([p.lng, p.lat]);
    const points = [...sleeps.map((p) => ({ id: p.slug, x: at(p)[0], y: at(p)[1], r: SLEEP_R + 1 })), ...passes.map((p) => ({ id: p.slug, x: at(p)[0], y: at(p)[1], r: PASS_R + 1 }))];
    const requests = [
      ...sleeps.map((p) => ({ id: p.slug, x: at(p)[0], y: at(p)[1], r: SLEEP_R, sizes: sizes[p.slug] ?? [], priority: focus?.slug === p.slug ? 0 : 1 + p.sleep!.number / 100, anchors: SLEEP_ANCHORS })),
      // Passes are named only where there's room, in travel order.
      ...passes.map((p, i) => ({ id: p.slug, x: at(p)[0], y: at(p)[1], r: PASS_R, sizes: sizes[p.slug] ?? [], priority: 2 + i / 100 })),
    ].filter((q) => q.sizes.length > 0);
    const obstacles: Rect[] = [];
    if (textRect) obstacles.push(textRect);
    if (tiles === "ready") obstacles.push({ x0: w - credit.w - 12, y0: h - credit.h - CREDIT_EDGE - 2, x1: w, y1: h });
    const out = placeLabels(requests, { bounds: { x0: 4, y0: 4, x1: w - 4, y1: h - 4 }, obstacles, points, gap: 5 });
    return new Map(out.map((p) => [p.id, p]));
  }, [cam, sleeps, passes, sizes, focus?.slug, textRect, tiles, w, h, credit.w, credit.h]);

  const center = cam?.center;
  const centerKey = center ? `${center[0].toFixed(5)},${center[1].toFixed(5)}` : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: `centerKey` (rounded) keeps the same center across sub-pixel resizes so the tiles don't re-center.
  const stableCenter = useMemo(() => center, [centerKey]);

  const past = (p: JourneyPlace) =>
    !finished && (p.sleep ? !!p.sleep.stays.length && p.sleep.stays.every((s) => s.checkOut <= today) : p.dates.length > 0 && p.dates.every((d) => d < today));
  const hrefOf = (p: JourneyPlace) => {
    const first = p.sleep?.stays[0]?.checkIn ?? p.dates[0];
    return first ? `/itinerary#day-${first}` : `/destinations/${p.slug}`;
  };

  /** A sleep stop's card: the name (+ Now / Next) and, in the full variant, its dates and nights. */
  const sleepCard = (p: JourneyPlace, variant: number) => {
    const isFocus = focus?.slug === p.slug;
    const line = sleepLine(p);
    return (
      <>
        <span className={clsx("block text-meta font-semibold whitespace-nowrap", isFocus ? "text-accent" : "text-ink")}>
          {p.name}
          {tag(p) && <span className="ml-1.5 text-xs font-medium text-accent">{tag(p)}</span>}
        </span>
        {variant === 0 && line && <span className="block text-xs whitespace-nowrap text-ink-2 tabular-nums">{line}</span>}
      </>
    );
  };
  const cardClass = (isFocus: boolean) =>
    clsx(
      "rounded-lg border bg-card/90 px-2 py-1 leading-tight shadow-card backdrop-blur-sm transition-colors duration-(--motion-fast)",
      isFocus ? "border-accent/50" : "border-line group-hover:border-line-strong",
    );

  return (
    <div ref={box} className={clsx("route-hero relative isolate overflow-hidden", className)} data-map-labels-root="">
      {/* backdrop: a warm wash (always), then the basemap once tiles load */}
      <div className="route-hero-wash absolute inset-0 -z-20" aria-hidden />
      {mountTiles && cam && stableCenter && tiles !== "failed" && (
        <div className={clsx("route-hero-tiles absolute inset-0 -z-10 transition-opacity duration-700", tiles === "ready" ? "opacity-[0.82]" : "opacity-0")} style={{ top: mapTop }} aria-hidden>
          <Suspense fallback={null}>
            <HeroTiles key={resolved} theme={resolved} center={stableCenter} zoom={cam.zoom} onReady={() => setTiles("ready")} onFail={() => setTiles("failed")} />
          </Suspense>
        </div>
      )}

      {/* the journey: one line in travel order, drives solid, flights dashed */}
      {cam && (
        <svg className="pointer-events-none absolute inset-0 h-full w-full" width={w} height={h} aria-hidden>
          {paths.map((p) => {
            const d = toPath(p.points.map((q) => cam.project(q)));
            return p.mode === "drive" ? (
              <g key={p.id} fill="none" strokeLinecap="round" strokeLinejoin="round">
                <path d={d} stroke="var(--paper)" strokeOpacity={0.85} strokeWidth={6} />
                <path d={d} pathLength={1} stroke="var(--accent)" strokeWidth={2.5} className={clsx(drawIn && "route-hero-draw")} />
              </g>
            ) : (
              <g key={p.id} fill="none" strokeLinecap="round" className={clsx(drawIn && "route-hero-fade")}>
                <path d={d} stroke="var(--paper)" strokeOpacity={0.7} strokeWidth={5} />
                <path d={d} stroke="var(--accent)" strokeWidth={2} strokeDasharray="0.5 6" />
              </g>
            );
          })}
        </svg>
      )}

      {/* text (countdown, dates, title): top on phones, left column on wide screens */}
      <div ref={textBox} className={clsx("relative z-10", wide ? "flex h-full max-w-[38%] flex-col justify-center" : "")}>{children}</div>

      {/* label sizes, measured off screen */}
      <div ref={measureRef} className="pointer-events-none invisible absolute top-0 left-0 -z-50" aria-hidden>
        {sleeps.map((p) =>
          [0, 1].map((v) => (
            <span key={`${p.slug}|${v}`} data-measure={`${p.slug}|${v}`} className={clsx("absolute top-0 left-0 w-max", cardClass(false))}>
              {sleepCard(p, v)}
            </span>
          )),
        )}
        {passes.map((p) => (
          <span key={p.slug} data-measure={`${p.slug}|0`} className="route-pass-label absolute top-0 left-0 w-max">
            {p.name}
          </span>
        ))}
      </div>

      {/* places we pass through: a small dot each, named when there's room */}
      {cam && passes.length > 0 && (
        <ul className="pointer-events-none absolute inset-0 z-20" aria-label={r.passingThrough}>
          {passes.map((p) => {
            const [x, y] = cam.project([p.lng, p.lat]);
            const pl = placed.get(p.slug);
            return (
              <li key={p.slug}>
                <Link
                  to={hrefOf(p)}
                  aria-label={r.openInItinerary(`${p.name}, ${dayList(p.dates)}`)}
                  title={pl?.visible ? undefined : p.name}
                  className={clsx("press group pointer-events-auto", ROUTE_TARGET, past(p) && "is-dimmed")}
                  style={{ left: x, top: y }}
                >
                  <span className="size-[8px] rounded-full border-[1.5px] border-accent bg-paper" aria-hidden />
                  {pl?.visible && pl.box && (
                    <span data-map-label="" aria-hidden className="route-pass-label absolute w-max" style={{ left: pl.box.x0 - x + HIT, top: pl.box.y0 - y + HIT }}>
                      {p.name}
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      )}

      {/* the places we sleep: numbered by first night, the only stops on the map */}
      {cam && (
        <ol className="pointer-events-none absolute inset-0 z-20" aria-label={r.route}>
          {sleeps.map((p) => {
            const [x, y] = cam.project([p.lng, p.lat]);
            const pl = placed.get(p.slug);
            const isFocus = focus?.slug === p.slug;
            const aria = [
              `${p.sleep!.number}. ${p.name}`,
              p.sleep!.stays.length ? sleepDates(p.sleep!.stays) : "",
              r.nights(p.sleep!.nights),
              isFocus ? (focus!.now ? r.youAreHere : r.nextStop) : "",
            ]
              .filter(Boolean)
              .join(", ");
            return (
              <li key={p.slug}>
                <Link
                  to={hrefOf(p)}
                  aria-label={r.openInItinerary(aria)}
                  className={clsx("route-city press group pointer-events-auto", ROUTE_TARGET, past(p) && "is-dimmed")}
                  style={{ left: x, top: y }}
                >
                  {isFocus && <span className="route-city-pulse absolute inset-2.5 rounded-full bg-accent" aria-hidden />}
                  <span className={clsx("relative", ROUTE_NUMBER)} aria-hidden>
                    {p.sleep!.number}
                  </span>
                  {pl?.visible && pl.box && (
                    <span data-map-label="" aria-hidden className={clsx("absolute w-max", cardClass(isFocus))} style={{ left: pl.box.x0 - x + HIT, top: pl.box.y0 - y + HIT }}>
                      {sleepCard(p, pl.variant)}
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ol>
      )}

      {/* always laid out, so the camera has room for it before the tiles arrive; shown with them */}
      <a
        ref={creditBox}
        href="https://www.openstreetmap.org/copyright"
        target="_blank"
        rel="noreferrer"
        className={clsx("absolute z-10 text-right text-xs text-ink-3 hover:text-ink-2", tiles !== "ready" && "invisible")}
        style={{ right: 2 * CREDIT_EDGE, bottom: CREDIT_EDGE, maxWidth: w - 4 * CREDIT_EDGE }}
      >
        © OpenFreeMap © OpenStreetMap
      </a>
    </div>
  );
}
