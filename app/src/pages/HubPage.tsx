/**
 * The hub pages (app/nav.ts hubGroups): /trip (the Trip pages, with Together inside it), /explore, /past-planning (after
 * the trip) and /more, the phone's last tab: a short index of the hubs with Bookings and what waits for an answer on top,
 * and Settings, Help, Feedback and All trips at its end. A list, one row per page, saying what needs doing there or else
 * what the page is for: not a grid of identical tiles (roadmap D.10, W-F16).
 *
 * What a row says follows the trip: before and on it, what is left to do there; after it, nothing about booking or getting
 * ready (that is over), only what really is still open: money to settle, an answer someone waits for.
 */
import { useSwitch } from "@/lib/switches";
import { useMemo } from "react";
import { Link, Navigate, useLocation } from "react-router";
import type { ContentBundle } from "@/shared/schema";
import { ArrowLeft, ArrowUpRight, ChevronRight, CircleHelp, ClipboardPen, type LucideIcon } from "lucide-react";
import { hubGroups, MORE_HUB, NAV, PAST_HUB, TRIP_HUB } from "@/app/nav";
import { t } from "@/i18n";
import { toBookCounts, useBeforeTrip } from "@/lib/before-trip";
import { useAllTripsHref, useHelpHref } from "@/components/AllTripsLink";
import { useFeedback } from "@/components/FeedbackHost";
import { PageHeader } from "@/components/PageHeader";
import { QuickAddButton } from "@/components/explore/QuickAdd";
import { useContent } from "@/lib/content";
import { routeCities, useCities, type City } from "@/lib/items";
import { useNavMode } from "@/lib/nav-phase";
import { useNavViewer } from "@/lib/nav-viewer";
import { usePeople, type PeopleApi } from "@/lib/people";
import { type PhaseMode, usePhase } from "@/lib/phase";
import { useSettleUp } from "@/lib/settle-up";
import { useSpendPrompts } from "@/lib/spend-prompts";
import { staysToDecide } from "@/lib/stays-to-decide";
import { changesetState, useToday } from "@/lib/trip";
import { ballotAwaitsMe, deriveBallots } from "@/lib/ballots";
import { countDocumentNews, useDocuments, useDocumentsSeen } from "@/lib/documents";

type Counts = ReturnType<typeof toBookCounts>;
type Notes = Record<string, string | undefined>;

/** "N to book" (from the one list of what is still to book, lib/before-trip.ts) or else "N ballots" (open ballots I haven't reacted in, lib/ballots.ts). */
function nextStep(toBookN: number, people: PeopleApi, ballots: number): string | undefined {
  if (toBookN) return t.explore.hub.toBook(toBookN);
  if (!people.state) return undefined;
  return ballots ? t.explore.hub.toVoteOn(ballots) : undefined;
}

/** Every "to book" count here is the same list Bookings, Hotels, Transport and Prepare read (roadmap D.8): no two pages disagree. */
function exploreCounts(data: ContentBundle, cities: City[], people: PeopleApi, today: string, n: Counts, end: string): Notes {
  const route = routeCities(cities);
  const openCities = data.destinations.filter((d) => d.status === "shortlisted").length;
  const w = t.explore.hub;
  const ballots = deriveBallots(data, people.votesFor, today).filter((b) => ballotAwaitsMe(b, people.myVote));
  const ballotsOf = (kind: string) => ballots.filter((b) => b.kind === kind).length;
  // Where we sleep, from the nights themselves: a town visited for the day is not a hotel to decide (lib/stays-to-decide.ts).
  const stays = staysToDecide(data, cities, end);
  return {
    "/destinations": openCities ? w.citiesToDecide(openCities) : route.length ? w.stops(route.length) : undefined,
    "/hotels": stays.nights ? w.nightsToDecide(stays.nights) : stays.cities ? w.citiesToDecide(stays.cities) : n.hotel ? w.toBook(n.hotel) : undefined,
    "/food": nextStep(n.restaurant, people, ballotsOf("restaurant")),
    "/experiences": nextStep(n.experience, people, ballotsOf("experience")),
    "/shopping": nextStep(0, people, ballotsOf("shop")),
    "/transport": n.transport ? w.toBook(n.transport) : undefined,
  };
}

/**
 * The one thing worth saying on each row, by phase. After the trip nothing is "to book" or "left before we go": a row says
 * what it holds (its blurb), and only real open work is called out: answers someone waits for, costs to record, money to settle.
 */
export function hubNotes(a: {
  mode: PhaseMode;
  hub: HubId;
  left: number;
  toBook: Counts;
  newIdeas: number;
  awaiting: number;
  toRecord: number;
  toSettle: number;
  explore: Notes;
  /** Documents new, and with a new version, since this person's last visit to Documents (lib/documents.ts countDocumentNews). */
  documents?: { added: number; updated: number };
}): Notes {
  const w = t.explore.hub;
  const approvals = a.awaiting ? w.needYourVote(a.awaiting) : undefined;
  const added = a.documents?.added ? t.home.documents.newPart(a.documents.added) : "";
  const updated = a.documents?.updated ? t.home.documents.updatedPart(a.documents.updated) : "";
  if (a.mode === "after")
    return {
      "/approvals": approvals,
      "/spend": a.hub === "explore" ? undefined : a.toSettle ? w.toSettle(a.toSettle) : a.toRecord ? w.toRecord(a.toRecord) : undefined,
    };
  return {
    // "Left before we go" is said until we go: on the trip it would be about a day that has passed.
    "/prepare": a.left && a.mode !== "trip" ? w.leftBeforeGo(a.left) : undefined,
    "/bookings": a.toBook.all && a.hub !== "explore" ? w.toBook(a.toBook.all) : undefined,
    "/documents": added && updated ? w.documentsNote(added, updated) : added || updated || undefined,
    "/backlog": a.newIdeas ? w.newIdeas(a.newIdeas) : undefined,
    "/approvals": approvals,
    "/spend": a.toRecord && a.hub !== "explore" ? w.toRecord(a.toRecord) : undefined,
    ...(a.hub !== "trip" ? a.explore : {}),
  };
}

/** After the trip: what a planning page holds now (t.shell.afterBlurbs), in place of what there was to do on it. */
const afterBlurb = (to: string): string | undefined => (t.shell.afterBlurbs as Record<string, string | undefined>)[to];

type HubId = "trip" | "explore" | "more" | "past";
const hubId = (pathname: string): HubId => (pathname === TRIP_HUB ? "trip" : pathname === MORE_HUB ? "more" : pathname === PAST_HUB ? "past" : "explore");

/** The rows of More that lead to a list of more pages: they say what is inside. A page's own name says what it is (`clear-pages`). */
const HUBS = new Set<string>([TRIP_HUB, PAST_HUB, "/explore"]);

const ROW = "group flex min-h-16 w-full items-center gap-3 px-4 py-3 text-left transition-colors duration-(--motion-fast) hover:bg-sunken";

/** A row's inside: its icon, its name, and one line under it: what needs doing there (`note`) or what it is (`blurb`). */
function RowBody({ icon: Icon, label, note, blurb, end: End = ChevronRight }: { icon: LucideIcon; label: string; note?: string; blurb?: string; end?: LucideIcon }) {
  return (
    <>
      {/* The icon and its square stay their size (px) with large text; the words take the width (roadmap D.18). */}
      <span className="grid size-[36px] shrink-0 place-items-center rounded-lg bg-accent-soft text-accent" aria-hidden>
        <Icon size={18} />
      </span>
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="text-copy leading-tight font-semibold text-ink [overflow-wrap:anywhere]">{label}</span>
        {note ? <span className="text-xs leading-snug font-medium text-highlight tabular-nums">{note}</span> : blurb ? <span className="text-meta leading-snug text-ink-2">{blurb}</span> : null}
      </span>
      <End size={16} className="shrink-0 text-ink-3 transition-transform duration-(--motion-fast) group-hover:translate-x-0.5" aria-hidden />
    </>
  );
}

export default function HubPage() {
  const { pathname } = useLocation();
  const clear = useSwitch("clear-pages");
  const id = hubId(pathname);
  const mode = useNavMode();
  const { end } = usePhase();
  const viewer = useNavViewer();
  const { data } = useContent();
  const cities = useCities();
  const people = usePeople();
  const today = useToday();
  // Same count as Spend's "Did you pay for these?" (lib/spend-prompts.ts), hidden ones left out.
  const toRecord = useSpendPrompts().open.length;
  const left = useBeforeTrip();
  const settle = useSettleUp();
  // The payments still to make that are mine: the ones I make or am waiting for (lib/settle-up.ts; none while it cannot be worked out).
  const toSettle = (settle.transfers ?? []).filter((tf) => tf.from === settle.me || tf.to === settle.me).length;
  // Same count as the Approvals page's "Needs your answer" (sets already accepted in the repo don't count).
  const awaiting = useMemo(() => (data ? data.changesets.filter((c) => !c.accepted_on && changesetState(c, people).awaitingMe).length : 0), [data, people]);
  // What is new on Documents since my last visit: the same count as Home's Documents row.
  const { documents } = useDocuments();
  const seen = useDocumentsSeen();
  const docNews = useMemo(() => countDocumentNews(documents, seen), [documents, seen]);
  const notes = useMemo<Notes>(() => {
    const n = toBookCounts(left.toBook);
    // Same counts as Bookings' To book tab and Prepare's "Before we go" (lib/before-trip.ts).
    return hubNotes({
      mode,
      hub: id,
      left: people.isTraveler ? left.rows.length : 0,
      toBook: n,
      newIdeas: people.state?.backlog.filter((b) => b.status === "new").length ?? 0,
      awaiting,
      toRecord,
      toSettle,
      explore: data && mode !== "after" ? exploreCounts(data, cities, people, today, n, end) : {},
      documents: docNews,
    });
  }, [data, cities, people, today, id, toRecord, toSettle, left, mode, awaiting, end, docNews]);

  // Past planning exists once the trip is over; before that its pages are under Trip.
  if (id === "past" && mode !== "after") return <Navigate to={TRIP_HUB} replace />;

  return (
    <>
      <Header id={id} />
      <div className="grid max-w-2xl grid-cols-[minmax(0,1fr)] gap-6">
        {hubGroups(pathname, mode, viewer, awaiting).map((g) => (
          <section key={g.key} id={g.anchor} aria-label={g.label ?? (g.key === "account" ? t.shell.more.account : undefined)} className="scroll-mt-20">
            {g.label && <h2 className="mb-2 font-display text-lg font-medium text-ink">{g.label}</h2>}
            {/* A list, each page with the one thing worth knowing about it: what needs doing there, else what it is (roadmap D.10, W-F16). */}
            <ul className="card divide-y divide-line overflow-hidden">
              {g.items.map((i) => (
                <li key={i.to}>
                  <Link to={i.to} className={ROW}>
                    <RowBody icon={i.icon} label={i.label} note={notes[i.to]} blurb={clear && !(id === "more" && HUBS.has(i.to)) ? undefined : (mode === "after" && afterBlurb(i.to)) || i.blurb} />
                  </Link>
                </li>
              ))}
              {g.key === "account" && <AccountRows />}
            </ul>
          </section>
        ))}
      </div>
    </>
  );
}

/**
 * More's last rows, after Settings: the help page and All trips (both on the portal's address, roadmap U.3 and U.6) and the
 * feedback form about the app itself (roadmap U.7). Each is there only when it can be used.
 */
function AccountRows() {
  const help = useHelpHref();
  const feedback = useFeedback();
  const portal = useAllTripsHref();
  const clear = useSwitch("clear-pages");
  return (
    <>
      {help && (
        <li>
          <a href={help} className={ROW}>
            <RowBody icon={CircleHelp} label={t.shell.help} blurb={clear ? undefined : t.shell.helpHint} end={ArrowUpRight} />
          </a>
        </li>
      )}
      {feedback && (
        <li>
          <button type="button" onClick={() => feedback(true)} className={ROW}>
            <RowBody icon={ClipboardPen} label={t.shell.feedback} blurb={clear ? undefined : t.shell.feedbackHint} />
          </button>
        </li>
      )}
      {portal && (
        <li>
          <a href={portal} className={ROW}>
            <RowBody icon={ArrowLeft} label={t.shell.allTrips} blurb={clear ? undefined : t.shell.allTripsHint} end={ArrowUpRight} />
          </a>
        </li>
      )}
    </>
  );
}

/** One title per hub, said once (no eyebrow repeating it). */
function Header({ id }: { id: HubId }) {
  // The rows are the explanation.
  const clear = useSwitch("clear-pages");
  if (id === "more") return <PageHeader title={t.shell.more.title} lede={clear ? undefined : t.shell.more.lede} />;
  if (id === "past") return <PageHeader title={t.shell.more.pastPlanning} about={t.shell.more.pastLede} />;
  const section = NAV.find((s) => s.id === id)!;
  return <PageHeader zh={section.zh} title={section.label} lede={clear ? undefined : id === "explore" ? t.explore.hub.exploreLede : t.explore.hub.tripLede} actions={id === "explore" ? <QuickAddButton /> : undefined} />;
}

