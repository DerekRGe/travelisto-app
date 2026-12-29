/**
 * The top of the family Now page: the trip as the travelers' Home draws it (lib/trip-journey.ts), so both read the
 * same: a numbered pin for each place they sleep (in the order of the first night), a small dot for each place they
 * pass through, and the journey as one line in travel order, the drives and the flight north included. What's been
 * travelled is solid, the rest dotted, with a pulse where the plan has each party. Inside the country it frames the
 * trip's country; while anyone is flying in or home it pulls back to the whole journey (the flights from and to Faraway).
 * Labels are placed by lib/label-placement.ts, clear of the clock at the top and the view switch. The route is plain
 * SVG, so it shows offline; the basemap fades in behind it.
 */
import clsx from "clsx";
import { lazy, Suspense, useMemo, useRef, useState, type ReactNode } from "react";
import { fitCamera, useIdleMount, useMeasuredLabels, useSize, useTextRect, type Pad } from "@/components/home/RouteHeroMap";
import { locale, t } from "@/i18n";
import { iconOnly } from "@/components/ui/iconOnly";
import { type MapLeg, mapLegs, needsWorldView, partyPoint } from "@/lib/family-map";
import { useFamilyAirports } from "@/lib/family-airports";
import type { Party } from "@/lib/family-time";
import type { LngLat } from "@/lib/geo";
import { useCities } from "@/lib/items";
import { placeLabels, type LabelRequest, type Rect } from "@/lib/label-placement";
import { useTheme } from "@/lib/theme";
import { sleepDates, tripJourney, type JourneyPlace } from "@/lib/trip-journey";
import { tripToday } from "@/shared/deadline";
import type { ContentBundle } from "@/shared/schema";
import { usePlaceName } from "./When";
import { partySize } from "@/lib/roster";
import { ROUTE_NUMBER, ROUTE_PIN_PX, ROUTE_TARGET } from "@/components/map/touch";

const HeroTiles = lazy(() => import("@/components/home/HeroTiles"));

type View = "country" | "world";
/** Room at the top for what sits over the map (`children`); with nothing over it, the route uses the whole height. */
const pads = (overlay: boolean): Record<View, Pad> => ({
  country: { top: overlay ? 175 : 56, right: 64, bottom: 64, left: 64 },
  world: { top: overlay ? 175 : 48, right: 44, bottom: 56, left: 44 },
});
const SLEEP_R = ROUTE_PIN_PX / 2;
const PASS_R = 4;
const SLEEP_ANCHORS = ["right", "left", "bottom-right", "top-right", "bottom-left", "top-left", "bottom", "top"] as const;

function polyline(points: [number, number][]) {
  return points.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join("");
}

/** `compact`: shorter, for a page where the map sits above the day's own card (the travelers' Home), so a phone still shows that card. */
export function JourneyMap({ data, parties, now, children, compact = false }: { data: ContentBundle; parties: Party[]; now: number; children?: ReactNode; compact?: boolean }) {
  const overlay = children != null;
  const [box, { w, h }] = useSize<HTMLDivElement>();
  const [top, topSize] = useSize<HTMLDivElement>();
  const { resolved } = useTheme();
  const mountTiles = useIdleMount();
  const [tiles, setTiles] = useState<"loading" | "ready" | "failed">("loading");
  const cities = useCities();
  const placeName = usePlaceName();
  const f = t.family.map;
  const r = t.home.routeMap;
  const today = tripToday(now);

  const journey = useMemo(() => tripJourney(data, cities), [data, cities]);
  const { sleeps, passes, paths } = journey;
  const airports = useFamilyAirports(data);
  const legs = useMemo(() => mapLegs(data, now, airports), [data, now, airports]);
  const auto: View = needsWorldView(parties, legs) ? "world" : "country";
  const [picked, setPicked] = useState<View | null>(null);
  const view = picked ?? auto;
  // The flights in and out of the country (Faraway): the whole-trip view only.
  const abroad: MapLeg[] = useMemo(() => (view === "world" ? legs.filter((l) => l.international) : []), [legs, view]);
  // The places a flight abroad reaches that the route has no pin for: its far end, and the airports it changes planes at.
  const ends = useMemo(() => {
    const inCountry = new Set([...sleeps, ...passes].map((p) => p.slug));
    const out = new Map<string, { slug: string; name?: string; pt: LngLat }>();
    for (const l of abroad) {
      for (const [slug, pt] of [
        [l.fromCity, l.points[0]],
        [l.toCity, l.points.at(-1)!],
      ] as [string, LngLat][])
        if (!inCountry.has(slug)) out.set(slug, { slug, pt });
      for (const s of l.stops) out.set(s.key, { slug: s.key, name: s.name, pt: s.pt });
    }
    return [...out.values()];
  }, [abroad, sleeps, passes]);
  const endName = (e: (typeof ends)[number]) => e.name ?? placeName(e.slug);

  const cam = useMemo(() => {
    if (!w || !h) return null;
    const pts = [...[...sleeps, ...passes].map((p) => [p.lng, p.lat] as LngLat), ...paths.flatMap((p) => p.points), ...abroad.flatMap((l) => l.points)];
    if (!pts.length) return null;
    return fitCamera(pts, w, h, pads(overlay)[view]);
  }, [w, h, sleeps, passes, paths, abroad, view, overlay]);

  const cityPoint = (slug: string): LngLat | undefined => {
    const c = cities.find((x) => x.slug === slug);
    return c?.lng != null && c.lat != null ? [c.lng, c.lat] : undefined;
  };

  const pulses = cam
    ? parties.flatMap((p) => {
        const pt = partyPoint(p, data, now, cityPoint, airports);
        if (!pt) return [];
        const [x, y] = cam.project(pt);
        if (x < 0 || x > w || y < 0 || y > h) return [];
        const everyone = p.who.length === partySize();
        return [{ x, y, name: everyone ? t.family.now.everyone : new Intl.ListFormat(locale(), { style: "narrow", type: "conjunction" }).format(p.who) }];
      })
    : [];
  const pulseBox = (p: (typeof pulses)[number], i: number): Rect => {
    const pw = p.name.length * 7 + 18;
    const right = p.x > w * 0.55;
    const y0 = p.y - 28 - (i > 0 && Math.hypot(p.x - pulses[0].x, p.y - pulses[0].y) < 90 ? 24 : 0);
    return right ? { x0: p.x - 12 - pw, y0, x1: p.x - 12, y1: y0 + 20 } : { x0: p.x + 12, y0, x1: p.x + 12 + pw, y1: y0 + 20 };
  };

  // --- labels
  const sleepLine = (p: JourneyPlace) => (p.sleep?.stays.length ? `${sleepDates(p.sleep.stays)} · ${r.nights(p.sleep.nights)}` : "");
  const measureRef = useRef<HTMLDivElement>(null);
  const labelKey = [...sleeps.map((p) => `${p.slug}:${sleepLine(p)}`), ...passes.map((p) => p.slug), ...ends.map((e) => e.slug)].join("|");
  const sizes = useMeasuredLabels(measureRef, labelKey);
  const textRect = useTextRect(box, top, `${w}x${h}:${topSize.w}x${topSize.h}`);
  const switchRef = useRef<HTMLDivElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: pulses (and their boxes) follow from cam, parties and now; the box ref is read when placing
  const placed = useMemo(() => {
    if (!cam) return new Map<string, ReturnType<typeof placeLabels>[number]>();
    const at = (p: { lng: number; lat: number }) => cam.project([p.lng, p.lat]);
    const endPlaces = ends.map((e) => ({ slug: e.slug, lng: e.pt[0], lat: e.pt[1] }));
    const points = [
      ...sleeps.map((p) => ({ id: p.slug, x: at(p)[0], y: at(p)[1], r: SLEEP_R + 1 })),
      ...[...passes, ...endPlaces].map((p) => ({ id: p.slug, x: at(p)[0], y: at(p)[1], r: PASS_R + 1 })),
      ...pulses.map((p) => ({ x: p.x, y: p.y, r: 9 })),
    ];
    const requests: LabelRequest[] = [
      ...sleeps.map((p) => ({ id: p.slug, x: at(p)[0], y: at(p)[1], r: SLEEP_R, sizes: sizes[p.slug] ?? [], priority: 1 + p.sleep!.number / 100, anchors: SLEEP_ANCHORS })),
      ...endPlaces.map((p) => ({ id: p.slug, x: at(p)[0], y: at(p)[1], r: PASS_R, sizes: sizes[p.slug] ?? [], priority: 1.5 })),
      ...passes.map((p, i) => ({ id: p.slug, x: at(p)[0], y: at(p)[1], r: PASS_R, sizes: sizes[p.slug] ?? [], priority: 2 + i / 100 })),
    ].filter((q) => q.sizes.length > 0);
    const base = box.current?.getBoundingClientRect();
    const sw = switchRef.current?.getBoundingClientRect();
    const obstacles: Rect[] = pulses.map(pulseBox);
    if (textRect) obstacles.push(textRect);
    if (base && sw) obstacles.push({ x0: sw.left - base.left - 4, y0: sw.top - base.top - 4, x1: sw.right - base.left + 4, y1: sw.bottom - base.top + 4 });
    if (tiles === "ready") obstacles.push({ x0: 0, y0: h - 22, x1: 200, y1: h });
    return new Map(placeLabels(requests, { bounds: { x0: 4, y0: 4, x1: w - 4, y1: h - 4 }, obstacles, points, gap: 5 }).map((p) => [p.id, p]));
  }, [cam, sleeps, passes, ends, sizes, textRect, tiles, w, h, parties, now]);

  // A place whose label had no room: tap (or click) its dot to see its name.
  const [named, setNamed] = useState<string | null>(null);
  const tapTarget = (slug: string, name: string) => (
    <button
      type="button"
      aria-label={name}
      title={name}
      {...iconOnly("pin")}
      aria-pressed={named === slug}
      onClick={() => setNamed((n) => (n === slug ? null : slug))}
      // 44 px, whatever the dot's size (components/map/touch.ts).
      className={clsx("pointer-events-auto", ROUTE_TARGET)}
    />
  );
  const nameBubble = (name: string, x: number) => (
    <span
      role="status"
      className={clsx(
        "pointer-events-none absolute bottom-3 z-20 rounded-full bg-ink px-2.5 py-1 text-xs font-semibold whitespace-nowrap text-paper shadow-card",
        x < 90 ? "left-0" : x > w - 90 ? "right-0" : "left-0 -translate-x-1/2",
      )}
    >
      {name}
    </span>
  );

  const center = cam?.center;
  const tileKey = `${resolved}-${view}-${center ? center[0].toFixed(3) : ""}`;
  const travelled = (date: string) => date < today;

  return (
    <div ref={box} data-map-labels-root="" className={clsx("route-hero relative isolate -mx-4 overflow-hidden sm:-mx-6 lg:mx-0 lg:mt-0 lg:rounded-2xl", overlay ? "-mt-4 h-[440px] sm:h-[500px]" : compact ? "h-[200px] sm:h-[320px]" : "h-[400px]")}>
      <div className="route-hero-wash absolute inset-0 -z-20" aria-hidden />
      {mountTiles && cam && center && tiles !== "failed" && (
        <div className={clsx("absolute inset-0 -z-10 transition-opacity duration-700", tiles === "ready" ? "opacity-[0.82]" : "opacity-0")} aria-hidden>
          <Suspense fallback={null}>
            <HeroTiles key={tileKey} theme={resolved} center={center} zoom={cam.zoom} worldCopies={view === "world"} onReady={() => setTiles("ready")} onFail={() => setTiles("failed")} />
          </Suspense>
        </div>
      )}

      {cam && (
        <svg className="pointer-events-none absolute inset-0 h-full w-full" width={w} height={h} aria-hidden>
          {/* the flights in and out (whole-trip view): dotted, solid as far as they've gone */}
          {abroad.map((l) => {
            const pts = l.points.map((p) => cam.project(p));
            const cut = Math.round(l.done * (pts.length - 1));
            return (
              <g key={l.key} fill="none" strokeLinecap="round" strokeLinejoin="round">
                <path d={polyline(pts)} stroke="var(--paper)" strokeOpacity={0.85} strokeWidth={6} />
                <path d={polyline(pts)} stroke="var(--accent)" strokeOpacity={0.55} strokeWidth={2} strokeDasharray="1 6" />
                {cut > 0 && <path d={polyline(pts.slice(0, cut + 1))} stroke="var(--accent)" strokeWidth={3} />}
              </g>
            );
          })}
          {/* the journey in the country: drives and the flight north, solid where it's been travelled */}
          {paths.map((p) => {
            const pts = p.points.map((q) => cam.project(q));
            const flight = p.mode === "flight";
            const flown = flight ? (legs.find((l) => l.pair === [...p.places].sort().join("|"))?.done ?? (travelled(p.dates[0]) ? 1 : 0)) : 0;
            const done = flight ? Math.round(flown * (pts.length - 1)) : p.dates.filter(travelled).length;
            return (
              <g key={p.id} fill="none" strokeLinecap="round" strokeLinejoin="round">
                <path d={polyline(pts)} stroke="var(--paper)" strokeOpacity={0.85} strokeWidth={6} />
                <path d={polyline(pts)} stroke="var(--accent)" strokeOpacity={flight ? 0.55 : 0.7} strokeWidth={2} strokeDasharray={flight ? "1 6" : "1 4"} />
                {done > 0 && <path d={polyline(pts.slice(0, done + 1))} stroke="var(--accent)" strokeWidth={3} />}
              </g>
            );
          })}
        </svg>
      )}

      {/* label sizes, measured off screen */}
      <div ref={measureRef} className="pointer-events-none invisible absolute top-0 left-0 -z-50" aria-hidden>
        {sleeps.map((p) =>
          [0, 1].map((v) => (
            <span key={`${p.slug}|${v}`} data-measure={`${p.slug}|${v}`} className="absolute top-0 left-0 w-max rounded-lg border border-line bg-card/90 px-2 py-1 leading-tight">
              <span className="block text-meta font-semibold">{p.name}</span>
              {v === 0 && sleepLine(p) && <span className="block text-xs whitespace-nowrap tabular-nums">{sleepLine(p)}</span>}
            </span>
          )),
        )}
        {[...passes.map((p) => [p.slug, p.name] as const), ...ends.map((e) => [e.slug, endName(e)] as const)].map(([slug, name]) => (
          <span key={slug} data-measure={`${slug}|0`} className="route-pass-label absolute top-0 left-0 w-max">
            {name}
          </span>
        ))}
      </div>

      {cam && (
        <div className="pointer-events-none absolute inset-0 z-10">
          {[...passes.map((p) => ({ slug: p.slug, name: p.name, lng: p.lng, lat: p.lat })), ...ends.map((e) => ({ slug: e.slug, name: endName(e), lng: e.pt[0], lat: e.pt[1] }))].map((p) => {
            const [x, y] = cam.project([p.lng, p.lat]);
            const pl = placed.get(p.slug);
            return (
              <div key={p.slug} className="absolute" style={{ left: x, top: y }}>
                {tapTarget(p.slug, p.name)}
                <span className="absolute size-[8px] -translate-1/2 rounded-full border-[1.5px] border-accent bg-paper" aria-hidden />
                {pl?.visible && pl.box && (
                  <span data-map-label="" aria-hidden className="route-pass-label absolute" style={{ left: pl.box.x0 - x, top: pl.box.y0 - y }}>
                    {p.name}
                  </span>
                )}
                {named === p.slug && !pl?.visible && nameBubble(p.name, x)}
              </div>
            );
          })}
          {sleeps.map((p) => {
            const [x, y] = cam.project([p.lng, p.lat]);
            const pl = placed.get(p.slug);
            return (
              <div key={p.slug} className="absolute" style={{ left: x, top: y }}>
                {tapTarget(p.slug, `${p.sleep!.number}. ${p.name}`)}
                <span aria-hidden className={clsx("pointer-events-none absolute -translate-1/2", ROUTE_NUMBER)}>
                  {p.sleep!.number}
                </span>
                {named === p.slug && !pl?.visible && nameBubble(p.name, x)}
                {pl?.visible && pl.box && (
                  <span data-map-label="" aria-hidden className="absolute w-max rounded-lg border border-line bg-card/90 px-2 py-1 leading-tight shadow-card backdrop-blur-sm" style={{ left: pl.box.x0 - x, top: pl.box.y0 - y }}>
                    <span className="block text-meta font-semibold text-ink">{p.name}</span>
                    {pl.variant === 0 && sleepLine(p) && <span className="block text-xs whitespace-nowrap text-ink-2 tabular-nums">{sleepLine(p)}</span>}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
      {/* For screen readers: the places in order (the map itself is a picture). */}
      <ol className="sr-only" aria-label={r.route}>
        {sleeps.map((p) => (
          <li key={p.slug}>{[`${p.sleep!.number}. ${p.name}`, sleepLine(p)].filter(Boolean).join(", ")}</li>
        ))}
      </ol>

      {pulses.map((p, i) => (
        <div key={p.name} className="pointer-events-none absolute z-20" style={{ left: p.x, top: p.y }} aria-hidden>
          <span className="journey-pulse absolute -top-3 -left-3 size-6 rounded-full bg-accent" />
          <span className="journey-pulse journey-pulse-late absolute -top-3 -left-3 size-6 rounded-full bg-accent" />
          <span className="absolute -top-2 -left-2 size-4 rounded-full border-2 border-paper bg-accent shadow-card" />
          <span className={clsx("absolute rounded-full bg-accent px-2 py-0.5 text-xs font-semibold whitespace-nowrap text-on-accent", "-top-7", p.x > w * 0.55 ? "right-3" : "left-3", i > 0 && Math.hypot(p.x - pulses[0].x, p.y - pulses[0].y) < 90 && "-translate-y-6")}>{p.name}</span>
        </div>
      ))}

      {overlay && <div ref={top} className="absolute inset-x-0 top-0 z-30">{children}</div>}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-16 bg-linear-to-t from-paper to-transparent" aria-hidden />

      <div ref={switchRef} role="group" aria-label={f.viewLabel} className="absolute right-3 bottom-3 z-30 flex rounded-full border border-line-strong bg-card/95 p-0.5 text-xs font-semibold">
        {(["country", "world"] as const).map((v) => (
          <button key={v} type="button" aria-pressed={view === v} onClick={() => setPicked(v)} className={clsx("hit min-h-8 rounded-full px-3", view === v ? "bg-ink text-paper" : "text-ink-2")}>
            {f[v]}
          </button>
        ))}
      </div>

      {tiles === "ready" && (
        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" className="absolute bottom-1 left-2 z-30 text-xs text-ink-3">
          © OpenFreeMap © OpenStreetMap
        </a>
      )}
    </div>
  );
}
