/**
 * /itinerary: a scannable list of days, grouped by city, beside a map that
 * follows the reading position.
 *
 * Scroll sync: a throttled scroll listener picks the active day (the last card
 * whose top has passed a "reading line"). Phones: just below the sticky map; at
 * the top of the page there is no active day and the map shows the whole route.
 * Laptops: the day list scrolls in its own pane and the line sits just inside the
 * pane's top (DESKTOP_LINE), so the day at the top of the pane is the one on the
 * map: the first day is focused one scroll step down (the list starts just below
 * the line, which keeps the whole route for the very top), and a spacer under the
 * last day lets it reach the line too. Pointing at a day card (or tabbing to it)
 * also puts it on the map until the list scrolls again, and the map's "Whole
 * route" button scrolls back to the top. The active day is debounced (150ms)
 * before it moves the camera, so fast scrolling never queues moves: MapView
 * interrupts any in-flight animation for each new target. Same-city days glide;
 * a city change zooms out to frame both days, then in. Reduced motion jumps.
 *
 * With no day in focus the map is the whole trip (lib/trip-journey.ts): numbered
 * pins only where we sleep, small dots for the places we pass through, and the
 * journey as one line (the flight dashed). A flight day frames its Portugal
 * part; the far end shows as an edge indicator (components/map/fit.ts).
 */
import { RowMenu } from "@/components/ui/RowMenu";
import { useSwitch } from "@/lib/switches";
import clsx from "clsx";
import { BedDouble, CalendarCheck, ChevronDown, ChevronRight, ChevronUp, Map as MapIcon, MoreHorizontal, Plane, Route } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { DROP_IDEA_HREF } from "@/app/nav";
import { SuggestChangeButton, SuggestChangeDialog, OpenChanges, TRIP_TARGET } from "@/components/collab/SuggestChange";
import { FeatureScaffold } from "@/components/FeatureScaffold";
import { RoleEmptyState } from "@/components/RoleEmptyState";
import { LoadError } from "@/components/LoadError";
import { TripMap, type MapCamera, type MapLine, type MapPin } from "@/components/Map";
import { SkeletonList } from "@/components/Skeleton";
import { ItemState } from "@/components/ItemState";
import { DaysViewSwitch, useDaysView } from "@/components/itinerary/DaysView";
import { TripCalendar } from "@/components/itinerary/TripCalendar";
import { useIsDesktop } from "@/components/explore/ViewToggle";
import { bookAheadFor, stillOpen, travelLeg, travelWord } from "@/components/itinerary/helpers";
import { dayMap, mapStops } from "@/components/itinerary/dayPins";
import { CATEGORY } from "@/components/map/categories";
import { HOURS_PAGE, HoursLink, useHours } from "@/components/itinerary/Availability";
import { splitStopTitle } from "@/components/itinerary/Timeline";
import { WeatherChip } from "@/components/itinerary/Weather";
import { LEG_ICON } from "@/components/transport/legs";
import { useContent } from "@/lib/content";
import { addDays, fmtDay, fmtRange, weekday } from "@/lib/dates";
import { cityName, citySlug, itemHref, routeCities, useCities, useItemIndex, type City } from "@/lib/items";
import { nightOf, runOf, useNights } from "@/lib/nights";
import { useTripJourney } from "@/lib/trip-journey";
import { splitFar } from "@/components/map/fit";
import type { NightRun } from "@/shared/nights";
import { usePeople } from "@/lib/people";
import { useToday, useTripDays, type TripDay } from "@/lib/trip";
import { editedStops, planDay } from "@/shared/stop-edits";
import { useDayOverlay, useStopsOf } from "@/lib/day-plan";
import { t } from "@/i18n";
import { whenPresent } from "@/lib/when-present";
import { scrollBehavior } from "@/lib/motion";

const MAP_PREF = "itinerary-map";
/** Laptops: how far below the top of the list pane the reading line sits (px). */
const DESKTOP_LINE = 32;

interface Segment {
  city?: string;
  /** The run of nights it shows (src/shared/nights.ts): its number on the map, nights and beds. */
  run?: NightRun;
  days: TripDay[];
}

type Pt = [number, number];
interface DayGeo {
  city?: string;
  pins: MapPin[];
  lines: MapLine[];
  pts: Pt[];
}

/** Phones start with the map folded away (it takes a third of a small screen); "Show map" is remembered. */
function readPref(): boolean {
  try {
    return localStorage.getItem(MAP_PREF) === "expanded";
  } catch {
    return false;
  }
}
function writePref(open: boolean) {
  try {
    localStorage.setItem(MAP_PREF, open ? "expanded" : "collapsed");
  } catch {
    /* private mode: remember for this visit only */
  }
}

/** The phone's "⋯" beside List and Calendar: what else can be done with the whole plan, in words. */
function DaysMenu({ canSuggest }: { canSuggest: boolean }) {
  const people = usePeople();
  const hours = useHours();
  const navigate = useNavigate();
  const [suggesting, setSuggesting] = useState(false);
  const items = [
    ...(canSuggest && !people.readOnly ? [{ id: "suggest", label: t.collab.suggest.button, onSelect: () => setSuggesting(true) }] : []),
    ...(hours.shown ? [{ id: "hours", label: t.availability.itineraryLink(hours.blocks.length), onSelect: () => navigate(HOURS_PAGE) }] : []),
  ];
  if (!items.length) return null;
  return (
    <span className="sm:hidden">
      <RowMenu label={t.itinerary.list.more} trigger={<MoreHorizontal size={18} aria-hidden />} buttonClassName="btn btn-secondary btn-sm size-9 p-0" items={items} />
      {suggesting && <SuggestChangeDialog open onClose={() => setSuggesting(false)} scope="trip" targetId={TRIP_TARGET} itemName={t.itinerary.list.theItinerary} />}
    </span>
  );
}

/** How long a scroll to today may take on a laptop. */
const SETTLE_MS = 1200;

export default function ItineraryPage() {
  const clear = useSwitch("clear-pages");
  const { data, status, reload } = useContent();
  const days = useTripDays();
  const cities = useCities();
  const index = useItemIndex();
  const today = useToday();
  const desktop = useIsDesktop();
  const [view, setView] = useDaysView();
  const [scrolled, setScrolled] = useState<string | null>(null);
  /** Laptops: the day card last pointed at or tabbed to, until the list scrolls again. */
  const [pointed, setPointed] = useState<string | null>(null);
  const active = (desktop && pointed) || scrolled;
  const [camDate, setCamDate] = useState<string | null>(null);
  const [mapOpen, setMapOpen] = useState(readPref);
  const stickyRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // Desktop: the map is one fixed height that fits the screen from where the list starts (under the page header),
  // so it never runs below the bottom edge, before or after it sticks. Re-measured when the window or header changes.
  const [mapHeight, setMapHeight] = useState<number | null>(null);
  // Desktop: the day list scrolls in its own pane beside the map; the page itself (header, map) stays put.
  const listRef = useRef<HTMLDivElement>(null);
  const spacerRef = useRef<HTMLDivElement>(null);
  const location = useLocation();
  /** The day we came back from (DayPage's "Back to itinerary"). */
  const backTo = (location.state as { day?: string } | null)?.day;

  // The days grouped by where we sleep (src/shared/nights.ts), in the map's order: a day trip stays in the section of
  // the place we sleep in, the flight home in the last one. Days without a day file yet keep their own city.
  const nights = useNights();
  const segments = useMemo(() => {
    const out: Segment[] = [];
    for (const d of days) {
      const run = runOf(nights, d.date);
      const last = out.at(-1);
      if (run) {
        if (last?.run === run) last.days.push(d);
        else out.push({ city: run.place, run, days: [d] });
      } else if (last && !last.run && last.city === d.city) last.days.push(d);
      else out.push({ city: d.city, days: [d] });
    }
    return out;
  }, [days, nights]);

  const todayInTrip = days.some((d) => d.date === today);
  // A new trip has its dates and nothing else: no day has a place or a title (S-F26). One empty state, not one card per date.
  const planEmpty = !!data && days.every((d) => !d.title && !d.city && !d.day);
  /** Until the list has stopped moving by itself: the map shows the day it is going to, not the ones it passes. */
  const settling = useRef(0);
  const scrollToToday = () => {
    settling.current = Date.now() + SETTLE_MS;
    if (desktop) setPointed(today);
    document.getElementById(`day-${today}`)?.scrollIntoView({ block: "center", behavior: scrollBehavior() });
  };

  // Scroll once: back to the day we just left, else to today when the trip is under way.
  const did = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: run-once guard; today is read once, when the trip is under way
  useEffect(() => {
    if (did.current || !data) return;
    if (backTo) {
      // After the Shell's ScrollRestoration has put the page back where it was.
      const timer = setTimeout(() => {
        did.current = true;
        const el = document.getElementById(`day-${backTo}`);
        if (!el) return;
        // Phones: just below the sticky map and city header. Laptops: a third of the way down.
        const pane = desktop ? listRef.current : null;
        if (pane) {
          const box = pane.getBoundingClientRect();
          pane.scrollTo({ top: el.getBoundingClientRect().top - box.top + pane.scrollTop - box.height * 0.3 });
          return;
        }
        const line = (stickyRef.current?.getBoundingClientRect().bottom ?? 0) + 72;
        window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - line });
      }, 100);
      return () => clearTimeout(timer);
    }
    if (!todayInTrip) return;
    did.current = true;
    // When today's card exists, not after a fixed wait.
    return whenPresent(() => document.getElementById(`day-${today}`), scrollToToday);
  }, [todayInTrip, data, backTo]);

  const showMap = desktop || mapOpen;

  // biome-ignore lint/correctness/useExhaustiveDependencies: data changes where the list starts (header, banners), so re-measure
  useLayoutEffect(() => {
    if (!desktop) return;
    const measure = () => {
      const root = rootRef.current;
      if (!root) return;
      const top = Math.max(24, root.getBoundingClientRect().top + window.scrollY);
      setMapHeight(Math.max(256, Math.round(window.innerHeight - top - 24)));
    };
    measure();
    window.addEventListener("resize", measure);
    const ro = new ResizeObserver(measure);
    ro.observe(document.body);
    return () => {
      window.removeEventListener("resize", measure);
      ro.disconnect();
    };
  }, [desktop, data]);

  // Laptops: the spacer under the list lets the last day's card scroll up to the reading line, and no further.
  // biome-ignore lint/correctness/useExhaustiveDependencies: data and the pane's height change where the last card ends
  useLayoutEffect(() => {
    const pane = listRef.current;
    const spacer = spacerRef.current;
    if (!desktop || !pane || !spacer) return;
    const set = () => {
      const last = [...pane.querySelectorAll<HTMLElement>("[data-day]")].at(-1);
      if (!last) return;
      // Everything after the last card's top (the card, its section's end, the gaps) minus the spacer itself.
      const after = spacer.getBoundingClientRect().top - last.getBoundingClientRect().top;
      spacer.style.height = `${Math.max(24, Math.round(pane.clientHeight - DESKTOP_LINE - after - 1))}px`;
    };
    set();
    const ro = new ResizeObserver(set);
    ro.observe(pane);
    return () => {
      ro.disconnect();
      spacer.style.height = "";
    };
  }, [desktop, data, mapHeight]);

  // Phones: segment headers stick just below the sticky map.
  // biome-ignore lint/correctness/useExhaustiveDependencies: data and mapOpen mount/unmount the sticky element (ref), so the observer must re-attach
  useLayoutEffect(() => {
    const el = stickyRef.current;
    const root = rootRef.current;
    if (!el || !root || desktop) return;
    const set = () => root.style.setProperty("--itin-sticky", `${el.offsetHeight}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, [desktop, data, mapOpen]);

  // --- which day is being read
  // biome-ignore lint/correctness/useExhaustiveDependencies: data and days change which [data-day] nodes exist in the DOM, which compute() queries
  useEffect(() => {
    if (!data) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const compute = () => {
      timer = undefined;
      const els = [...document.querySelectorAll<HTMLElement>("[data-day]")];
      if (!els.length) return;
      const pane = desktop ? listRef.current : null;
      if (pane) {
        // Laptops: the day whose card has reached the line just inside the pane's top. Nothing has at the very top.
        const line = pane.getBoundingClientRect().top + DESKTOP_LINE;
        let cur: string | null = null;
        for (const el of els) {
          if (el.getBoundingClientRect().top <= line) cur = el.dataset.day!;
          else break;
        }
        return setScrolled(cur);
      }
      if (window.scrollY < 40) return setScrolled(null);
      const vh = window.innerHeight;
      const line = (stickyRef.current?.getBoundingClientRect().bottom ?? vh * 0.2) + vh * 0.12;
      const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      let cur: string | null = null;
      for (const el of els) {
        if (el.getBoundingClientRect().top <= line) cur = el.dataset.day!;
        else break;
      }
      if (atBottom && cur) cur = els.at(-1)!.dataset.day!;
      setScrolled(cur);
    };
    const onScroll = () => {
      if (Date.now() > settling.current) setPointed(null);
      if (!timer) timer = setTimeout(compute, 50);
    };
    compute();
    const scroller: HTMLElement | Window = (desktop && listRef.current) || window;
    scroller.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      clearTimeout(timer);
      scroller.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [data, days, desktop]);

  // Debounce what the map follows, so a fast scroll lands on one move.
  useEffect(() => {
    const timer = setTimeout(() => setCamDate(active), 150);
    return () => clearTimeout(timer);
  }, [active]);

  // --- map data
  const route = useMemo(() => routeCities(cities), [cities]);
  const cityPt = (slug?: string): Pt | undefined => {
    const c = slug ? cities.find((x) => x.slug === citySlug(slug)) : undefined;
    return c?.lat != null && c.lng != null ? [c.lng, c.lat] : undefined;
  };

  // Each day's pins follow the group's saved order and edits (src/shared/stop-edits.ts).
  const overlay = useDayOverlay();
  const stopsOf = useStopsOf();
  const geo = useMemo(() => {
    const m = new Map<string, DayGeo>();
    for (const d of days) {
      const { hotel } = nightOf(data, d.date);
      const extra: MapPin[] =
        hotel?.lat != null && hotel.lng != null
          ? [{ id: "hotel", itemId: hotel.id, lat: hotel.lat, lng: hotel.lng, label: hotel.name_en, kind: "hotel", icon: "hotel", color: CATEGORY.hotel.color, showLabel: true, href: itemHref("hotel", hotel.id) }]
          : [];
      // Planned as the Day page shows it: optional stops on a branch, skipped ones faded, the same numbers.
      const map = dayMap(d.day ? mapStops(planDay(d.date, stopsOf, overlay).stops) : [], index, extra, { date: d.date });
      const meta = (p: MapPin) => (p.number != null ? [p.sublabel, fmtDay(d.date)].filter(Boolean).join(" · ") : undefined);
      const pins = map.pins.map((p) => ({ ...p, id: `${d.date}:${p.id}`, meta: meta(p), sublabel: undefined }));
      const lines = map.lines.map((l) => ({ ...l, id: `${d.date}:${l.id}` }));
      m.set(d.date, { city: d.city, pins, lines, pts: [...pins.map((p) => [p.lng, p.lat] as Pt), ...lines.flatMap((l) => l.coordinates)] });
    }
    return m;
  }, [days, index, data, overlay, stopsOf]);

  const journey = useTripJourney();
  const overviewPts = useMemo(() => {
    const pts = [...journey.sleeps, ...journey.passes].map((p) => [p.lng, p.lat] as Pt);
    return pts.length ? pts : route.map((c) => [c.lng!, c.lat!] as Pt);
  }, [journey, route]);

  /**
   * Where the camera goes for a day: its stops + hotel (a flight day: its Portugal part, the far end shows as an
   * edge indicator), else the day's travel leg, else the city.
   */
  const target = (date: string): { city?: string; pts: Pt[] } => {
    const g = geo.get(date);
    if (g?.pts.length) {
      const pins = g.pins.map((p) => [p.lng, p.lat] as Pt);
      const { isFar } = splitFar(pins);
      if (!pins.some(isFar)) return g;
      // Lines reaching the far end (the flight) aren't framed: their near half would pull the frame out to sea.
      return { city: g.city, pts: [...pins.filter((p) => !isFar(p)), ...g.lines.filter((l) => !l.coordinates.some(isFar)).flatMap((l) => l.coordinates)] };
    }
    const leg = travelLeg(data, date);
    const legPts = leg ? [cityPt(leg.from_city), cityPt(leg.to_city)].filter((p): p is Pt => !!p) : [];
    if (legPts.length) return { city: g?.city, pts: legPts };
    const c = cityPt(g?.city);
    return { city: g?.city, pts: c ? [c] : overviewPts };
  };

  // The camera target for the followed day (an effect, not a memo: it compares with the previous target).
  const prevCam = useRef<{ city?: string; pts: Pt[] } | null>(null);
  const [camera, setCamera] = useState<MapCamera | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: target() is a render closure over data/geo; re-aim only when the followed day, geo or overview change
  useEffect(() => {
    if (!camDate) {
      prevCam.current = null;
      setCamera(overviewPts.length ? { key: `overview:${overviewPts.length}`, bounds: overviewPts, maxZoom: 6 } : null);
      return;
    }
    const next = target(camDate);
    const p = prevCam.current;
    prevCam.current = next;
    const cityChange = !!p && p.city !== next.city;
    setCamera({
      key: `${camDate}:${next.pts.length}`,
      bounds: next.pts,
      via: cityChange ? [...p!.pts, ...next.pts] : undefined,
      mode: p && !cityChange ? "ease" : "fly",
      maxZoom: next.pts.length === 1 ? 13 : 15,
    });
  }, [camDate, geo, overviewPts]);

  // A focused day shows only that day: its own stops, route and hotel, nothing of the other days (the whole route
  // would be an underlay that reads as part of the day). With no day focused, the whole trip (lib/trip-journey.ts).
  const { pins, lines } = useMemo(() => {
    const day = camDate ? geo.get(camDate) : undefined;
    if (camDate) return { pins: day?.pins ?? [], lines: day?.lines ?? [] };
    return journeyMap(journey);
  }, [geo, camDate, journey]);

  const focusLabel = camDate ? `${fmtDay(camDate)}${geo.get(camDate)?.city ? ` · ${placeName(cities, geo.get(camDate)!.city)}` : ""}` : t.itinerary.list.wholeRoute;

  const map = (className: string) => (
    // On phones the map is a sticky panel: the list scrolls under it, so one finger can pan it.
    <TripMap gestures={desktop ? "cooperative" : "full"} pins={pins} lines={lines} camera={camera} ariaLabel={t.itinerary.list.mapLabel(focusLabel)} maxZoom={15} padding={56} className={className} fit={camDate ? "local" : "all"} basemapPlaces={!!camDate} />
  );

  /** Back to the whole trip: the list scrolls to its top (where no day is focused). */
  const wholeRoute = () => {
    settling.current = 0;
    setPointed(null);
    const pane = desktop ? listRef.current : null;
    if (pane) pane.scrollTo({ top: 0, behavior: scrollBehavior() });
    else window.scrollTo({ top: 0, behavior: scrollBehavior() });
    setScrolled(null);
  };
  const wholeRouteButton = active && (
    <button
      type="button"
      onClick={wholeRoute}
      data-map-obstacle
      className="press hit pointer-events-auto inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-line bg-card/95 px-3 text-xs font-medium text-ink-2 shadow-card backdrop-blur hover:text-ink"
    >
      <Route size={14} aria-hidden /> {t.itinerary.list.wholeRoute}
    </button>
  );

  const toggleMap = (open: boolean) => {
    setMapOpen(open);
    writePref(open);
  };

  const suggest = !planEmpty && <SuggestChangeButton scope="trip" targetId={TRIP_TARGET} itemName={t.itinerary.list.theItinerary} phoneIcon />;
  return (
    <FeatureScaffold
      group="itinerary"
      about={clear ? undefined : t.itinerary.list.lede}
      phoneLede="hide"
      actions={
        data && (
          <>
            <DaysViewSwitch value={view} onChange={setView} />
            {todayInTrip && !planEmpty && view === "list" && (
              <button className="btn btn-secondary btn-sm" onClick={scrollToToday}>
                <CalendarCheck size={16} aria-hidden className="hidden sm:block" /> {t.itinerary.today}
              </button>
            )}
            {clear ? (
              <>
                {/* Words where there is room; on a phone one menu that says them, never two icons to guess. */}
                <span className="hidden items-center gap-2 sm:flex">
                  {suggest}
                  <HoursLink />
                </span>
                <DaysMenu canSuggest={!planEmpty} />
              </>
            ) : (
              <>
                {suggest}
                <HoursLink />
              </>
            )}
          </>
        )
      }
    >
      <OpenChanges targetId={TRIP_TARGET} className="mb-4" />
      {!data && status === "error" ? (
        <LoadError onRetry={reload} />
      ) : !data ? (
        <SkeletonList rows={5} rowClassName="h-24" />
      ) : view === "calendar" ? (
        <TripCalendar />
      ) : planEmpty ? (
        <RoleEmptyState
          words={t.empty.days}
          step={(label, role) => (
            <Link to={role === "owner" ? "/plan/edit" : DROP_IDEA_HREF} className="btn btn-secondary">
              {label}
            </Link>
          )}
        />
      ) : (
        <div ref={rootRef} className="lg:grid lg:h-[calc(100dvh-14rem)] lg:min-h-64 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-8" style={desktop && mapHeight ? { height: mapHeight } : undefined}>
          {route.length > 0 &&
            (desktop ? (
              <aside aria-label={t.itinerary.list.routeMap} className="order-2 flex min-h-0 flex-col">
                <div className="relative flex min-h-0 flex-1 flex-col" data-map-host>
                  {map("min-h-0 flex-1")}
                  {wholeRouteButton && <div className="pointer-events-none absolute top-3 left-3 z-10">{wholeRouteButton}</div>}
                </div>
                <p className="mt-2 shrink-0 text-center text-xs text-ink-3">
                  {focusLabel}
                </p>
              </aside>
            ) : (
              <div
                ref={stickyRef}
                className="sticky top-[calc(var(--header-row,3.5rem)+env(safe-area-inset-top)+var(--dev-bar-h,0px))] z-20 -mx-4 mb-4 border-b border-line bg-paper/90 px-4 pt-1 pb-2 backdrop-blur-md sm:-mx-6 sm:px-6"
              >
                {showMap ? (
                  <div className="relative" data-map-host>
                    {map("h-[36dvh] min-h-56")}
                    <div className="pointer-events-none absolute top-2 right-14 left-2 z-10 flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => toggleMap(false)}
                        data-map-obstacle
                        aria-expanded
                        className="press hit pointer-events-auto inline-flex h-8 shrink-0 items-center gap-1 rounded-full border border-line bg-card/95 px-3 text-xs font-medium text-ink-2 shadow-card backdrop-blur"
                      >
                        <ChevronUp size={14} aria-hidden /> {t.itinerary.list.hideMap}
                      </button>
                      <span data-map-obstacle className="min-w-0 truncate rounded-full bg-card/90 px-2.5 py-1 text-xs font-medium text-ink-2 shadow-card">
                        {focusLabel}
                      </span>
                    </div>
                  </div>
                ) : (
                  <button type="button" onClick={() => toggleMap(true)} aria-expanded={false} className="press flex min-h-11 w-full items-center gap-2 py-1 text-left text-sm text-ink-2">
                    <MapIcon size={16} className="shrink-0 text-ink-3" aria-hidden />
                    <span className="shrink-0 font-medium text-ink">{t.itinerary.showMap}</span>
                    <span className="min-w-0 text-ink-3">· {focusLabel}</span>
                    <ChevronDown size={16} className="ml-auto shrink-0 text-ink-3" aria-hidden />
                  </button>
                )}
              </div>
            ))}
          <div ref={listRef} className="min-w-0 space-y-10 lg:order-1 lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain lg:pr-3 lg:pb-6">
            {segments.map((seg, si) => (
              <CitySegment key={`${seg.city}-${si}`} seg={seg} today={today} active={active} onPoint={desktop ? setPointed : undefined} />
            ))}
            {/* Room for the last days to reach the reading line (laptops: exactly enough for the last day). */}
            <div ref={spacerRef} aria-hidden className="h-[20vh] lg:h-[40vh]" />
          </div>
        </div>
      )}
    </FeatureScaffold>
  );
}

/** A place that may not be one of our cities ("faraway" from a leg's slug). */
const placeLabel = (cities: City[], slug: string) => {
  const en = cityName(cities, slug).en;
  return en.charAt(0).toUpperCase() + en.slice(1);
};

const placeName = (cities: City[], slug?: string) => (slug === "transit" ? t.itinerary.inTransit : cityName(cities, slug).en);

function CitySegment({ seg, today, active, onPoint }: { seg: Segment; today: string; active: string | null; onPoint?: (date: string) => void }) {
  const cities = useCities();
  const c = seg.city === "transit" ? { en: t.itinerary.inTransit, zh: undefined } : cityName(cities, seg.city);
  const first = seg.days[0].date;
  const last = seg.days.at(-1)!.date;
  // The nights and beds of this run (src/shared/nights.ts), numbered as the map's pins are.
  const nights = useNights();
  const run = seg.run;
  // Where we sleep: from the night we arrive to the morning we leave, as Home's map and the hotel say it (one night is "11–12 Feb").
  const slept = seg.days.flatMap((d) => (nights.byDate.get(d.date)?.place ? [d.date] : []));
  const beds = (run?.beds ?? []).flatMap((id) => nights.hotel(id)?.name_en ?? []);

  return (
    <section>
      <div className="sticky top-[calc(var(--header-row,3.5rem)+env(safe-area-inset-top)+var(--itin-sticky,0px)+var(--dev-bar-h,0px))] z-10 -mx-4 mb-3 border-b border-line bg-paper px-4 py-2 sm:-mx-6 sm:px-6 lg:static lg:mx-0 lg:border-0 lg:bg-transparent lg:px-0 lg:backdrop-blur-none">
        {/* The dates move under the name when both do not fit on one line (large text, a long name), never over it. */}
        <div className="flex flex-wrap items-center gap-x-2">
          {run?.number != null && (
            <span aria-hidden className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-semibold text-on-accent tabular-nums">
              {run.number}
            </span>
          )}
          <h2 className="min-w-0 font-display text-xl font-medium [overflow-wrap:anywhere] text-ink">
            {c.en || t.itinerary.toBePlanned}
          </h2>
          <span className="ml-auto shrink-0 text-xs text-ink-3">
            {fmtRange(slept[0] ?? first, slept.length ? addDays(slept[slept.length - 1], 1) : last)}
            {!!run?.nights && ` · ${t.itinerary.list.nights(run.nights)}`}
          </span>
        </div>
        {beds.length > 0 && (
          <p className="mt-0.5 flex min-w-0 items-baseline gap-1.5 text-meta text-ink-2">
            <BedDouble size={14} className="shrink-0 translate-y-0.5 text-ink-3" aria-hidden />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <span className="font-semibold text-ink">{t.itinerary.sleep.label}:</span> {beds.join(" · ")}
            </span>
          </p>
        )}
      </div>
      <ol className="relative space-y-3 border-l border-line-strong pl-4 sm:pl-5">
        {seg.days.map((d) => (
          <li key={d.date} className="relative">
            <span
              className={clsx(
                "absolute top-5 -left-[1.4rem] size-2.5 rounded-full border-2 border-paper sm:-left-[1.65rem]",
                d.date === today ? "bg-accent" : "bg-line-strong",
              )}
              aria-hidden
            />
            <DayCard d={d} today={today} active={active === d.date} onPoint={onPoint} />
          </li>
        ))}
      </ol>
    </section>
  );
}

function DayCard({ d, today, active, onPoint }: { d: TripDay; today: string; active: boolean; onPoint?: (date: string) => void }) {
  const { data } = useContent();
  const people = usePeople();
  const cities = useCities();
  const c = d.city === "transit" ? { en: t.itinerary.inTransit } : cityName(cities, d.city);
  const isToday = d.date === today;
  const overlay = useDayOverlay();
  const stopsOf = useStopsOf();
  const stops = useMemo(() => (d.day ? editedStops(d.date, stopsOf, overlay) : []), [d, stopsOf, overlay]);
  const leg = travelLeg(data, d.date);
  const toBook = useMemo(
    () => bookAheadFor(data, d.date, stops.map((s) => s.ref).filter((x): x is string => !!x), people).filter(stillOpen).length,
    [data, d.date, stops, people],
  );
  const past = d.date < today;
  const summary =
    d.day?.summary ??
    stops
      .filter((s) => s.kind !== "transport")
      .map((s) => splitStopTitle(s.title).name)
      .join(" · ");
  const LegIcon = leg ? (LEG_ICON[leg.kind] ?? Plane) : null;
  // Laptops: resting the pointer on a card (a real move, not the list scrolling under it) shows its day on the map.
  const dwell = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(dwell.current), []);
  const pointHandlers = onPoint
    ? {
        onPointerMove: (e: React.PointerEvent) => {
          if (e.pointerType !== "mouse" || (!e.movementX && !e.movementY)) return;
          clearTimeout(dwell.current);
          dwell.current = setTimeout(() => onPoint(d.date), 120);
        },
        onPointerLeave: () => clearTimeout(dwell.current),
        onFocus: (e: React.FocusEvent<HTMLElement>) => e.currentTarget.matches(":focus-visible") && onPoint(d.date),
      }
    : {};

  return (
    <Link
      id={`day-${d.date}`}
      data-day={d.date}
      to={`/itinerary/${d.date}`}
      aria-current={isToday ? "date" : undefined}
      {...pointHandlers}
      className={clsx(
        "press card group @container block scroll-mt-32 p-4 transition-[border-color,box-shadow] duration-(--motion-base) hover:border-line-strong",
        isToday && "border-accent bg-accent-soft",
        active && !isToday && "border-accent/50 shadow-float",
        past && "is-dimmed",
      )}
    >
      {/* Narrow in rem (a phone with large text): the date is a line of its own above the day, so the day keeps the width. */}
      <div className="flex items-start gap-3 @max-[14rem]:flex-wrap">
        <div className="w-10 shrink-0 text-center @max-[14rem]:flex @max-[14rem]:w-auto @max-[14rem]:items-baseline @max-[14rem]:gap-1.5">
          <div className="text-xs font-semibold text-ink-3">{weekday(d.date)}</div>
          <div className="font-display text-2xl leading-none font-medium tabular-nums">{Number(d.date.slice(8))}</div>
        </div>
        <div className="min-w-0 flex-1 @max-[14rem]:order-last @max-[14rem]:basis-full">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="min-w-0 text-copy leading-snug font-semibold break-words text-ink">{d.title ?? (c.en || t.itinerary.toBePlanned)}</h3>
            {isToday && <span className="rounded-full bg-accent px-2 py-0.5 text-xs font-semibold text-on-accent">{t.itinerary.today}</span>}
          </div>
          {/* The day in a line or two: the day file's summary, else its stops; whole where the card is narrow for its text size. */}
          {summary && <p className="mt-1 line-clamp-2 text-meta leading-snug text-ink-2 @max-[14rem]:line-clamp-none">{summary}</p>}
          {/* Everything at a glance sits on one row, so the title and summary get the card's full width on a phone. */}
          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs">
            <WeatherChip date={d.date} city={d.city} />
            {leg && LegIcon && (
              <span className="inline-flex items-center gap-1 text-ink-2">
                <LegIcon size={14} className="shrink-0 text-ink-3" aria-hidden />
                {t.itinerary.travelTo(travelWord(leg), placeLabel(cities, leg.to_city))}
                {leg.depart_time && <span className="tabular-nums text-ink-3">{leg.depart_time}</span>}
              </span>
            )}
            {(d.status === "booked" || d.status === "confirmed") && <ItemState state="booked" />}
            {toBook > 0 && <span className="rounded-full bg-highlight-soft px-2 py-0.5 font-medium text-highlight">{t.itinerary.list.toBook(toBook)}</span>}
          </div>
        </div>
        <ChevronRight size={16} className="mt-1 shrink-0 text-ink-3 transition-transform @max-[14rem]:ml-auto duration-(--motion-fast) group-hover:translate-x-0.5" />
      </div>
    </Link>
  );
}

/** The whole trip on the Days map: numbered pins where we sleep, small named dots where we pass, one journey line. */
function journeyMap(j: ReturnType<typeof useTripJourney>): { pins: MapPin[]; lines: MapLine[] } {
  const pins: MapPin[] = [
    ...j.sleeps.map((p) => ({
      id: `city-${p.slug}`,
      itemId: `dest-${p.slug}`,
      lat: p.lat,
      lng: p.lng,
      label: p.name,
      number: p.sleep!.number,
      color: "var(--accent)",
      labelPriority: 1 + p.sleep!.number / 100,
      href: `/destinations/${p.slug}`,
    })),
    ...j.passes.map((p, i) => ({
      id: `pass-${p.slug}`,
      itemId: `dest-${p.slug}`,
      lat: p.lat,
      lng: p.lng,
      label: p.name,
      size: "sm" as const,
      color: "var(--accent)",
      showLabel: true,
      labelPriority: 2 + i / 100,
    })),
  ];
  const lines: MapLine[] = j.paths.map((p) => ({ id: p.id, coordinates: p.points, color: "var(--accent)", width: p.mode === "flight" ? 2 : 2.5, dashed: p.mode === "flight" }));
  return { pins, lines };
}
