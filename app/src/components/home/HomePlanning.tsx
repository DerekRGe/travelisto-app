import { BookOpen, ChevronRight, Copy, FileText, Hotel, Lightbulb, Mail, MapPin, MessageCircleQuestionMark, ShoppingBag, Sparkles, Stamp, Car, UtensilsCrossed, Wallet, type LucideIcon } from "lucide-react";
import { Link } from "react-router";
import { ALL_NAV_ITEMS, DOCUMENTS, DROP_IDEA_HREF } from "@/app/nav";
import { t } from "@/i18n";
import { BeforeTripList } from "@/components/BeforeTripList";
import { RoleEmptyState } from "@/components/RoleEmptyState";
import { HeroArt } from "@/components/Motif";
import { RouteHeroMap } from "@/components/home/RouteHeroMap";
import { AskEveryoneButton } from "@/components/collab/AskEveryoneButton";
import { questionAudience, seesQuestion } from "@/shared/idea-questions";
import { SectionTitle } from "@/components/PageHeader";
import { Skeleton } from "@/components/Skeleton";
import { usePrep } from "@/components/prepare/usePrep";
import { useBeforeTrip } from "@/lib/before-trip";
import { useContent } from "@/lib/content";
import { fmtDay } from "@/lib/dates";
import { cityName, routeCities, useCities } from "@/lib/items";
import { useTripJourney } from "@/lib/trip-journey";
import { noAssistant } from "@/lib/assistant";
import { usePeople } from "@/lib/people";
import { FamilyRequests } from "@/components/home/Family";
import { DocumentsRow, useDocumentsWords } from "@/components/home/DocumentsRow";
import { NewInExplore } from "@/components/home/NewInExplore";
import { useSwitch } from "@/lib/switches";
import { toast } from "@/lib/toast";
import { ballotHref } from "@/components/collab/Ballot";
import { ballotAwaitsMe, useBallots } from "@/lib/ballots";
import { countdown, useToday, useTripDays, votesNeeded, type VoteGroup } from "@/lib/trip";

/**
 * Home before the trip (and the base the other phases' Homes fall back to). It answers "what do I do next for this trip?"
 * (roadmap D.10): the route map hero with the countdown, then what waits for my answer, then the first rows of "Before we
 * go" (what is left for me to do, book and pay, roadmap D.8), then the two quick actions. The month calendar lives on Bookings, and the pages the tab bar and
 * sidebar already reach are not repeated as tiles (S-F9, S-F10). pages/HomePage.tsx picks the Home for the phase and
 * puts <PendingApprovals /> above it.
 */
export function HomePlanning() {
  const loading = !useContent().data;
  return <TravelerHome loading={loading} />;
}

function TravelerHome({ loading }: { loading: boolean }) {
  const phase = countdown(useToday()).phase;
  const quiet = useSwitch("quiet-home");
  // After the trip nothing is left to vote on, drop as an idea or forward as a booking.
  const requests = (
    <>
      <FamilyRequests />
      <GroupQuestions />
      {!loading && phase !== "after" && <VotesNeeded />}
    </>
  );
  const needs = loading ? <Skeleton className="h-64" /> : <NeedsAction beforeTrip={phase === "before"} />;
  // The route map hero stays on top (the trip itself has its own Home: HomeTrip).
  if (phase === "after")
    return (
      <div className="space-y-8 sm:space-y-10">
        <Hero loading={loading} showNext={false} />
        <AfterTrip />
        {needs}
        {requests}
        <AlsoHere />
      </div>
    );
  return (
    <div className="space-y-8 sm:space-y-10">
      <Hero loading={loading} showNext={phase === "before"} />
      {requests}
      {/* What planning help found on the trip's sites to search, after what waits for my answer and before my own to-dos (decided 2026-12-10). */}
      {!loading && <NewInExplore plain={quiet} />}
      {needs}
      {quiet ? <AlsoOnThisTrip /> : <QuickActions />}
    </div>
  );
}

// ------------------------------------------------------------------ after the trip
function AfterTrip() {
  const a = t.home.after;
  return (
    <nav aria-label={a.label} className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2">
      {[
        { to: "/spend", icon: Wallet, title: a.settleUp, body: a.settleUpBody },
        { to: "/journal", icon: BookOpen, title: t.shell.nav.journal.label, body: a.journalBody },
      ].map((x) => (
        <Link key={x.to} to={x.to} className="card press group flex min-h-20 items-center gap-3.5 p-4 transition-colors duration-(--motion-fast) hover:border-line-strong">
          <span className="grid size-[44px] shrink-0 place-items-center rounded-full bg-sunken text-accent" aria-hidden>
            <x.icon size={20} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-semibold text-ink">{x.title}</span>
            <span className="mt-0.5 block text-sm leading-snug text-ink-2">{x.body}</span>
          </span>
          <ChevronRight size={18} className="shrink-0 text-ink-3" aria-hidden />
        </Link>
      ))}
    </nav>
  );
}

// ------------------------------------------------------------------ quick actions
/**
 * Ideas (the one primary action: drop an idea) and forward a booking email; on a phone, a quiet line to the Trip pages under its tab.
 * The round icons stay 44px with large text, and the column never grows past the page (roadmap D.18).
 */
function QuickActions() {
  return (
    <section aria-label={t.home.quickActions} className="space-y-3">
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2">
        <Link
          to={DROP_IDEA_HREF}
          className="press group flex min-h-20 items-center gap-3.5 rounded-2xl border border-accent/30 bg-accent-soft p-4 transition-colors duration-(--motion-fast) hover:border-accent/60"
        >
          <span className="grid size-[44px] shrink-0 place-items-center rounded-full bg-accent text-on-accent" aria-hidden>
            <Lightbulb size={20} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-semibold text-ink">{t.shell.nav.backlog.label}</span>
            <span className="mt-0.5 block text-sm leading-snug text-ink-2">{t.home.dropIdeaBody}</span>
          </span>
          <ChevronRight size={18} className="shrink-0 text-accent transition-transform duration-(--motion-fast) group-hover:translate-x-0.5" aria-hidden />
        </Link>
        <ForwardBooking />
        {/* After Forward a booking; alone on its row from 640 px, it spans both columns (F.2 finding.md). */}
        <DocumentsRow mode="planning" className="sm:odd:last:col-span-2" />
      </div>
      <AlsoHere />
    </section>
  );
}

/**
 * The trip's address for booking emails and what to say about it. `known`: the Worker answered; with no address then (email is not set
 * up, or nobody reads it and there is nowhere to keep its files) nothing is said about email. Not known: offline, and Bookings has it.
 */
function useForwardAddress() {
  const triage = usePeople().state?.triage;
  const byHand = noAssistant(triage);
  const address = byHand && !triage?.files_enabled ? undefined : (triage?.bookings_email ?? undefined);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address ?? "");
      toast.success(t.collab.forward.copied);
    } catch {
      toast.error(t.collab.forward.copyFailed);
    }
  };
  return { address, known: !!triage, copy, tap: byHand ? t.byHand.forward.tap : t.home.forwardTap, body: !address ? t.home.forwardOffline : byHand ? t.byHand.forward.home : t.home.forwardBody };
}

/** "Forward a booking": the address as a tap-to-copy row. Links to Bookings instead when the address isn't known (offline). */
export function ForwardBooking() {
  const { address, known, copy, body } = useForwardAddress();
  if (!address && known) return null;
  const icon = (
    <span className="grid size-[44px] shrink-0 place-items-center rounded-full bg-sunken text-ink-2" aria-hidden>
      <Mail size={20} />
    </span>
  );
  if (!address)
    return (
      <Link to="/bookings" className="card press group flex min-h-20 items-center gap-3.5 p-4 transition-colors duration-(--motion-fast) hover:border-line-strong">
        {icon}
        <span className="min-w-0 flex-1">
          <span className="block font-semibold text-ink">{t.home.forwardTitle}</span>
          <span className="mt-0.5 block text-sm leading-snug text-ink-2">{body}</span>
        </span>
        <ChevronRight size={18} className="shrink-0 text-ink-3" aria-hidden />
      </Link>
    );
  return (
    <div className="card flex min-h-20 items-start gap-3.5 p-4">
      {icon}
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-ink">{t.home.forwardTitle}</p>
        <p className="mt-0.5 text-sm leading-snug text-ink-2">{body}</p>
        <button
          type="button"
          onClick={copy}
          className="press group mt-2 flex min-h-11 w-full items-center gap-2 rounded-lg bg-sunken px-3 py-2 text-left"
          aria-label={t.home.copyAddress(address)}
        >
          <span className="min-w-0 flex-1 text-sm font-medium text-ink [overflow-wrap:anywhere]">{address}</span>
          <Copy size={14} className="shrink-0 text-ink-3 group-hover:text-ink" aria-hidden />
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ the quiet strip (quiet-home)
/**
 * Ideas, Forward a booking and Documents with no box round them (roadmap R.10): three columns between hairlines, a list on a phone. The
 * booking address is one tap to copy, and is written out on Bookings, so its long line is not on Home. Then the line to the Trip pages.
 */
export function AlsoOnThisTrip() {
  return (
    <section aria-label={t.home.quickActions}>
      <ul className="plain-list divide-y divide-line sm:flex sm:divide-x sm:divide-y-0 sm:py-2">
        <StripItem>
          <Link to={DROP_IDEA_HREF} className={STRIP_ROW}>
            <StripWords icon={Lightbulb} title={t.shell.nav.backlog.label} line={t.home.dropIdeaBody} />
          </Link>
        </StripItem>
        <ForwardLine />
        <DocumentsLine />
      </ul>
      <div className="mt-3">
        <AlsoHere />
      </div>
    </section>
  );
}

const STRIP_ROW = "press group flex min-h-14 w-full items-start gap-3 py-3 text-left sm:h-full";

function StripItem({ children }: { children: React.ReactNode }) {
  return <li className="min-w-0 sm:flex-1 sm:px-5 sm:first:pl-0 sm:last:pr-0">{children}</li>;
}

function StripWords({ icon: Icon, title, line, news }: { icon: LucideIcon; title: string; line?: string; news?: string }) {
  return (
    <>
      <Icon size={18} className="mt-0.5 shrink-0 text-ink-3 group-hover:text-accent" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block text-copy font-medium text-ink underline-offset-4 group-hover:underline">{title}</span>
        {news && <span className="mt-0.5 block text-meta leading-snug font-medium text-pretty text-highlight tabular-nums">{news}</span>}
        {line && <span className="mt-0.5 block text-meta leading-snug text-pretty text-ink-3">{line}</span>}
      </span>
    </>
  );
}

function ForwardLine() {
  const { address, known, copy, tap, body } = useForwardAddress();
  if (!address && known) return null;
  return (
    <StripItem>
      {address ? (
        <button type="button" onClick={copy} className={STRIP_ROW}>
          <StripWords icon={Mail} title={t.home.forwardTitle} line={tap} />
          <Copy size={14} className="mt-1 shrink-0 text-ink-3 group-hover:text-ink" aria-hidden />
        </button>
      ) : (
        <Link to="/bookings" className={STRIP_ROW}>
          <StripWords icon={Mail} title={t.home.forwardTitle} line={body} />
        </Link>
      )}
    </StripItem>
  );
}

function DocumentsLine() {
  const words = useDocumentsWords("planning");
  if (!words) return null;
  return (
    <StripItem>
      <Link to={DOCUMENTS} className={STRIP_ROW}>
        <StripWords icon={FileText} title={t.shell.nav.documents.label} line={words.count} news={words.change} />
      </Link>
    </StripItem>
  );
}

// ------------------------------------------------------------------ votes needed
const VOTE_ICON: Record<VoteGroup["key"], LucideIcon> = {
  proposal: Stamp,
  destination: MapPin,
  hotel: Hotel,
  experience: Sparkles,
  restaurant: UtensilsCrossed,
  shop: ShoppingBag,
  transport: Car,
  place: MapPin,
};

/** What's still waiting for my vote, one row per kind. Renders nothing when I'm all voted up. */
/**
 * Questions triage asked about an idea (roadmap 5.20). One for the group is on everyone's Home, and anyone can answer; one for whoever added the idea
 * is on theirs alone, with "Ask everyone". Hidden when there are none.
 */
export function GroupQuestions() {
  const people = usePeople();
  const questions = (people.state?.backlog ?? []).filter((b) => b.status === "question" && seesQuestion(b, people.myId));
  if (!questions.length) return null;
  return (
    <section>
      <SectionTitle aside={questions.some((q) => questionAudience(q) === "group") ? t.home.anyoneCanAnswer : undefined}>{t.home.questionsTitle}</SectionTitle>
      <ul className="card divide-y divide-line overflow-hidden">
        {questions.map((q) => {
          const answered = people.commentsFor(q.id).some((c) => c.created_at > q.updated_at);
          const mine = questionAudience(q) === "sharer";
          return (
            <li key={q.id}>
              <Link to={`/backlog#${q.id}`} className="group flex min-h-14 items-center gap-3 px-4 py-3 transition-colors duration-(--motion-fast) hover:bg-sunken">
                <MessageCircleQuestionMark size={18} className="shrink-0 text-accent" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 block text-copy font-medium text-ink">{q.resolution_note || q.title}</span>
                  <span className="block text-meta leading-snug text-ink-3">
                    {q.title} · {answered ? t.home.answered : t.home.waitingAnswer}
                    {mine && ` · ${t.home.onlyYouSee}`}
                  </span>
                </span>
                <ChevronRight size={16} className="shrink-0 text-ink-3 transition-transform duration-(--motion-fast) group-hover:translate-x-0.5" aria-hidden />
              </Link>
              <AskEveryoneButton item={q} className="mx-4 mb-3 -mt-1" />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function VotesNeeded() {
  const { data } = useContent();
  const people = usePeople();
  // Proposals are listed once, by <PendingApprovals /> at the top of Home.
  const groups = votesNeeded(data, people).filter((g) => g.key !== "proposal");
  // One ballot behind a row: open its ballot view (only its options), not the whole page.
  const waiting = useBallots().filter((b) => ballotAwaitsMe(b, people.myVote));
  const hrefOf = (g: VoteGroup) => {
    const mine = waiting.filter((b) => b.kind === g.key);
    return mine.length === 1 ? ballotHref(mine[0]) : g.href;
  };
  if (!groups.length) return null;
  return (
    <section>
      <SectionTitle aside={t.home.waitingVote}>{t.home.votesTitle}</SectionTitle>
      <ul className="card divide-y divide-line overflow-hidden">
        {groups.map((g) => {
          const Icon = VOTE_ICON[g.key];
          const detail =
            g.key === "proposal"
              ? g.names.slice(0, 2).join(" · ") + (g.names.length > 2 ? "…" : "")
              : [
                  g.key === "hotel" ? t.home.pickFor(g.cities.join(", ")) : g.cities.length ? g.cities.join(", ") : g.names.join(", "),
                  g.options !== g.count && t.home.options(g.options),
                  g.fromIdeas > 0 && t.home.fromIdeas(g.fromIdeas),
                ]
                  .filter(Boolean)
                  .join(" · ");
          return (
            <li key={g.key}>
              <Link to={hrefOf(g)} className="group flex min-h-14 items-center gap-3 px-4 py-3 transition-colors duration-(--motion-fast) hover:bg-sunken">
                <Icon size={18} className="shrink-0 text-accent" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block text-copy font-medium text-ink">{t.home.voteGroups[g.key]}</span>
                  {detail && <span className="line-clamp-2 block text-meta leading-snug text-ink-3">{detail}</span>}
                </span>
                <span className="shrink-0 rounded-full bg-highlight-soft px-2 py-0.5 text-xs font-semibold tabular-nums text-highlight">
                  {g.count}
                  <span className="sr-only">{g.key === "hotel" ? t.home.srHotelCount : t.home.srVoteCount}</span>
                </span>
                <ChevronRight size={16} className="shrink-0 text-ink-3 transition-transform duration-(--motion-fast) group-hover:translate-x-0.5" aria-hidden />
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ------------------------------------------------------------------ masthead and hero
/** Title and countdown. Side by side on a phone; the countdown goes under the dates where large text leaves no room beside them (roadmap D.19). */
function TripHeading() {
  const cd = countdown(useToday());
  return (
    <div className="flex items-end justify-between gap-4 @max-[18rem]:flex-col @max-[18rem]:items-start @min-[720px]:flex-col @min-[720px]:items-start @min-[720px]:gap-5">
      <div className="min-w-0">
        <h1 className="font-display text-hero leading-none font-medium tracking-tight sm:text-5xl">
          {t.home.hero.country}
        </h1>
        <p className="mt-2 text-sm text-ink-2">{t.home.hero.dates}</p>
      </div>
      <div className="shrink-0 text-right @max-[18rem]:text-left @min-[720px]:text-left">
        {cd.phase === "before" && (
          <>
            <div className="font-display text-4xl leading-none font-medium tabular-nums sm:text-5xl">{cd.days}</div>
            <div className="mt-1 text-sm text-ink-2">{t.home.hero.daysToGo}</div>
          </>
        )}
        {cd.phase === "during" && (
          <>
            <div className="font-display text-4xl leading-none font-medium tabular-nums sm:text-5xl">
              {cd.day}
              <span className="text-xl text-ink-3">/{cd.of}</span>
            </div>
            <div className="mt-1 text-sm text-ink-2">{t.home.hero.dayOfTrip}</div>
          </>
        )}
        {cd.phase === "after" && <div className="text-sm text-ink-2">{t.home.hero.after}</div>}
      </div>
    </div>
  );
}

/** Countdown and dates over a static map of the route; each city marker is one stay. */
function Hero({ loading, showNext }: { loading: boolean; showNext: boolean }) {
  const today = useToday();
  const route = routeCities(useCities());
  const journey = useTripJourney();
  return (
    <div className="relative isolate">
      {/* contour-map band: edge to edge (sidebar to screen edge), behind the map, fading out before "Needs action" */}
      <div className="home-backdrop" aria-hidden />
      {/* the theme's hero drawing coming in from the right edge: balances the text column, never behind text or controls */}
      <div className="home-hero-art" aria-hidden>
        <HeroArt className="w-full text-accent" />
      </div>
    <RouteHeroMap route={route} journey={journey} today={today} className="-mx-4 -mt-4 h-[30rem] sm:-mx-6 lg:mx-0 lg:mt-0 lg:h-[26.25rem]">
      <div className="route-hero-text px-4 pt-5 sm:px-6 sm:pt-7 lg:px-2 @min-[720px]:pt-0">
        <TripHeading />
        {showNext && (loading ? <Skeleton className="mt-3 h-5 w-2/3 max-w-72" /> : <NextUp />)}
        {!loading && route.length === 0 && <p className="mt-3 text-sm text-ink-3">{t.home.hero.noRoute}</p>}
      </div>
    </RouteHeroMap>
    </div>
  );
}

/** One compact line: today's (or the next) day of the plan. */
function NextUp() {
  const days = useTripDays();
  const cities = useCities();
  const today = useToday();
  const next = days.find((d) => d.date >= today);
  if (!next) return null;
  const place = next.city === "transit" ? t.home.hero.inTransit : cityName(cities, next.city).en;
  // A day with no title and no place is a date, not a plan: nothing to link to (S-F25).
  if (!next.title && !place) return null;
  return (
    <Link
      to={`/itinerary/${next.date}`}
      className="group mt-2 inline-flex min-h-11 max-w-full items-center gap-1.5 text-sm text-ink-2 @max-[18rem]:flex-wrap @min-[720px]:mt-4"
    >
      <span className="shrink-0 font-semibold text-accent">{next.date === today ? t.home.hero.today : t.home.hero.nextUp}</span>
      {/* Wraps rather than cutting the day's name short (roadmap D.18: large text), under its label where the two do not fit side by side. */}
      <span className="min-w-0 py-1 @max-[18rem]:basis-[calc(100%-2rem)] [overflow-wrap:anywhere]">
        <span className="text-ink-3">{fmtDay(next.date)} · </span>
        <span className="text-ink underline decoration-line-strong underline-offset-4 group-hover:decoration-ink">{next.title ?? (place || t.home.hero.dayPlan)}</span>
      </span>
      <ChevronRight size={16} className="shrink-0 text-ink-3 transition-transform duration-(--motion-fast) group-hover:translate-x-0.5" />
    </Link>
  );
}

// ------------------------------------------------------------------ before we go
/** At most this many rows on Home; the rest are on Prepare ("See all (n)"). */
const HOME_CAP = 5;
/** The same with `quiet-home` (roadmap R.10): enough to show what is next, not a second Prepare. */
const QUIET_CAP = 3;

/**
 * While planning: the first rows of Prepare's one list of what is left for me to do, book and pay (roadmap D.8,
 * lib/before-trip.ts), each with its date and its one action, then "See all (n)" to Prepare. The dates in the rows do the
 * month calendar's job (S-F9). A new trip with no route yet says so and offers one step (S-F25). Followers see no list.
 */
export function NeedsAction({ beforeTrip }: { beforeTrip: boolean }) {
  const { rows, ready } = useBeforeTrip();
  const prep = usePrep();
  const people = usePeople();
  const routeChosen = routeCities(useCities()).length > 0;
  const quiet = useSwitch("quiet-home");
  if (!beforeTrip) return null;
  if (!routeChosen && rows.length === 0)
    // A new trip is not "all caught up": nothing has been planned, so nothing can be booked yet (S-F25).
    return (
      <section>
        <SectionTitle>{t.prepare.beforeGo}</SectionTitle>
        <div className="card px-4 py-4 sm:px-5">
          <p className="font-semibold text-ink">{t.empty.home.title}</p>
          <p className="mt-0.5 text-sm text-ink-2">{t.empty.home.body}</p>
          <Link to={DROP_IDEA_HREF} className="btn btn-secondary btn-sm mt-3">
            {t.empty.home.step}
          </Link>
        </div>
      </section>
    );
  if (!people.isTraveler) return null;
  return (
    <section aria-labelledby="home-before-we-go">
      <SectionTitle id="home-before-we-go">{t.prepare.beforeGo}</SectionTitle>
      {ready && rows.length === 0 ? (
        <RoleEmptyState compact words={t.empty.beforeGo} className="card" />
      ) : (
        <BeforeTripList rows={rows} prep={prep} cap={quiet ? QUIET_CAP : HOME_CAP} plain={quiet} more label={t.prepare.beforeGo} />
      )}
    </section>
  );
}

// ------------------------------------------------------------------ also here
const ALSO_HERE = ["/bookings", "/budget", "/spend", "/decisions"];

/**
 * On a phone, a quiet line to the Trip pages under the Trip tab; nothing on a laptop, whose sidebar already lists them
 * (roadmap D.10, S-F10: Home ended with a tile grid that repeated the navigation).
 */
function AlsoHere() {
  const items = ALL_NAV_ITEMS.filter((i) => ALSO_HERE.includes(i.to));
  return (
    <nav aria-label={t.home.alsoHere} className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-ink-3 lg:hidden">
      <span>{t.home.alsoHere}:</span>
      {items.map((i) => (
        <Link key={i.to} to={i.to} className="press inline-flex min-h-11 items-center underline underline-offset-2 hover:text-ink">
          {i.label}
        </Link>
      ))}
    </nav>
  );
}
