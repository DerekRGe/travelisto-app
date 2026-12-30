/**
 * The travelers' Home in the last week before the trip (roadmap D.8, D.10): the countdown over the route map, then "Before we go", the first
 * rows of Prepare's one list of what is left for me to do, book and pay (lib/before-trip.ts), each with its date and its
 * one action, and "See all (n)" to Prepare. What is still to pay is rows of that list, not a card of its own. Saving the
 * plan for offline is a step for this phone, not an item, so it is one small row linking to where it is saved (Prepare). Then a look at the first day: its
 * legs in their own mode words (or none), where we sleep, the weather. Nothing here names a kind of transport (S-F6).
 * Proposals aren't repeated here: the strip above Home (PendingApprovals) already leads with them.
 */
import { ChevronRight, CloudDownload } from "lucide-react";
import { RouteHeroMap } from "@/components/home/RouteHeroMap";
import { useToday } from "@/lib/trip";
import { useTripJourney } from "@/lib/trip-journey";
import { NewInExplore } from "@/components/home/NewInExplore";
import { tripSettings } from "@/shared/trip-settings";
import { type ReactNode, useMemo } from "react";
import { Link } from "react-router";
import { BeforeTripList } from "@/components/BeforeTripList";
import { RoleEmptyState } from "@/components/RoleEmptyState";
import { DayWeather, useHasDayWeather } from "@/components/itinerary/Weather";
import { usePrep } from "@/components/prepare/usePrep";
import { legLabel } from "@/components/transport/legs";
import { SectionTitle } from "@/components/PageHeader";
import { nightOf } from "@/lib/nights";
import { t } from "@/i18n";
import { useBeforeTrip } from "@/lib/before-trip";
import { useContent } from "@/lib/content";
import { fmtDay } from "@/lib/dates";
import { isDecided, legRoute, routeCities, useCities } from "@/lib/items";
import { offlineSupported, lastSaved } from "@/lib/offline";
import { usePeople } from "@/lib/people";
import { usePhase } from "@/lib/phase";
import type { ContentBundle, TransportLeg } from "@/shared/schema";

const f = () => t.aftertrip.finalWeek;

/** At most this many rows on Home; the rest are one tap away on Prepare. */
export const HOME_CAP = 5;

function BeforeWeGo() {
  const { rows, ready } = useBeforeTrip();
  const prep = usePrep();
  const people = usePeople();
  const m = f();
  const offline = offlineSupported() && !lastSaved();
  // Followers have no tasks, bookings or payments: no list at all.
  if (!people.isTraveler) return null;
  return (
    <section aria-labelledby="before-we-go">
      <SectionTitle id="before-we-go">{m.title}</SectionTitle>
      <div className="space-y-3">
        {ready && rows.length === 0 ? (
          <RoleEmptyState compact words={t.empty.beforeGo} className="card" />
        ) : (
          <BeforeTripList rows={rows} prep={prep} cap={HOME_CAP} more label={m.title} />
        )}
        {offline && (
          // Small on Home (owner's word, 2026-12-09; it was open with its Save button, D.1/S-F32): one row to where saving lives, on Prepare.
          <Link
            to="/prepare#save-offline"
            aria-label={`${m.offlineTitle}. ${m.offlineBody}`}
            className="card press group flex min-h-14 items-center gap-3 px-4 py-3 transition-colors duration-(--motion-fast) hover:border-line-strong"
          >
            <CloudDownload size={20} className="shrink-0 text-accent" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block text-copy font-semibold text-ink">{m.offlineTitle}</span>
              <span className="block text-meta text-ink-3">{m.offlineBody}</span>
            </span>
            <ChevronRight size={16} className="shrink-0 text-ink-3 transition-transform duration-(--motion-fast) group-hover:translate-x-0.5" aria-hidden />
          </Link>
        )}
      </div>
    </section>
  );
}

const forMe = (l: Pick<TransportLeg, "travelers">, me?: string) => {
  const s = l.travelers?.trim().toLowerCase();
  return !s || s === "all" || (!!me && s.split(/\s*,\s*|\s+and\s+/).includes(me.toLowerCase()));
};

/** The first day's legs I'm on (whatever they are: a flight, a train, a ferry, or none), and the first night's hotel. */
export function firstDayOf(data: ContentBundle | undefined, me?: string) {
  const day = data?.days[0];
  if (!data || !day) return null;
  const legs = data.transport.filter((l) => l.date === day.date && isDecided(l.status) && forMe(l, me));
  return { day, legs, hotel: nightOf(data, day.date).hotel };
}

function FirstDay() {
  const { data } = useContent();
  const me = usePeople().me?.name;
  const first = useMemo(() => firstDayOf(data, me), [data, me]);
  // Before the plan has loaded there is no day to ask the weather for.
  return first ? <FirstDayCard first={first} /> : null;
}

function FirstDayCard({ first }: { first: NonNullable<ReturnType<typeof firstDayOf>> }) {
  const m = f();
  // DayWeather draws nothing with no forecast and no note: then no heading either, and with nothing else, no card.
  const hasWeather = useHasDayWeather(first.day.date, first.day.weather);
  if (first.legs.length === 0 && !first.hotel && !hasWeather) return null;
  return (
    <section aria-labelledby="first-day">
      <SectionTitle id="first-day" aside={fmtDay(first.day.date)}>
        {m.firstDay}
      </SectionTitle>
      <div className="card space-y-4 p-4 sm:p-5">
        {first.legs.length > 0 && (
          <ul className="space-y-1.5">
            {first.legs.map((l) => (
              <li key={l.id} className="text-copy text-ink">
                {m.leg(legLabel(l.kind), legRoute(l), [l.depart_time, l.arrive_time].filter(Boolean).join(" → "))}
              </li>
            ))}
          </ul>
        )}
        {first.hotel && (
          <div>
            <h3 className="subhead">{m.firstNight}</h3>
            <p className="font-display text-xl text-ink">{first.hotel.name_en}</p>
            {first.hotel.address_local && (
              <>
                <p lang={tripSettings().localScript?.lang} className="mt-1 font-zh select-all text-ink-2">
                  {first.hotel.address_local}
                </p>
                <p className="text-xs text-ink-3">{m.showDriver}</p>
              </>
            )}
          </div>
        )}
        {hasWeather && (
          <div>
            <h3 className="subhead mb-1">{m.weather}</h3>
            <div className="text-sm text-ink-2">
              <DayWeather date={first.day.date} fallback={first.day.weather} />
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * The rest of the plan on a phone: a quiet line of the pages that are not tabs, not a grid of tiles (roadmap D.10, S-F10).
 * A laptop's sidebar already lists them, so it shows nothing there.
 */
function PlanLinks() {
  const nav = t.shell.nav;
  const links = [
    { to: "/bookings", label: nav.bookings.label },
    { to: "/budget", label: nav.budget.label },
    { to: "/backlog", label: nav.backlog.label },
  ];
  return (
    <nav aria-label={f().planLinks} className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-ink-3 lg:hidden">
      <span>{t.home.alsoHere}:</span>
      {links.map(({ to, label }) => (
        <Link key={to} to={to} className="press inline-flex min-h-11 items-center underline underline-offset-2 hover:text-ink">
          {label}
        </Link>
      ))}
    </nav>
  );
}

/**
 * The final week's Home answers "what do I still have to do before we leave?" (roadmap D.10): the countdown in the trip's
 * look, then that one list, what is left to pay, and a look at the first day.
 */
export function HomeFinalWeek({ top }: { top?: ReactNode }) {
  const { daysUntil } = usePhase();
  const route = routeCities(useCities());
  const journey = useTripJourney();
  const today = useToday();
  const m = f();
  return (
    <div className="space-y-8 sm:space-y-10">
      {/* The route map stays until the trip day's own map takes its place (decided 2026-12-30), a little shorter than while planning. */}
      <div className="relative isolate">
        <div className="home-backdrop" aria-hidden />
        {top}
        <RouteHeroMap route={route} journey={journey} today={today} className="-mx-4 -mt-4 h-[26.25rem] sm:-mx-6 lg:mx-0 lg:mt-0 lg:h-[23.75rem]">
          <header className="route-hero-text px-4 pt-5 sm:px-6 sm:pt-7 lg:px-2 @min-[720px]:pt-0">
            <h1 className="font-display text-hero leading-none font-medium tracking-tight text-balance sm:text-5xl">{m.countdown(daysUntil ?? 0)}</h1>
            <p className="mt-2 text-copy text-ink-2">{fmtDay(tripSettings().dates.start)}</p>
          </header>
        </RouteHeroMap>
      </div>
      <BeforeWeGo />
      {/* Under "Before we go", which stays on the first screen this week (decided 2026-12-10). */}
      <NewInExplore />
      <FirstDay />
      <PlanLinks />
    </div>
  );
}
