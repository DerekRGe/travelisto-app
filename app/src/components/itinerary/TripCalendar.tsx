/**
 * The itinerary as a week view (issue 73): days as columns and hours down one shared axis, the way a calendar app draws a week.
 * Plan items are boxes at their start time, as tall as they last, side by side where they overlap. Stops with no time sit in an
 * "any time" row above the hours. People's unavailable hours are striped strips down the left of each day, a lane per person, so a
 * stop that overlaps them is seen against them at a glance and also says who can't be there.
 *
 * A unavailable strip is told apart from a plan box in more than colour: a dashed edge and stripes, the person's avatar, and the
 * word "unavailable" with their name, the hours and the reason in its label and in the line that opens when it is tapped.
 * Followers get the same grid from the plan they are served and no strips (they have none).
 *
 * Flights (issue 98) are drawn from their real moments, in the time zone chosen above the grid (the device's own by default): a plane
 * icon, a solid dark left edge and the zone's name tell them from plan boxes, which stay on the trip's local clock. A journey that cannot
 * be timed keeps its plan boxes, marked as having no known length.
 *
 * How many days fit follows the width: seven beside a laptop's sidebar, two on a phone, and the buttons above page through the
 * trip a screenful at a time. The hour axis is only as long as the shown days need, and the grid scrolls to the first block.
 */
import clsx from "clsx";
import { CalendarOff, ChevronLeft, ChevronRight, Plane, X } from "lucide-react";
import { type CSSProperties, type ReactNode, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { Avatar } from "@/components/Avatar";
import { HelpTip } from "@/components/ui/HelpTip";
import { iconOnly } from "@/components/ui/iconOnly";
import { splitStopTitle } from "@/components/itinerary/Timeline";
import { t } from "@/i18n";
import { fmtDate, fmtDay, fmtRange } from "@/lib/dates";
import { readCalendarZone, writeCalendarZone } from "@/lib/calendar-zone";
import { useDayOverlay, useStopsOf } from "@/lib/day-plan";
import { useJourneyTimes } from "@/lib/journey-zones";
import { cityName, useCities, useItemIndex } from "@/lib/items";
import { usePeople } from "@/lib/people";
import { nameOfId } from "@/lib/roster";
import { useToday, useTripDays, type TripDay } from "@/lib/trip";
import { deviceZone, zonePlace, zoneShort } from "@/lib/zone-names";
import type { Availability } from "@/shared/availability";
import { durationText } from "@/shared/journey-times";
import type { TransportLeg } from "@/shared/schema";
import { editedStops } from "@/shared/stop-edits";
import { tripSettings } from "@/shared/trip-settings";
import { type CalDay, type CalRange, type FlightView, type PlacedAway, type PlacedFlight, type PlacedStop, type PlacedWait, calendarPage, clockText, columnsFor, flightPlan, hourMarks, pageCount, pageDays, pageOf, place, startPage, withFlightDates } from "./calendar";
import { ZoneSelect } from "./ZoneSelect";

const NONE: Availability[] = [];
/** The height of one hour of the axis, in px. */
const HOUR_PX = 56;
/** The time gutter's width and the narrowest a day may be, in px: they decide how many days fit. */
const GUTTER_PX = 56;
const MIN_DAY_PX = 144;
/** One lane of unavailable hours, in rem, and the most lanes drawn at that width (more share the same width). */
const LANE_REM = 1.75;
const MAX_RAIL_LANES = 3;

/** How many days fit, read from the width of `ref`'s element and kept up to date. Seven when the width cannot be read. */
function useColumns(ref: RefObject<HTMLElement | null>): number {
  const [n, setN] = useState(7);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setN(columnsFor(el.clientWidth || 7 * MIN_DAY_PX + GUTTER_PX, GUTTER_PX, MIN_DAY_PX));
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return n;
}

const range = (a: string, b: string) => t.calendar.hours(a, b);
const stopRange = (s: PlacedStop) => range(s.time, s.end ?? clockText(s.to));

/** The days a calendar shows: those the plan lays out (a day with no file yet is still a day, with nothing planned), and any date a flight falls on in the chosen zone. `device`: the viewer's own zone (the browser's unless a test says so). */
export function TripCalendar({ className, device: deviceProp }: { className?: string; device?: string }) {
  const days = useTripDays();
  const people = usePeople();
  const overlay = useDayOverlay();
  const stopsOf = useStopsOf();
  const today = useToday();
  const wrap = useRef<HTMLElement>(null);
  const perPage = useColumns(wrap);
  const tripDates = useMemo(() => days.map((d) => d.date), [days]);
  const index = useItemIndex();
  const timesOf = useJourneyTimes();
  const device = useMemo(() => deviceProp ?? deviceZone() ?? tripSettings().timeZone, [deviceProp]);
  const [chosen, setChosen] = useState<string | null>(readCalendarZone);
  const zone = chosen ?? device;
  const pickZone = (z: string) => {
    const next = z === device ? null : z;
    writeCalendarZone(next);
    setChosen(next);
    setPicked(null);
  };
  // Every flight the plan's stops refer to, on any day: a flight that leaves on one page lands on another.
  const journeys = useMemo(() => {
    const seen = new Map<string, FlightView["journeys"][number]>();
    for (const date of tripDates)
      for (const s of editedStops(date, stopsOf, overlay)) {
        const item = s.ref ? index.get(s.ref) : undefined;
        if (!s.ref || seen.has(s.ref) || item?.kind !== "transport" || (item.item as TransportLeg).kind !== "flight") continue;
        seen.set(s.ref, { id: s.ref, times: timesOf(item.item as TransportLeg) });
      }
    return [...seen.values()];
  }, [tripDates, stopsOf, overlay, index, timesOf]);
  const plan = useMemo(() => flightPlan({ zone, journeys }), [zone, journeys]);
  const dates = useMemo(() => withFlightDates(tripDates, plan), [tripDates, plan]);
  const tripZones = useMemo(() => {
    const s = tripSettings();
    const all = [s.timeZone, ...Object.values(s.cityZones ?? {}), ...journeys.flatMap((j) => (j.times?.flights ?? []).flatMap((f) => [f.from.zone, f.to.zone]))];
    return [...new Set(all.filter((z): z is string => !!z))];
  }, [journeys]);
  const [anchor, setAnchor] = useState<number | null>(null);
  const todayIndex = dates.indexOf(today);
  const page = Math.min(pageOf(anchor ?? Math.max(0, startPage(dates, today, perPage) * perPage), perPage), pageCount(dates.length, perPage) - 1);
  const pages = pageCount(dates.length, perPage);
  const shown = pageDays(dates, page, perPage);
  const blocks = people.isTraveler ? (people.state?.availability ?? NONE) : NONE;
  const layout = useMemo(
    () =>
      calendarPage(
        shown,
        (date) => editedStops(date, stopsOf, overlay),
        blocks,
        plan,
      ),
    [shown, stopsOf, overlay, blocks, plan],
  );
  const byDate = new Map(days.map((d) => [d.date, d]));
  const [picked, setPicked] = useState<string | null>(null);
  const pickedAway = picked ? layout.days.flatMap((d) => d.away.map((a) => ({ day: d.date, a }))).find((x) => x.a.id === picked) : undefined;
  const go = (to: number) => {
    setPicked(null);
    setAnchor(to * perPage);
  };
  const empty = layout.days.every((d) => d.anyTime.length === 0 && d.stops.length === 0 && d.away.length === 0 && d.flights.length === 0);
  const noon = Date.parse(`${shown[0] ?? tripDates[0] ?? tripSettings().dates.start}T12:00:00Z`);
  const tripShort = zoneShort(tripSettings().timeZone, noon);

  return (
    <section ref={wrap} aria-labelledby="trip-calendar" className={clsx("min-w-0", className)}>
      <h2 id="trip-calendar" className="sr-only">
        {t.calendar.heading}
      </h2>
      {/* One bar for the page's controls: the buttons sit with their label, and it stays in view under the phone header while the days scroll. */}
      <div className="sticky top-[calc(var(--header-row,3.5rem)+env(safe-area-inset-top)+var(--dev-bar-h,0px))] z-20 -mx-4 mb-3 flex flex-wrap items-center gap-x-1.5 gap-y-1 border-b border-line bg-paper/90 px-4 py-2 backdrop-blur-md sm:-mx-6 sm:px-6 lg:top-[var(--dev-bar-h,0px)] lg:mx-0 lg:px-0" data-cal-bar>
        {todayIndex >= 0 && (
          <button type="button" className="btn btn-secondary btn-sm mr-1" disabled={pageOf(todayIndex, perPage) === page} onClick={() => go(pageOf(todayIndex, perPage))}>
            {t.itinerary.today}
          </button>
        )}
        <button type="button" className="btn btn-secondary btn-sm shrink-0" disabled={page === 0} onClick={() => go(page - 1)} aria-label={t.calendar.earlier} title={t.calendar.earlier} {...iconOnly("previous")}>
          <ChevronLeft size={16} aria-hidden />
        </button>
        <p className="whitespace-nowrap px-1 text-center text-copy font-semibold tabular-nums text-ink">
          {shown.length > 0 && fmtRange(shown[0], shown[shown.length - 1])}
          {pages > 1 && <span className="ml-2 hidden text-meta font-normal text-ink-2 sm:inline">{t.calendar.page(page + 1, pages)}</span>}
        </p>
        <button type="button" className="btn btn-secondary btn-sm shrink-0" disabled={page >= pages - 1} onClick={() => go(page + 1)} aria-label={t.calendar.later} title={t.calendar.later} {...iconOnly("next")}>
          <ChevronRight size={16} aria-hidden />
        </button>
        <span className="flex shrink-0 items-center gap-1 pl-2">
          <ZoneSelect value={zone} device={device} short={zoneShort(zone, noon)} tripZones={tripZones} onChange={pickZone} />
          <HelpTip label={t.calendar.helpLabel}>{people.isTraveler ? t.calendar.legend : t.calendar.legendFollower}</HelpTip>
        </span>
      </div>
      <Grid
        layout={layout}
        today={today}
        byDate={byDate}
        zone={zoneShort(zone, noon)}
        label={t.calendar.gridLabel(shown.length > 0 ? fmtRange(shown[0], shown[shown.length - 1]) : "")}
        picked={picked}
        onPick={(id) => setPicked((p) => (p === id ? null : id))}
        detail={pickedAway && <AwayDetail day={pickedAway.day} a={pickedAway.a} onClose={() => setPicked(null)} />}
        key={page}
      />
      {empty && <p className="mt-3 text-sm text-ink-3">{t.calendar.nothingThesePlanned}</p>}
      <p className="mt-3 text-meta text-ink-3">{t.calendar.zoneNote(tripShort, zonePlace(zone))}</p>
    </section>
  );
}

function Grid({
  layout,
  today,
  byDate,
  zone,
  label,
  picked,
  onPick,
  detail,
}: {
  layout: { days: CalDay[]; range: CalRange; firstAt?: number };
  today: string;
  byDate: Map<string, TripDay>;
  zone: string;
  label: string;
  picked: string | null;
  onPick: (id: string) => void;
  detail: ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const { range: r, days, firstAt } = layout;
  const bodyPx = (r.toHour - r.fromHour) * HOUR_PX;
  const marks = hourMarks(r);

  // Open at the first block (a half hour above it), not at the top of an empty morning.
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = firstAt === undefined ? 0 : Math.max(0, ((firstAt - r.fromHour * 60 - 30) / 60) * HOUR_PX);
  }, [firstAt, r.fromHour]);

  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must be reachable by keyboard to be scrolled
    <div ref={scroller} role="region" aria-label={label} tabIndex={0} className="relative max-h-[65dvh] md:max-h-[75dvh] overflow-y-auto overflow-x-hidden overscroll-contain rounded-xl border border-line bg-paper" data-cal-grid>
      <div className="grid" style={{ gridTemplateColumns: `${GUTTER_PX}px repeat(${days.length}, minmax(0, 1fr))`, gridTemplateRows: `auto auto ${bodyPx}px` }}>
        <div aria-hidden className="col-start-1 row-span-3 row-start-1 grid grid-rows-subgrid">
          <div className="sticky top-0 z-20 flex h-14 items-end justify-end border-b border-line bg-paper px-1 pb-1.5 text-right text-xs leading-tight text-ink-3">{zone}</div>
          <div className="sticky top-14 z-10 flex items-center justify-end border-b border-line bg-paper px-1 text-right text-xs leading-tight text-ink-3">{t.calendar.anyTime}</div>
          <div className="relative">
            {marks.map((m, i) => (
              <span key={m.hour} className={clsx("absolute right-2 text-xs tabular-nums text-ink-3", i > 0 && "-translate-y-1/2")} style={{ top: `${m.top}%` }}>
                {m.label}
              </span>
            ))}
          </div>
        </div>
        {days.map((d) => (
          <DayColumn key={d.date} day={d} trip={byDate.get(d.date)} today={today} range={r} bodyPx={bodyPx} picked={picked} onPick={onPick} />
        ))}
      </div>
      <div className="sticky bottom-0 z-30 h-0">{detail}</div>
    </div>
  );
}

function DayColumn({ day, trip, today, range: r, bodyPx, picked, onPick }: { day: CalDay; trip?: TripDay; today: string; range: CalRange; bodyPx: number; picked: string | null; onPick: (id: string) => void }) {
  const cities = useCities();
  const index = useItemIndex();
  const isToday = day.date === today;
  const city = !trip ? t.calendar.outsideTrip : trip.city ? (trip.city === "transit" ? t.itinerary.inTransit : cityName(cities, trip.city).en) : "";
  const headingId = `cal-${day.date}`;
  const railLanes = Math.min(day.awayLanes, MAX_RAIL_LANES);
  const rail = railLanes * LANE_REM;
  const laneRem = day.awayLanes ? rail / day.awayLanes : 0;
  return (
    <section id={`day-${day.date}`} aria-labelledby={headingId} aria-current={isToday ? "date" : undefined} data-cal-day={day.date} className={clsx("row-span-3 row-start-1 grid min-w-0 grid-rows-subgrid border-l border-line", isToday && "bg-accent-soft")}>
      <h3 id={headingId} className={clsx("sticky top-0 z-20 h-14 border-b border-line text-sm font-semibold", isToday ? "bg-accent-soft text-ink" : "bg-paper text-ink")}>
        {/* A date the trip has no day for (a flight lands on it) has no day page to open. */}
        {(() => {
          const head = (
            <>
              <span className="truncate">{fmtDay(day.date)}</span>
              <span className="flex min-w-0 items-center gap-1 text-xs font-normal text-ink-2">
                {isToday && <span className="shrink-0 rounded-full bg-accent px-1.5 py-px font-semibold text-on-accent">{t.itinerary.today}</span>}
                {city && <span className="truncate">{city}</span>}
              </span>
            </>
          );
          return trip ? (
            <Link to={`/itinerary/${day.date}`} aria-label={t.calendar.openDay(fmtDay(day.date))} className="hit flex h-full min-w-0 flex-col justify-center gap-0.5 px-2 hover:bg-sunken">
              {head}
            </Link>
          ) : (
            <div className="flex h-full min-w-0 flex-col justify-center gap-0.5 px-2">{head}</div>
          );
        })()}
      </h3>
      <ul aria-label={t.calendar.anyTimeLabel(fmtDay(day.date))} className={clsx("sticky top-14 z-10 flex min-h-8 min-w-0 flex-col gap-1 border-b border-line p-1", isToday ? "bg-accent-soft" : "bg-paper")}>
        {day.anyTime.map((s) => (
          <li key={s.id} className="min-w-0">
            <Link to={(s.ref && index.get(s.ref)?.href) || `/itinerary/${day.date}`} className="block min-w-0 rounded-md border border-line-strong bg-card px-1.5 py-1 text-xs text-ink hover:border-accent" aria-label={withUnknown(t.calendar.stopLabel(fmtDay(day.date), s.word ?? t.calendar.anyTime, s.title), s.lengthUnknown)}>
              <span className="block truncate font-medium">{splitStopTitle(s.title).name}</span>
              {s.word && <span className="block truncate text-ink-2">{s.word}</span>}
              {s.lengthUnknown && <span className="block text-ink-2">{t.calendar.lengthUnknown}</span>}
            </Link>
          </li>
        ))}
      </ul>
      <div className="relative min-w-0" style={{ height: bodyPx, backgroundImage: "linear-gradient(to bottom, var(--line) 1px, transparent 1px)", backgroundSize: `100% ${HOUR_PX}px` }}>
        <ul className="pointer-events-none absolute inset-0">
          {day.waits.map((w) => (
            <li key={w.id}>
              <WaitBand w={w} range={r} rail={rail} />
            </li>
          ))}
          {day.flights.map((f) => (
            <li key={f.id}>
              <FlightBox f={f} date={day.date} href={index.get(f.legId)?.href ?? `/itinerary/${day.date}`} range={r} rail={rail} />
            </li>
          ))}
          {day.stops.map((s) => (
            <li key={s.id}>
              <PlanBox s={s} date={day.date} href={(s.ref && index.get(s.ref)?.href) || `/itinerary/${day.date}`} range={r} rail={rail} />
            </li>
          ))}
        </ul>
        <ul className="pointer-events-none absolute inset-0">
          {day.away.map((a) => (
            <li key={a.id}>
              <AwayStrip a={a} date={day.date} range={r} laneRem={laneRem} lanes={day.awayLanes} selected={picked === a.id} onPick={onPick} />
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

const withUnknown = (label: string, unknown?: boolean) => (unknown ? `${label}. ${t.calendar.lengthUnknown}` : label);

/** Where a block sits across a day column: in its lane, beside the rail of unavailable hours. */
function laneStyle(b: { lane: number; lanes: number }, top: number, height: number, rail: number): CSSProperties {
  return {
    top: `${top}%`,
    height: `calc(${height}% - 2px)`,
    left: `calc(${rail}rem + (100% - ${rail}rem) * ${b.lane / b.lanes} + 2px)`,
    width: `calc((100% - ${rail}rem) / ${b.lanes} - 4px)`,
  };
}

/** A flight, from its moments, on the chosen zone's clock. Told from a plan box by the plane, a solid dark edge and the zone's name. */
function FlightBox({ f, date, href, range: r, rail }: { f: PlacedFlight; date: string; href: string; range: CalRange; rail: number }) {
  const { top, height } = place(f, r);
  const at = (time: string, on: string) => (on === date ? time : `${time} ${fmtDate(on)}`);
  const from = at(f.startTime, f.startDate);
  const to = at(f.endTime, f.endDate);
  const length = durationText(f.minutes);
  const zone = t.calendar.zoneName(zonePlace(f.zone));
  const route = t.calendar.flightRoute(f.number ?? "", f.fromCode ?? "", f.toCode ?? "");
  const short = f.to - f.from < 50;
  const label = t.calendar.flightLabel(fmtDay(date), from, to, zone, length, route);
  return (
    <Link
      to={href}
      style={laneStyle(f, top, height, rail)}
      data-cal-flight={f.id}
      data-cal-leg={f.legId}
      data-continues={f.continuesFromBefore || f.continuesAfter || undefined}
      aria-label={label}
      className={clsx(
        "pointer-events-auto absolute z-10 block min-w-0 overflow-hidden rounded-md border border-l-4 border-line-strong border-l-ink bg-card px-1.5 text-xs text-ink transition-colors duration-(--motion-fast) hover:border-accent focus-visible:z-20",
        f.continuesFromBefore && "rounded-t-none border-t-0",
        f.continuesAfter && "rounded-b-none border-b-0",
        short ? "py-px" : "py-1",
      )}
    >
      <span className="flex min-w-0 items-start gap-1 tabular-nums text-ink-2">
        <Plane size={12} aria-hidden className="mt-0.5 shrink-0 text-ink" />
        <span className={clsx("min-w-0 break-words", short && "truncate")}>{t.calendar.flightTimes(from, to, length)}</span>
      </span>
      {!short && route && <span className="block truncate font-medium">{route}</span>}
      {!short && <span className="block truncate text-ink-2">{zone}</span>}
    </Link>
  );
}

/** The wait between two flights of a connection: a dashed band behind the plan's boxes, labelled with its length. */
function WaitBand({ w, range: r, rail }: { w: PlacedWait; range: CalRange; rail: number }) {
  const { top, height } = place(w, r);
  return (
    <div
      data-cal-wait={w.id}
      style={{ top: `${top}%`, height: `calc(${height}% - 2px)`, left: `calc(${rail}rem + 2px)`, width: `calc(100% - ${rail}rem - 4px)` }}
      className="absolute z-0 overflow-hidden border-x-2 border-dashed border-line-strong px-1.5 pt-0.5 text-xs text-ink-2"
    >
      {w.first && (
        <span className="tabular-nums">
          {t.calendar.wait(durationText(w.minutes))}
        </span>
      )}
    </div>
  );
}

function PlanBox({ s, date, href, range: r, rail }: { s: PlacedStop; date: string; href: string; range: CalRange; rail: number }) {
  const { top, height } = place(s, r);
  const names = s.away.map((a) => nameOfId(a.user_id) ?? a.user).join(", ");
  const short = s.to - s.from < 50;
  const hours = stopRange(s);
  const clash = s.away.length > 0;
  const style: CSSProperties = {
    top: `${top}%`,
    height: `calc(${height}% - 2px)`,
    left: `calc(${rail}rem + (100% - ${rail}rem) * ${s.lane / s.lanes} + 2px)`,
    width: `calc((100% - ${rail}rem) / ${s.lanes} - 4px)`,
  };
  const name = splitStopTitle(s.title).name;
  return (
    <Link
      to={href}
      style={style}
      data-cal-stop={s.id}
      data-clash={clash || undefined}
      aria-label={withUnknown(clash ? t.calendar.stopLabelClash(fmtDay(date), hours, name, names) : t.calendar.stopLabel(fmtDay(date), hours, name), s.lengthUnknown)}
      className={clsx(
        "pointer-events-auto absolute z-10 block min-w-0 overflow-hidden rounded-md border px-1.5 text-xs text-ink transition-colors duration-(--motion-fast) hover:border-accent focus-visible:z-20",
        clash ? "border-highlight bg-highlight-soft" : "border-line-strong bg-card",
        short ? "py-px" : "py-1",
      )}
    >
      {clash && !short && <CalendarOff size={12} aria-hidden className="absolute right-1 top-1 text-ink" />}
      {short ? (
        <span className="flex min-w-0 items-center gap-1">
          {clash && <CalendarOff size={12} aria-hidden className="shrink-0" />}
          <span className="shrink-0 tabular-nums text-ink-2">{s.time}</span>
          <span className="truncate font-medium">{name}</span>
        </span>
      ) : (
        <>
          <span className="block truncate tabular-nums text-ink-2">{s.end ? `${s.time}–${s.end}` : s.time}</span>
          {/* Room on the right only for the clash mark; a narrow box (stops side by side) needs every pixel for the name. */}
          <span className={clsx("line-clamp-3 font-medium [overflow-wrap:anywhere]", clash && "pr-3")}>{name}</span>
          {clash && (
            <span className="mt-0.5 block break-words text-ink-2">{t.calendar.clash(names)}</span>
          )}
          {s.lengthUnknown && <span className="mt-0.5 block break-words text-ink-2">{t.calendar.lengthUnknown}</span>}
        </>
      )}
    </Link>
  );
}

function AwayStrip({ a, date, range: r, laneRem, lanes, selected, onPick }: { a: PlacedAway; date: string; range: CalRange; laneRem: number; lanes: number; selected: boolean; onPick: (id: string) => void }) {
  const { top, height } = place(a, r);
  const name = nameOfId(a.user_id) ?? a.user;
  const tall = (a.to - a.from) / 60 >= 1.75;
  const style: CSSProperties = {
    top: `${top}%`,
    height: `calc(${height}% - 2px)`,
    left: `calc(${a.lane * laneRem}rem + 1px)`,
    width: `calc(${laneRem}rem - 2px)`,
    backgroundImage: "repeating-linear-gradient(135deg, var(--line-strong) 0 1px, transparent 1px 6px)",
  };
  return (
    <button
      type="button"
      style={style}
      data-away={a.id}
      aria-pressed={selected}
      aria-label={t.calendar.awayLabel(name, fmtDay(date), range(a.start, a.end), a.reason)}
      title={t.calendar.awayLabel(name, fmtDay(date), range(a.start, a.end), a.reason)}
      onClick={() => onPick(a.id)}
      className={clsx(
        "pointer-events-auto absolute z-0 flex min-w-0 flex-col items-center gap-1 overflow-hidden rounded-md border border-dashed bg-sunken pt-0.5 text-xs text-ink hover:border-accent focus-visible:z-20",
        selected ? "border-accent" : "border-line-strong",
        lanes === 0 && "hidden",
      )}
    >
      <Avatar name={name} id={a.user_id} size={Math.min(20, Math.round(laneRem * 16) - 4)} decorative />
      {tall && (
        <span className="min-h-0 flex-1 overflow-hidden whitespace-nowrap bg-sunken px-px font-medium [writing-mode:vertical-rl]" style={{ rotate: "180deg" }}>
          {t.availability.unavailable}
          {a.reason ? ` · ${a.reason}` : ""}
        </span>
      )}
    </button>
  );
}

function AwayDetail({ day, a, onClose }: { day: string; a: PlacedAway; onClose: () => void }) {
  const name = nameOfId(a.user_id) ?? a.user;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div role="status" data-away-detail className="absolute inset-x-2 bottom-2 flex items-start gap-2 rounded-lg border border-dashed border-line-strong bg-card p-2.5 text-sm shadow-float">
      <Avatar name={name} id={a.user_id} size={24} decorative />
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-ink">
          {name} <span className="font-normal text-ink-2">{t.availability.unavailable}</span>
        </p>
        <p className="tabular-nums text-ink-2">
          {fmtDay(day)}, {range(a.start, a.end)}
        </p>
        {a.reason && <p className="text-ink [overflow-wrap:anywhere]">{a.reason}</p>}
      </div>
      <button type="button" className="btn btn-secondary btn-sm shrink-0" onClick={onClose} aria-label={t.calendar.closeDetail} title={t.calendar.closeDetail} {...iconOnly("close")}>
        <X size={16} aria-hidden />
      </button>
    </div>
  );
}
