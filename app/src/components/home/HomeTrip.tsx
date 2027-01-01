/**
 * Home on the trip (post-trip review A2): the first screen on a phone is now and next, with no scrolling for the
 * essentials. The stop's name, its Chinese name and address (large, tap to copy), the planned time, and four big
 * actions: Directions, Went, Paid, Photo. Then the rest of today and tomorrow's first stop. Below the fold: what
 * I paid for today, the weather, my ideas, the journal, what's due, and a slim route strip.
 *
 * Now and next come from lib/now-next.ts over useDayPlan(today), so the group's order, edits and Went / Skip count.
 */
import { useOnTheRoad } from "@/lib/on-the-road";
import { useSwitch } from "@/lib/switches";
import clsx from "clsx";
import { BedDouble, BookOpen, Check, ChevronRight, Navigation, Plane, Ticket } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { Link } from "react-router";
import { CheckInButton } from "@/components/family/CheckInButton";
import { NewInExplore } from "@/components/home/NewInExplore";
import { nightOf } from "@/lib/nights";
import { TripRibbon } from "@/components/family/TripRibbon";
import { forYou, usePlaceName } from "@/components/family/When";
import { JourneyMap } from "@/components/family/JourneyMap";
import { useFamilyAirports } from "@/lib/family-airports";
import { whereNow } from "@/lib/family-time";
import { isPublicLeg } from "@/shared/family-plan";
import { DirectionsSheet, hasDirections, type DirectionsTarget } from "@/components/DirectionsSheet";
import { YourIdeas } from "@/components/collab/YourIdeas";
import { FamilyRequests } from "@/components/home/Family";
import { GroupQuestions } from "@/components/home/HomePlanning";
import { WrapUpCard } from "@/components/home/WrapUpCard";
import { splitStopTitle, type StopView } from "@/components/itinerary/Timeline";
import { StopChangeMenu } from "@/components/itinerary/StopEdits";
import { useMarkStop } from "@/components/itinerary/went";
import { BookingRefs, ChineseCard, directionsFor, splitPlace } from "@/components/itinerary/StopEssentials";
import { DayWeather, WeatherChip } from "@/components/itinerary/Weather";
import { HeroArt } from "@/components/Motif";
import { Masthead } from "@/components/home/Masthead";
import { SectionTitle } from "@/components/PageHeader";
import { Photo } from "@/components/Photo";
import { PhotoButton } from "@/components/journal/PhotoButton";
import { Skeleton } from "@/components/Skeleton";
import { PaidButton } from "@/components/spend/PaidButton";
import { TodayPaidPrompts } from "@/components/spend/TodayPaidPrompts";
import { ToPayCard } from "@/components/bookings/ToPay";
import { ACTION_TILE, TILE_ICON } from "@/components/ui/tile";
import { locale, t } from "@/i18n";
import { useNow, useToday } from "@/lib/clock";
import { useContent } from "@/lib/content";
import { fmtDay } from "@/lib/dates";
import { useCanEditDay, useDayPlan } from "@/lib/day-plan";
import { stopImage } from "@/lib/images";
import { cityName, itemHref, useCities, useItemIndex } from "@/lib/items";
import { useJournalActivity } from "@/lib/journal-social";
import { othersToday, tripMinutes, nowNext, stopsForMe, type NowNext, type StopParty, type StopState } from "@/lib/now-next";
import { useJourneyParty } from "@/lib/stop-party";
import { myName, useMyNight, useNightSplit } from "@/lib/night-split";
import { usePeople } from "@/lib/people";
import { carriedStops, useStopElsewhere, useStopMinutes, withCarried } from "@/lib/stop-clock";
import { usePhase } from "@/lib/phase";
import { track } from "@/lib/track";
import { bookingAct, useBeforeTrip } from "@/lib/before-trip";
import { actWords, roadDate } from "@/lib/left-words";
import type { Day, TransportLeg } from "@/shared/schema";
import { addDays, type PlannedStop } from "@/shared/stop-edits";
import { withoutOptionalMark } from "@/shared/stops";

type Stop = Day["stops"][number];
/** `from`: a stop of yesterday's plan whose moment is today (a journey stop written in a far place's clock), with its own day and place in it. */
type Planned = PlannedStop<Stop> & { from?: { date: string; index: number } };

/** The stop's name as the timeline shows it: no optional mark, no bracketed note, no Chinese (shown big below). */
export const stopName = (s: Stop) => splitStopTitle(withoutOptionalMark(s.title)).name;

/** The day's plan (with ghosts, so indexes match the Day page's #stop-N) and now / next for me. */
function useTodayPlan() {
  const today = useToday();
  const now = useNow();
  const people = usePeople();
  const plan = useDayPlan(today, { ghosts: true });
  const yesterday = addDays(today, -1);
  const before = useDayPlan(yesterday, { ghosts: true });
  // A flight stop is written in its own city's clock: placed by its moment, not by the number (lib/stop-clock.ts).
  const minutesToday = useStopMinutes(today);
  const minutesBefore = useStopMinutes(yesterday);
  // Yesterday's journey stops whose moment is today (a take-off far to the west, after the trip's midnight) lead today's list.
  const { stops, minutesOf } = useMemo(() => {
    const carried = carriedStops(yesterday, before.stops, minutesBefore);
    const minutesOf = (s: Stop) => (carried.minutes.has(s) ? carried.minutes.get(s) : minutesToday(s));
    const stops: Planned[] = withCarried<Planned>(plan.stops, carried.stops, (p) => minutesOf(p.stop));
    return { stops, minutesOf };
  }, [before.stops, plan.stops, minutesBefore, minutesToday, yesterday]);
  // Another traveler's journey (a flight booked only for them) is not my now and next: it is shown apart, under their names.
  const partyOf = useJourneyParty();
  const nn = useMemo(() => nowNext(stops, { minutes: tripMinutes(now), me: people.me, minutesOf, partyOf }), [stops, now, people.me, minutesOf, partyOf]);
  // And anyone else flying through the night, on a day their journey has no stop (the middle of a long one): their card says so.
  const { data } = useContent();
  const split = useNightSplit(data, today);
  const others = useMemo(() => {
    const groups = othersToday(stops, people.me, partyOf).map((g) => ({ ...g, nn: nowNext(g.stops, { minutes: tripMinutes(now), minutesOf }) }));
    const me = myName(people.me);
    const shown = new Set(groups.flatMap((g) => g.party.names));
    const flying = me ? (split?.flying ?? []).filter((n) => n !== me && !shown.has(n)) : [];
    if (flying.length) groups.push({ party: { names: flying }, stops: [], nn: nowNext<Planned>([], { minutes: 0 }) });
    return groups;
  }, [stops, now, people.me, minutesOf, partyOf, split]);
  return { today, plan, nn, minutesOf, others };
}

export function HomeTrip({ top }: { top?: ReactNode }) {
  const { data } = useContent();
  const { today, plan, nn, minutesOf, others } = useTodayPlan();
  const clear = useSwitch("clear-pages");
  if (!data) return <Skeleton className="h-96" />;
  const day = data.days.find((d) => d.date === today);
  // The card's stop is not listed again under it (roadmap D.10, S-F23): the rest of today starts after it.
  const lead = nn.now ?? nn.next;
  const rest = lead ? nn.rows.slice(nn.rows.findIndex((r) => r.p.key === lead.key) + 1) : nn.rows;
  return (
    <div className="space-y-8 sm:space-y-10">
      <div className="space-y-4">
        {/* The whole trip first: where each of us is on the route now (the family view's map, decided 2026-12-14), in the
            trip's look down to the day's title. */}
        <Masthead top={top} lead={<TripMap />}>
          <DayHeading today={today} />
        </Masthead>
        <NowNextCard today={today} nn={nn} minutesOf={minutesOf} />
        {/* Tonight's bed sits in the card when nothing is left today; otherwise it closes the rest of today. */}
        <RestOfToday today={today} rows={rest} all={plan.stops} tonight={!!lead} />
        {/* The others' own journeys today, apart from mine (decided 2026-12-14). */}
        {others.map((g) => (
          <OthersDay key={(g.party.ids ?? g.party.names).join("+")} today={today} party={g.party} nn={g.nn} />
        ))}
        <WrapUpCard date={today} />
      </div>
      <TodayPaidPrompts date={today} />
      {/* In the day's heading instead, with the date (DayHeading). */}
      {!clear && (
        <div className="text-sm text-ink-2">
          <DayWeather date={today} fallback={day?.weather} />
        </div>
      )}
      <NewInExplore compact />
      {/* On the road the page is today. Ideas are on their own page, and the map at the top already shows the route. */}
      {!clear && <YourIdeas hideWhenEmpty />}
      <JournalCue />
      <ToPayCard />
      <StillToBook />
      <FamilyRequests />
      <GroupQuestions />
      {!clear && <RouteStrip today={today} />}
    </div>
  );
}

// ------------------------------------------------------------------ the whole trip's map
/** Everyone's place on the route now, as family see it (lib/family-time.ts whereNow), kept short so the day's card stays on a phone's first screen. */
function TripMap() {
  const { data } = useContent();
  const now = useNow();
  const airports = useFamilyAirports(data);
  // The journeys family follow, as their own file has them: a shortlisted or rejected flight never moves anyone on the map.
  const followed = useMemo(() => data && { ...data, transport: data.transport.filter(isPublicLeg) }, [data]);
  const parties = useMemo(() => (followed ? whereNow(followed, now, airports) : []), [followed, now, airports]);
  if (!followed?.days.length) return null;
  return (
    <div className="mb-4">
      <JourneyMap data={followed} parties={parties} now={now} compact />
    </div>
  );
}

/** The day's title and its number, under the map in the trip's look. */
function DayHeading({ today }: { today: string }) {
  const { data } = useContent();
  const phase = usePhase();
  const cities = useCities();
  const h = t.home.trip;
  const day = data?.days.find((d) => d.date === today);
  const city = day ? cityName(cities, day.city).en : "";
  const clear = useSwitch("clear-pages");
  const dayLine = [phase.day && phase.of ? h.dayOf(phase.day, phase.of) : undefined, fmtDay(today)].filter(Boolean).join(" · ");
  return (
    <div className="flex flex-col gap-0.5 pt-1 pb-1 sm:flex-row sm:items-baseline sm:justify-between sm:gap-3">
      <h1 className="min-w-0 font-display text-xl font-medium text-balance text-ink sm:truncate">
        <Link to={`/itinerary/${today}`} className="hover:text-accent">
          {day?.title ?? (city || t.home.hero.dayPlan)}
        </Link>
      </h1>
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-ink-3 tabular-nums sm:shrink-0">
        {dayLine}
        {clear && <WeatherChip date={today} city={day?.city} />}
      </span>
    </div>
  );
}

// ------------------------------------------------------------------ now / next
function NowNextCard({ today, nn, minutesOf }: { today: string; nn: ReturnType<typeof nowNext<Planned>>; minutesOf: (s: Stop) => number | undefined }) {
  const people = usePeople();
  const clear = useSwitch("clear-pages");
  const { data: content } = useContent();
  const index = useItemIndex();
  const [directions, setDirections] = useState(false);
  const mark = useMarkStop();
  const placeName = usePlaceName();
  const h = t.home.trip;
  const p = nn.now ?? nn.next;
  const night = useMyNight(today);

  // Nothing left today: where we sleep.
  if (!p) {
    const { hotel, inFlight } = night;
    const target: DirectionsTarget | undefined = hotel && { name_en: hotel.name_en, name_local: hotel.name_local, address_local: hotel.address_local, lat: hotel.lat, lng: hotel.lng };
    return (
      <div>
        <section aria-labelledby="home-now-label" className="card p-4 sm:p-5">
          <p id="home-now-label" className="flex items-center gap-1.5 text-meta font-semibold text-accent">
            {inFlight ? <Plane size={15} aria-hidden /> : <BedDouble size={15} aria-hidden />} {h.tonight}
          </p>
          <p className="mt-1 font-display text-2xl leading-snug font-medium text-ink text-balance">{inFlight ? h.onThePlane : (hotel?.name_en ?? (night.staying && night.place ? h.tonightIn(placeName(night.place)) : h.nothingPlanned))}</p>
          {hotel && <ChineseCard name={hotel.name_local} address={hotel.address_local} />}
          <div className="mt-4 grid grid-cols-4 gap-2">
            <DirectionsTile target={target} onOpen={() => setDirections(true)} />
            <PaidButton date={today} variant="tile" />
            <PhotoButton date={today} variant="tile" />
          </div>
          <CheckInButton date={today} className="mt-2 border-t border-line pt-1" />
        </section>
        {target && directions && <DirectionsSheet open={directions} onClose={() => setDirections(false)} place={target} />}
      </div>
    );
  }

  const ref = p.stop.ref ? index.get(p.stop.ref) : undefined;
  const name = stopName(p.stop);
  const target = directionsFor(name, ref);
  const leg = ref?.kind === "transport" ? (ref.item as TransportLeg) : undefined;
  const canMark = people.isTraveler && !people.readOnly;
  // A stop carried from yesterday is yesterday's: its marks, its sheet and its link are that day's.
  const date = p.from?.date ?? today;
  const image = clear && ref ? stopImage(content, p.stop, ref) : undefined;
  const photo = image?.kind === "logo" ? undefined : image;
  // The stop as the Day page's sheet sees it, for its "Change…" menu.
  const view: StopView = { key: p.key, plan: p, stop: p.stop, name, ref, outcome: p.outcome };

  return (
    <div>
      <section aria-labelledby="home-now-label" className="card p-4 sm:p-5">
        {/* The place itself beside its name, so the actions under it stay on a phone's first screen (issue 43). Its credit is on its sheet. */}
        <div className="flex items-start gap-3 sm:gap-4">
          <div className="min-w-0 flex-1">
            <p id="home-now-label" className="flex flex-wrap items-baseline gap-x-2 text-meta">
              <span className="inline-flex items-center gap-1.5 font-semibold text-accent">
                <span className="size-1.5 rounded-full bg-accent" aria-hidden />
                {nn.now ? h.now : h.next}
              </span>{" "}
              <StopWhen p={p} today={today} leg={leg} />
            </p>
            <h2 className="mt-1 font-display text-2xl leading-snug font-medium text-ink text-balance">
              <Link to={`/itinerary/${date}`} className="hover:text-accent">
                {name}
              </Link>
            </h2>
            {leg && <p className="mt-0.5 text-sm text-ink-2">{legLine(leg)}</p>}
          </div>
          {photo && <Photo photo={photo} fallback={null} className="size-20 rounded-xl sm:size-24" />}
        </div>
        <ChineseCard name={target.name_local} address={target.address_local} />
        {ref && <BookingRefs targetId={ref.id} />}

        <div className="mt-4 grid grid-cols-4 gap-2">
          <DirectionsTile target={target} onOpen={() => setDirections(true)} />
          <button type="button" disabled={!canMark} onClick={() => mark({ key: p.key, date, on: today, time: p.stop.time, minutes: minutesOf(p.stop) }, "done")} className={ACTION_TILE} aria-label={t.itinerary.day.detour.wentTo(name)}>
            <Check size={TILE_ICON} strokeWidth={2.5} className="text-positive" aria-hidden />
            {h.went}
          </button>
          <PaidButton itemId={ref?.id} date={date} variant="tile" />
          <PhotoButton itemId={ref?.id} date={date} variant="tile" />
        </div>
        {/* Skip, Change time, Move, Note for us, Drop: one "Change…" (post-trip UX U3). */}
        {clear ? (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <StopChangeMenu view={view} date={date} className="gap-2" />
            <CheckInButton date={date} stop={{ key: p.key, name, time: p.stop.time, minutes: minutesOf(p.stop), now: !!nn.now }} className="has-[input]:basis-full" />
          </div>
        ) : (
          <>
            <StopChangeMenu view={view} date={date} className="mt-2 -ml-2" />
            <CheckInButton date={date} stop={{ key: p.key, name, time: p.stop.time, minutes: minutesOf(p.stop), now: !!nn.now }} className="mt-1 border-t border-line pt-1" />
          </>
        )}
        {/* What comes after is the first row of the rest of today, right under this card: not said twice (S-F23). */}
      </section>
      {directions && <DirectionsSheet open={directions} onClose={() => setDirections(false)} place={target} />}
    </div>
  );
}

/** A journey's number and its two ends: "TT101 · Faraway Airport (FAR) → Test Airport (TST)". */
const legLine = (leg: TransportLeg) => [leg.number, [splitPlace(leg.from_place).en ?? leg.from_city, splitPlace(leg.to_place).en ?? leg.to_city].join(" → ")].filter(Boolean).join(" · ");

/**
 * When a stop is: its own clock ("Leaves 07:15" for a take-off, else its time), and, when that clock is another place's, the
 * place and the viewer's own time beside it (nothing when it is the same).
 */
function StopWhen({ p, today, leg }: { p: Planned; today: string; leg?: TransportLeg }) {
  const elsewhereToday = useStopElsewhere(today);
  const elsewhereBefore = useStopElsewhere(addDays(today, -1));
  const placeName = usePlaceName();
  const h = t.home.trip;
  // The stop's own clock: a connection's landing is not the journey's first take-off.
  const time = p.stop.time ?? (p.stop.ref && leg ? leg.depart_time : undefined);
  const leaves = !!leg && !!time && time === leg.depart_time;
  const away = (p.from ? elsewhereBefore : elsewhereToday)(p.stop);
  const mine = away && forYou(away.at, away.zone);
  return (
    <>
      <span className="font-semibold text-ink tabular-nums">
        {leaves ? h.departs(time!) : (time ?? h.noTime)}
        {away && ` ${t.family.inPlace(placeName(away.place))}`}
      </span>
      {mine && <span className="text-ink-3 tabular-nums">{mine}</span>}
    </>
  );
}

function DirectionsTile({ target, onOpen }: { target?: DirectionsTarget; onOpen: () => void }) {
  return (
    <button
      type="button"
      disabled={!target || !hasDirections(target)}
      onClick={() => {
        track("home.next_directions");
        onOpen();
      }}
      className={ACTION_TILE}
    >
      <Navigation size={TILE_ICON} className="text-accent" aria-hidden />
      {t.home.today.directions}
    </button>
  );
}

// ------------------------------------------------------------------ rest of today, tomorrow
const STATE_CLASS: Record<StopState, string> = {
  done: "text-positive",
  skipped: "text-ink-3",
  now: "text-accent",
  next: "text-accent",
  later: "",
  passed: "",
};

function RestOfToday({ today, rows, all, tonight }: { today: string; rows: { p: Planned; state: StopState }[]; all: Planned[]; tonight: boolean }) {
  const { data } = useContent();
  const people = usePeople();
  const canEdit = useCanEditDay(today);
  const tomorrow = addDays(today, 1);
  const next = useDayPlan(tomorrow);
  // Tomorrow's first and last stop are mine too: another traveler's journey isn't (lib/stop-party.ts).
  const partyOf = useJourneyParty();
  const mine = stopsForMe(next.stops, people.me, partyOf);
  const first = mine[0];
  const last = mine.length > 1 ? mine.at(-1) : undefined;
  const tomorrowDay = data?.days.find((d) => d.date === tomorrow);
  // Where we sleep (src/shared/nights.ts): tonight, and tomorrow when the bed changes.
  const night = useMyNight(today);
  const nextNight = nightOf(data, tomorrow);
  const moving = !!nextNight.hotel && nextNight.hotel.id !== night.hotel?.id;
  // On a night only some fly, someone staying behind with no bed in the plan is "in" their place, not on the plane.
  const showTonight = tonight && (!!night.hotel || night.inFlight || (!!night.staying && !!night.place));
  const h = t.home.trip;
  const at = (p: Planned) => [p.stop.time, stopName(p.stop)].filter(Boolean).join(" · ");
  if (rows.length === 0 && !showTonight && !first && !tomorrowDay?.title && !moving) return null;
  return (
    <section aria-labelledby="home-rest">
      <SectionTitle
        id="home-rest"
        aside={
          canEdit && (
            <Link to={`/itinerary/${today}?edit=1`} className="btn btn-ghost btn-sm min-h-11">
              {t.itinerary.edits.start}
            </Link>
          )
        }
      >
        {h.restOfToday}
      </SectionTitle>
      <div className="card overflow-hidden">
        {rows.length > 0 && (
          <ol className="divide-y divide-line">
            {rows.map(({ p, state }) => {
              const dim = state === "done" || state === "skipped" || state === "passed";
              return (
                <li key={p.key}>
                  <Link to={p.from ? `/itinerary/${p.from.date}#stop-${p.from.index + 1}` : `/itinerary/${today}#stop-${all.indexOf(p) + 1}`} className="flex min-h-11 items-center gap-3 px-4 py-2 text-sm hover:bg-sunken">
                    <span className={clsx("w-12 shrink-0 tabular-nums", dim ? "text-ink-3" : "text-ink-2")}>{p.stop.time ?? "·"}</span>
                    <span className={clsx("min-w-0 flex-1 truncate", state === "now" || state === "next" ? "font-semibold text-ink" : dim ? "text-ink-2" : "text-ink", state === "skipped" && "line-through decoration-ink-3/60")}>
                      {stopName(p.stop)}
                    </span>
                    {h.states[state] && <span className={clsx("shrink-0 text-xs font-semibold", STATE_CLASS[state])}>{h.states[state]}</span>}
                  </Link>
                </li>
              );
            })}
          </ol>
        )}
        {showTonight && <TonightRow today={today} border={rows.length > 0} />}
        {(first || tomorrowDay?.title || moving) && (
          <Link to={`/itinerary/${tomorrow}`} className={clsx("group flex min-h-11 items-start gap-2 px-4 py-2.5 text-sm text-ink-2 hover:bg-sunken", (rows.length > 0 || showTonight) && "border-t border-line")}>
            <span className="w-20 shrink-0 font-semibold text-ink-3">{h.tomorrow}</span>
            <span className="min-w-0 flex-1 space-y-0.5">
              {tomorrowDay?.title && <span className="block font-semibold text-ink [overflow-wrap:anywhere]">{tomorrowDay.title}</span>}
              {first && <span className="block [overflow-wrap:anywhere] tabular-nums">{h.firstStop(at(first))}</span>}
              {last && <span className="block [overflow-wrap:anywhere] tabular-nums">{h.lastStop(at(last))}</span>}
              {moving && (
                <span className="flex items-baseline gap-1.5">
                  <BedDouble size={14} className="shrink-0 translate-y-0.5 text-ink-3" aria-hidden />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{h.sleepAt(nextNight.hotel!.name_en)}</span>
                </span>
              )}
            </span>
            <ChevronRight size={16} className="mt-0.5 shrink-0 text-ink-3" aria-hidden />
          </Link>
        )}
      </div>
    </section>
  );
}

/** Tonight's bed at the end of the day's list: its name opens the hotel, Directions opens the maps sheet. */
function TonightRow({ today, border }: { today: string; border: boolean }) {
  const [open, setOpen] = useState(false);
  const { hotel, inFlight, staying, place } = useMyNight(today);
  const placeName = usePlaceName();
  const h = t.home.trip;
  const target: DirectionsTarget | undefined = hotel && { name_en: hotel.name_en, name_local: hotel.name_local, address_local: hotel.address_local, lat: hotel.lat, lng: hotel.lng };
  return (
    <div className={clsx("flex min-h-11 items-center gap-2 px-4 py-1.5 text-sm text-ink-2", border && "border-t border-line")}>
      <span className="w-20 shrink-0 font-semibold text-ink-3">{h.tonight}</span>
      <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
        {inFlight ? <Plane size={14} className="shrink-0 translate-y-0.5 text-ink-3" aria-hidden /> : <BedDouble size={14} className="shrink-0 translate-y-0.5 text-ink-3" aria-hidden />}
        {inFlight ? (
          <span className="text-ink">{t.itinerary.sleep.onPlane}</span>
        ) : !hotel ? (
          <span className="text-ink">{staying && place ? h.tonightIn(placeName(place)) : t.itinerary.sleep.onPlane}</span>
        ) : (
          <Link to={itemHref("hotel", hotel.id)} className="hit min-w-0 font-semibold text-ink [overflow-wrap:anywhere] hover:text-accent">
            {hotel.name_en}
          </Link>
        )}
      </span>
      {target && hasDirections(target) && (
        <button type="button" onClick={() => setOpen(true)} className="btn btn-ghost btn-sm min-h-11 shrink-0" aria-label={t.itinerary.day.directionsTo(hotel!.name_en)}>
          <Navigation size={14} aria-hidden /> {t.home.today.directions}
        </button>
      )}
      {target && open && <DirectionsSheet open={open} onClose={() => setOpen(false)} place={target} />}
    </div>
  );
}

// ------------------------------------------------------------------ the others' day
/**
 * Another traveler's own journey today (a flight booked only for them), or another group's stops on a split day: apart from
 * mine, under their names, so everyone sees where the others are without it standing in for their own now and next
 * (decided 2026-12-14). Their next stop with both clocks, what follows it, and their night when it is on a plane.
 */
function OthersDay({ today, party, nn }: { today: string; party: StopParty; nn: NowNext<Planned> }) {
  const { data } = useContent();
  const index = useItemIndex();
  const split = useNightSplit(data, today);
  const h = t.home.trip;
  const lead = nn.now ?? nn.next;
  const flying = !!split && party.names.length > 0 && party.names.every((n) => split.flying.includes(n));
  if (!lead && !flying) return null;
  const who = new Intl.ListFormat(locale(), { style: "long", type: "conjunction" }).format(party.names);
  const id = `home-others-${party.names.join("-").replace(/[^a-zA-Z0-9-]/g, "")}`;
  const after = lead ? nn.rows.slice(nn.rows.findIndex((r) => r.p.key === lead.key) + 1).filter((r) => r.state !== "done" && r.state !== "skipped") : [];
  const hrefOf = (p: Planned) => (p.from ? `/itinerary/${p.from.date}#stop-${p.from.index + 1}` : `/itinerary/${today}`);
  const ref = lead?.stop.ref ? index.get(lead.stop.ref) : undefined;
  const leg = ref?.kind === "transport" ? (ref.item as TransportLeg) : undefined;
  return (
    <section aria-labelledby={id}>
      <SectionTitle id={id}>{h.othersToday(who)}</SectionTitle>
      <div className="card divide-y divide-line overflow-hidden">
        {lead && (
          <Link to={hrefOf(lead)} className="block px-4 py-3 hover:bg-sunken">
            <span className="flex flex-wrap items-baseline gap-x-2 text-meta">
              <span className="font-semibold text-accent">{nn.now ? h.now : h.next}</span>
              <StopWhen p={lead} today={today} leg={leg} />
            </span>
            <span className="mt-0.5 block font-semibold text-ink [overflow-wrap:anywhere]">{stopName(lead.stop)}</span>
            {leg && <span className="block text-sm text-ink-2">{legLine(leg)}</span>}
          </Link>
        )}
        {after.map(({ p }) => (
          <Link key={p.key} to={hrefOf(p)} className="flex min-h-11 flex-wrap items-baseline gap-x-2 px-4 py-2 text-sm hover:bg-sunken">
            <StopWhen p={p} today={today} />
            <span className="min-w-0 basis-full text-ink-2 [overflow-wrap:anywhere] sm:basis-auto">{stopName(p.stop)}</span>
          </Link>
        ))}
        {flying && (
          <div className="flex min-h-11 items-center gap-2 px-4 py-1.5 text-sm text-ink-2">
            <span className="w-20 shrink-0 font-semibold text-ink-3">{h.tonight}</span>
            <Plane size={14} className="shrink-0 text-ink-3" aria-hidden />
            <span className="text-ink">{t.itinerary.sleep.onPlane}</span>
          </div>
        )}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ below the fold
/**
 * On the road, one row says how much is still to book and what comes first, in the same words as every other list:
 * "Next: Sintra coast tour · Book by Fri 12 Feb", never a bare "Book by" (roadmap D.8, S-F5). Things whose own day has
 * passed are left out: there is nothing left to book for them.
 */
function StillToBook() {
  const today = useToday();
  const { toBook } = useBeforeTrip();
  const road = useOnTheRoad();
  const open = toBook.filter((x) => {
    const it = x.entry.item as { date?: string; check_in?: string };
    const own = it.check_in ?? it.date;
    return !x.maybe && (!own || own >= today);
  });
  const n = open.length;
  if (!n) return null;
  const next = open[0];
  const act = bookingAct(next, today);
  const when = road ? roadDate(act) : actWords(act.act, act.date);
  const first = when ? { title: next.entry.name_en, detail: when } : undefined;
  return (
    <Link to="/bookings" className="card press flex min-h-14 items-center gap-3 px-4 py-3 hover:border-line-strong">
      <Ticket size={18} className="shrink-0 text-ink-2" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block text-copy font-medium text-ink">{t.home.trip.stillToBook(n)}</span>
        {first && <span className="block truncate text-meta text-ink-3">{t.home.trip.nextToBook(first.title, first.detail)}</span>}
      </span>
      <ChevronRight size={16} className="shrink-0 text-ink-3" aria-hidden />
    </Link>
  );
}

function JournalCue() {
  const a = useJournalActivity();
  if (!a.total) return null;
  return (
    <Link to="/journal" className="card press flex min-h-14 items-center gap-3 px-4 py-3 hover:border-line-strong">
      <BookOpen size={18} className="shrink-0 text-accent" aria-hidden />
      <span className="min-w-0 flex-1 text-copy font-medium text-ink">{t.home.trip.journalNew(a.total)}</span>
      <ChevronRight size={16} className="shrink-0 text-ink-3" aria-hidden />
    </Link>
  );
}

/**
 * The route, slim: the trip's days grouped by where we sleep, today marked. The drawing stays a quiet brand mark on the
 * heading's line, clear of the strip and its names.
 */
function RouteStrip({ today }: { today: string }) {
  const { data } = useContent();
  if (!data?.days.length) return null;
  return (
    <section aria-label={t.home.trip.route}>
      <div className="mb-1 flex items-end justify-between gap-3">
        <h2 className="subhead">{t.home.trip.route}</h2>
        <div className="pointer-events-none h-8 w-20 shrink-0 overflow-hidden opacity-40" aria-hidden>
          <HeroArt className="w-full text-accent" />
        </div>
      </div>
      <TripRibbon data={data} today={today} />
    </section>
  );
}
