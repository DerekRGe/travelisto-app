/**
 * Trip-level derived data: the trip days (with fallbacks when day files don't exist yet), the countdown, change-set
 * approval status, and what still needs my answer. What is left to book, do and pay is lib/before-trip.ts.
 */
import { useMemo } from "react";
import type { Changeset, ContentBundle, Day } from "@/shared/schema";
import { type PeopleApi, useOptionalPeople } from "./people";
import { phaseFor } from "./phase";
import { proposalStatus } from "@/shared/proposals";
import { groupRulesOf } from "@/shared/group-rules";
import { dayWords, type StopEdit } from "@/shared/stop-edits";
import { useContent } from "./content";
import { dateRange, dayNumber, tripToday } from "./dates";
import { tripSettings } from "@/shared/trip-settings";
import { destSlug, isDecided, type ItemKind } from "./items";
import { ballotAwaitsMe, deriveBallots } from "./ballots";

export interface TripDay {
  date: string;
  /** 1-based day number from TRIP_START (0 or less = before, e.g. departure day 7 Nov) */
  n: number;
  city?: string;
  title?: string;
  status?: Day["status"];
  /** The day's one short line, as last changed on the day. */
  summary?: string;
  /** The itinerary/days/<date>.md file when it exists */
  day?: Day;
}

/** `edits`: the group's changes, for the title and summary of a day the plan has no row for yet (the others carry theirs, lib/content.ts). */
export function buildTripDays(c: ContentBundle | undefined, edits?: readonly StopEdit[]): TripDay[] {
  const files = new Map((c?.days ?? []).map((d) => [d.date, d]));
  const extra = [...files.keys()].filter((d) => d >= tripSettings().dates.windowStart && d <= tripSettings().dates.windowEnd);
  const start = [tripSettings().dates.start, ...extra].sort()[0];
  const end = [tripSettings().dates.end, ...extra].sort().at(-1)!;
  const dests = (c?.destinations ?? []).filter((d) => isDecided(d.status) && d.arrive && d.depart);
  return dateRange(start, end).map((date) => {
    const day = files.get(date);
    const words = day || !edits ? undefined : dayWords(date, edits, c?.generatedAt);
    const dest = dests.find((d) => d.arrive! <= date && date < d.depart!) ?? dests.find((d) => d.depart === date);
    return {
      date,
      n: dayNumber(date),
      city: day?.city ?? (dest && destSlug(dest)),
      title: day?.title ?? (words?.title?.title || undefined),
      summary: day?.summary ?? (words?.summary?.summary || undefined),
      status: day?.status,
      day,
    };
  });
}

export function useTripDays(): TripDay[] {
  const { data } = useContent();
  const edits = useOptionalPeople()?.stopEdits;
  return useMemo(() => buildTripDays(data, edits), [data, edits]);
}

/** Today's trip date, re-evaluated every minute (for countdowns). Lives in lib/clock.ts. */
export { useToday } from "./clock";

/** The countdown in its older shape. The phase itself comes from lib/phase.ts (phaseFor), the one source for it. */
export function countdown(today: string) {
  const p = phaseFor(today);
  if (p.mode === "planning" || p.mode === "final-week") return { phase: "before" as const, days: p.daysUntil! };
  if (p.mode === "trip") return { phase: "during" as const, day: p.day!, of: p.of! };
  return { phase: "after" as const, days: -p.daysSince! };
}

// ------------------------------------------------------------------ approvals
/**
 * Where a proposal or group decision stands for me, by the group's rules (src/shared/proposals.ts): `rule` is the
 * full status (open / passed-by-all / passed-by-time / blocked / expired, closesAt…). `accepted` means it passed;
 * `awaitingMe` that it's still open and I haven't answered.
 */
export function changesetState(cs: Changeset, people: PeopleApi, now: number = Date.now()) {
  const all = people.approvalsFor(cs.id);
  const record = people.state?.proposals?.find((p) => p.changeset_id === cs.id);
  // The group's stored rule (Settings → Group rules), as the worker's cron judges it.
  const rule = proposalStatus(cs, all, now, { travelers: people.travelers, seenAt: record?.first_seen_at, recorded: record, rule: groupRulesOf(people.state, people.viewer).proposal_rule });
  const mineOf = (rows: typeof all) => (people.me ? rows.find((a) => people.isMe(a.user_id, a.user)) : undefined);
  if (cs.options?.length) {
    // A group decision: everyone picks one option. Decided when all pick the same one, or at its deadline by most picks.
    const ids = new Set(cs.options.map((o) => o.id));
    const approvals = all.filter((a) => a.decision === "choose" && !!a.choice && ids.has(a.choice));
    const picks = new Map(cs.options.map((o) => [o.id, approvals.filter((a) => a.choice === o.id).map((a) => a.user)]));
    const agreed = rule.passed ? cs.options.find((o) => o.id === (cs.chosen ?? rule.choice)) : undefined;
    const voted = approvals.map((a) => a.user);
    const accepted = !!agreed;
    const mine = mineOf(approvals);
    const split = !accepted && people.travelers.every((t) => voted.includes(t));
    // The owner's pick (`decider: owner` with options): only a trip owner answers; everyone else reads it.
    const canPick = rule.ownerDecides ? !!people.me?.admin : !!people.me;
    return { approvals, approved: voted, changes: [] as string[], accepted, mine, awaitingMe: canPick && !rule.closed && !mine, picks, agreed, split: split && !rule.ownerDecides, rule };
  }
  const approvals = all;
  const approved = approvals.filter((a) => a.decision === "approve").map((a) => a.user);
  const changes = approvals.filter((a) => a.decision === "changes").map((a) => a.user);
  const mine = mineOf(approvals);
  // The owner's decision (roadmap 5.8) waits on a trip owner only: travelers see it read-only.
  const canAnswer = rule.ownerDecides ? !!people.me?.admin : !!people.me;
  return { approvals, approved, changes, accepted: rule.passed, mine, awaitingMe: canAnswer && !rule.closed && !mine, picks: undefined, agreed: undefined, split: false, rule };
}

/** Item ids that stand for an option in an open group decision: they're voted on in Approvals, not on their cards. */
export function idsInOpenDecisions(c: ContentBundle | undefined): Set<string> {
  const out = new Set<string>();
  for (const cs of c?.changesets ?? []) if (cs.options && !cs.accepted_on && !cs.chosen) for (const o of cs.options) for (const id of o.affects) out.add(id);
  return out;
}

// ------------------------------------------------------------------ votes needed
export interface VoteGroup {
  /** "proposal" for plan changes (3/3 approvals), else the item kind. */
  key: "proposal" | ItemKind;
  /** How many still need my vote (hotels: cities still to pick for). */
  count: number;
  /** Options behind that count (differs from count for hotels). */
  options: number;
  /** A few names, for the row's second line. */
  names: string[];
  /** Cities they're in (route order), when it helps. */
  cities: string[];
  /** Of the ones I still have to vote on, how many came from someone's idea (backlog or a traveler). */
  fromIdeas: number;
  href: string;
}

const VOTE_ORDER: VoteGroup["key"][] = ["proposal", "destination", "hotel", "experience", "restaurant", "shop"];

/**
 * What still needs *my* answer, grouped: proposals (open, and I haven't answered) and ballots (lib/ballots.ts: a short
 * list of options for one decision, still open, where I haven't reacted to any option). Options outside a ballot are
 * never counted, however many there are, and neither are transport legs (they have no reaction buttons). `count` is
 * ballots (or proposals), `options` the options behind them. Empty when signed out (no "me").
 */
export function votesNeeded(c: ContentBundle | undefined, people: PeopleApi, today: string = tripToday()): VoteGroup[] {
  if (!c || !people.me) return [];
  const groups = new Map<VoteGroup["key"], VoteGroup>();
  const group = (key: VoteGroup["key"], href: string) => {
    if (!groups.has(key)) groups.set(key, { key, count: 0, options: 0, names: [], cities: [], fromIdeas: 0, href });
    return groups.get(key)!;
  };

  for (const cs of c.changesets) {
    if (cs.accepted_on || !changesetState(cs, people).awaitingMe) continue;
    const g = group("proposal", `/approvals#${cs.id}`);
    g.count++;
    g.options++;
    g.names.push(cs.title);
    if (g.count > 1) g.href = "/approvals";
  }

  const cityNames = new Map(c.destinations.map((d) => [destSlug(d), d.name_en]));
  for (const b of deriveBallots(c, people.votesFor, today)) {
    if (!ballotAwaitsMe(b, people.myVote)) continue;
    const g = group(b.kind, b.href);
    g.count++;
    g.options += b.options.length;
    if (g.names.length < 3) g.names.push(b.title);
    const city = b.city ? cityNames.get(b.city) : undefined;
    if (city && !g.cities.includes(city)) g.cities.push(city);
    for (const o of b.options) {
      const it = o.item.item as { source?: string; suggested_by?: string };
      if (it.source?.startsWith("bl-") || (it.suggested_by && people.travelers.includes(it.suggested_by))) g.fromIdeas++;
    }
  }
  return VOTE_ORDER.flatMap((k) => (groups.has(k) ? [groups.get(k)!] : []));
}
