/**
 * A family member's Home. It answers the relative's one question first (O-F28): on the trip, the page's title is the place
 * they are in today and, under it, what the plan has them doing now, with both clocks on one line; before the trip, how
 * long until they set off and where to first (O-F38); after it, that they're home (O-F37). The welcome card (first visit
 * only), the map, the day strip and today's plan come after that.
 */
import { useMemo } from "react";
import { Link } from "react-router";
import { FamilyWelcome } from "@/components/home/Family";
import { DayThread } from "@/components/family/Thread";
import { Tonight } from "@/components/family/Tonight";
import { nightOf, nightsOf } from "@/lib/nights";
import { JourneyMap } from "@/components/family/JourneyMap";
import { Plate } from "@/components/family/Plate";
import { FamilyAfter } from "@/components/family/FamilyAfter";
import { JournalPostCard } from "@/components/family/JournalPostCard";
import { LastHeard } from "@/components/family/LastHeard";
import { TripRibbon } from "@/components/family/TripRibbon";
import { usePlaceName, When } from "@/components/family/When";
import { splitStopTitle } from "@/components/itinerary/Timeline";
import { LoadError } from "@/components/LoadError";
import { NotifyPrompt } from "@/components/NotifyPrompt";
import { SectionTitle } from "@/components/PageHeader";
import { RoleEmptyState } from "@/components/RoleEmptyState";
import { Skeleton } from "@/components/Skeleton";
import { StalePlanNotice } from "@/components/StalePlanNotice";
import { locale, t } from "@/i18n";
import { useContent } from "@/lib/content";
import { useFamilyAirports } from "@/lib/family-airports";
import { useNow } from "@/lib/clock";
import { fmtDay } from "@/lib/dates";
import { chapterRange, leadRef, tripChapters } from "@/lib/family-chapters";
import { clockTime, dayTravel, type Party, planEvents, stopsOn, viewerZone, whereNow, zonedDate, zoneOffset } from "@/lib/family-time";
import { usePresence } from "@/lib/family-presence";
import { usePhase } from "@/lib/phase";
import { imageFor } from "@/lib/images";
import { cityName, useCities } from "@/lib/items";
import { useJournal } from "@/lib/journal";
import { useCityLabel } from "@/lib/journal-labels";
import { usePeople } from "@/lib/people";
import { useToday } from "@/lib/trip";
import { tripSettings } from "@/shared/trip-settings";
import type { ContentBundle } from "@/shared/schema";
import { partySize } from "@/lib/roster";

/**
 * The trip's clock and the viewer's, a compact pair beside the page's title: the trip's time in ink with "Today in <country>",
 * the viewer's own time quieter with "Your time" (and their date, when it is another day for them). Only the trip's when the
 * viewer is on its time.
 */
function ClockPair({ now }: { now: number }) {
  const mine = viewerZone();
  const zone = tripSettings().timeZone;
  const gap = zoneOffset(now, zone) - zoneOffset(now, mine);
  const c = t.family.clock;
  const date = (z: string) => zonedDate(now, z, locale(), { weekday: "short", day: "numeric", month: "short" });
  const otherDay = date(mine) !== date(zone);
  return (
    <section aria-label={c.label} className="flex shrink-0 items-start gap-6 tabular-nums">
      <div>
        <p className="font-display text-display leading-none font-medium whitespace-nowrap text-ink">{clockTime(now, zone)}</p>
        <p className="mt-1.5 text-meta text-ink-2">{c.todayInCountry}</p>
          {otherDay && <p className="text-meta text-ink-3">{date(zone)}</p>}
      </div>
      {gap !== 0 && (
        <div>
          <p className="font-display text-display leading-none font-medium whitespace-nowrap text-ink-3">{clockTime(now, mine)}</p>
          <p className="mt-1.5 text-meta text-ink-3">{c.yourTime}</p>
          {otherDay && <p className="text-meta text-ink-3">{date(mine)}</p>}
        </div>
      )}
      {gap !== 0 && <p className="sr-only">{gap > 0 ? c.ahead(gap) : c.behind(-gap)}</p>}
    </section>
  );
}

function PartyStory({ party, data, alone }: { party: Party; data: ContentBundle; alone: boolean }) {
  const name = usePlaceName();
  const f = t.family.now;
  const who = new Intl.ListFormat(locale(), { style: "long", type: "conjunction" }).format(party.who);
  const hotelName = party.day ? nightOf(data, party.day).hotel?.name_en : undefined;
  const doing =
    party.status === "moving" && party.leg
      ? (party.leg.kind === "flight" ? f.flying : f.onTrain)(name(party.leg.fromCity), name(party.leg.toCity))
      : party.status === "stop" && party.title
        ? splitStopTitle(party.title).name
        : party.status === "hotel"
          ? hotelName ? f.atHotel(hotelName) : f.atHotelPlain
          : party.status === "here" && party.place
            ? f.inCity(name(party.place))
            : party.status === "before"
              ? f.notLeft
                : f.home;
  // One group: "Everyone is together" (when there is more than one of them). Split up: each group by name.
  const group = alone ? (partySize() > 1 ? f.together : null) : who;
  return (
    <section className="px-4 py-3.5 sm:px-5">
      {group && <p className="text-sm font-semibold text-ink-2">{group}</p>}
      <h2 className="mt-0.5 font-display text-xl leading-snug font-medium text-balance text-ink">{f.nowIs(doing)}</h2>
      {party.next && (
        <p className="mt-1 text-sm text-ink-2">
          <span className="font-medium text-ink">
            {f.then} {party.next.arriveCity ? f.arrive(name(party.next.arriveCity)) : splitStopTitle(party.next.title ?? "").name}
          </span>
          <br />
          <When at={party.next.at} zone={party.next.zone} place={party.next.place} word={party.next.word} />
        </p>
      )}
    </section>
  );
}

/** Before and after the trip the day strip says nothing: the route as four cities instead. */
function RoutePlates({ data }: { data: ContentBundle }) {
  const cities = useCities();
  const cityLabel = useCityLabel();
  return (
    <nav aria-label={t.family.ribbon.label} className="grid grid-cols-2 gap-2 lg:grid-cols-4 lg:gap-3">
      {tripChapters(data).map((c) => {
        const city = cityName(cities, c.city);
        return (
          <Link key={c.city + c.days[0].date} to={`/itinerary#${c.city}`} className="press block">
            <Plate photo={imageFor(data, leadRef(data, c.days, c.city)?.ref)} zh={city.zh} title={cityLabel(c.city).name} sub={chapterRange(c)} credit={false} className="aspect-[4/5] rounded-xl" />
          </Link>
        );
      })}
    </nav>
  );
}

export default function FamilyNowPage() {
  const { data, status, reload } = useContent();
  const now = useNow();
  const airports = useFamilyAirports(data);
  const parties = useMemo(() => (data ? whereNow(data, now, airports) : []), [data, now, airports]);
  const { viewer, accountGeneration } = usePeople();
  const journal = useJournal({ owner: viewer?.email, role: viewer?.role, generation: accountGeneration });
  const events = useMemo(() => (data ? planEvents(data, airports) : []), [data, airports]);
  const presence = usePresence();
  const phase = usePhase();
  const today = useToday();
  const placeName = usePlaceName();
  if (!data) return status === "error" ? <LoadError onRetry={reload} /> : <Skeleton className="h-96" />;
  const day = data.days.find((d) => d.date === today);
  const stops = stopsOn(events, today);
  const latest = journal.posts?.[0];
  const during = phase.mode === "trip";
  const f = t.family.now;
  const c = t.family.clock;

  // After the trip: they're home, the Keepsake, the whole route and the latest posts. No schedule, no clocks.
  if (phase.mode === "after")
    return (
      <div className="space-y-8">
        <StalePlanNotice />
        <FamilyAfter posts={journal.posts ?? []}>
          <FamilyWelcome />
          {/* Framed on the route: nobody's dot at home, so the map has nothing to pull back for. */}
          <JourneyMap data={data} parties={[]} now={now} />
          <NotifyPrompt />
        </FamilyAfter>
      </div>
    );

  // Where they are today: the day's own place (src/shared/nights.ts), the one answer every page reads.
  // A day in transit has no place of its own: its headline is the journey, not "In Transit".
  const dayPlace = during ? nightOf(data, today).night?.dayPlace : undefined;
  const here = dayPlace === "transit" ? undefined : dayPlace;
  const first = nightsOf(data).runs[0]?.place;
  const dayOf = c.dayOf(phase.day ?? 1, phase.of ?? 1);
  // The day's journeys as plain sentences: who is travelling and where to, from the plan (lib/family-time.ts dayTravel).
  const start = tripSettings().dates.start;
  const journeys = dayTravel(data, during ? today : start, airports).map((j) =>
    f.travel[j.part](j.everyone ? f.everyone : new Intl.ListFormat(locale(), { style: "long", type: "conjunction" }).format(j.who), j.who.length, j.everyone, placeName(j.toCity)),
  );
  const travelling = journeys.join(" ");
  // Before the trip the plan's "now" is the same for everyone and says nothing; only a party already on the move is news.
  const shown = during ? parties : parties.filter((p) => p.status !== "before");
  return (
    <div className="space-y-8">
      <StalePlanNotice />
      <div className="space-y-6 lg:grid lg:grid-cols-[minmax(0,1fr)_17rem] lg:items-start lg:gap-12 lg:space-y-0">
        <section aria-labelledby="family-now-title" className="@container space-y-5">
          {/* The day and both clocks on one line where the column has room for both (else the clocks under it); then who is where, in one card. */}
          <header className="flex flex-col gap-4 @3xl:flex-row @3xl:items-start @3xl:justify-between @3xl:gap-8">
            <div className="min-w-0">
              <h1 id="family-now-title" className="font-display text-display leading-tight font-medium text-balance sm:text-hero">
                {/* A travel day says the plan's own words for it ("… sets off from …") when it has them. */}
                {during ? (here ? f.hereToday(placeName(here)) : travelling ? (day?.title ?? f.travelDay) : dayOf) : c.daysToGo(phase.daysUntil ?? 0)}
              </h1>
              <p className="mt-1.5 text-copy text-ink-2 text-pretty">
                {during
                  ? [here || travelling ? dayOf : undefined, travelling || undefined].filter(Boolean).join(" · ")
                  : travelling
                    ? f.onDate(fmtDay(start), travelling)
                    : first
                      ? f.setOffTo(fmtDay(start), placeName(first))
                      : f.setOff(fmtDay(start))}
              </p>
            </div>
            <ClockPair now={now} />
          </header>
          {(shown.length > 0 || during) && (
            <div aria-label={f.nowLabel} className="card divide-y divide-line">
              {shown.map((p) => (
                <PartyStory key={p.who.join()} party={p} data={data} alone={shown.length === 1} />
              ))}
              {during && (
                <div className="px-4 py-3 sm:px-5">
                  <LastHeard presence={presence} posts={journal.posts ?? []} events={events} now={now} />
                </div>
              )}
            </div>
          )}
        </section>
        {during && day && (
          <aside className="border-t border-line pt-5 lg:sticky lg:top-8 lg:border-t-0 lg:pt-1">
            <Tonight data={data} day={day} />
          </aside>
        )}
      </div>
      {/* A first visit only: it's gone once dismissed (remembered per person). */}
      <FamilyWelcome />
      {/* A new trip has no days: say what will be here, instead of a map of nothing (S-F26). */}
      {data.days.length === 0 ? (
        <RoleEmptyState words={t.empty.days} />
      ) : (
        <div className="space-y-6">
          {/* Before the trip, nobody's dot at home: the map frames the route they are about to take (O-F38). */}
          <JourneyMap data={data} parties={shown} now={now} />
          {during && <TripRibbon data={data} today={today} />}
        </div>
      )}
      <NotifyPrompt />
      {during && (stops.length > 0 || latest) && (
        <div className="space-y-8 lg:grid lg:grid-cols-[minmax(0,1fr)_17rem] lg:items-start lg:gap-12 lg:space-y-0">
          {stops.length > 0 ? (
            <section className="space-y-3">
              <SectionTitle aside={<Link to={`/itinerary/${today}`} className="hit text-sm text-ink-2 underline">{f.openDay}</Link>}>{f.todayPlan}</SectionTitle>
              <p className="text-sm text-ink-3">{t.family.presence.legend}</p>
              <DayThread stops={stops} presence={presence} />
            </section>
          ) : (
            <div />
          )}
          {latest && (
            <aside className="space-y-3 lg:sticky lg:top-8">
              <SectionTitle aside={<Link to="/journal" className="hit text-sm text-ink-2 underline">{f.allPosts}</Link>}>{f.latest}</SectionTitle>
              <JournalPostCard post={latest} />
            </aside>
          )}
        </div>
      )}
      {!during && latest && (
        <section className="max-w-xl space-y-3">
          <SectionTitle aside={<Link to="/journal" className="hit text-sm text-ink-2 underline">{f.allPosts}</Link>}>{f.latest}</SectionTitle>
          <JournalPostCard post={latest} />
        </section>
      )}
      {!during && <RoutePlates data={data} />}
    </div>
  );
}
