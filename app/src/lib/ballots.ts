/**
 * Ballots (post-trip review C3): the app only ASKS for reactions inside a ballot, a short list (2–5 options) for one
 * decision ("Hotel in Westfield") with a close date and a visible result. Reacting to any option stays possible anywhere.
 *
 * Derived from the data, no new files:
 *  - Explicit: rows sharing a `ballot` id (CSV column) form one ballot; `ballot_closes` sets its close date.
 *  - Otherwise: the shortlisted rows of one kind in one city. Hotels also count the city's decided hotel, so the
 *    ballot shows "Decided: X because …" once a hotel is chosen. Hotels are per stay: a city slept in twice, apart,
 *    has a ballot for each stay ("Hotel in Lisbon · night 2 · Fri 12 Feb", lib/hotel-stays.ts).
 *  - Never transport (legs are settled by booking, and have no reaction buttons) and never options that stand for a
 *    pick-one group decision (those are chosen in Approvals).
 *  - Fewer than 2 or more than 5 options is not a ballot: nothing is asked until the list is short.
 * A ballot closes at the end of `ballot_closes`, else the day before the earliest date among its options (a meal's
 * date, a hotel's check-in) or its city's arrival, else the day before the trip starts.
 *
 *   const ballots = deriveBallots(content, people.votesFor, today);
 *   ballots.filter((b) => ballotAwaitsMe(b, people.myVote));
 */
import { useMemo } from "react";
import type { ContentBundle } from "@/shared/schema";
import type { Vote } from "@/shared/api";
import { t } from "@/i18n";
import { useToday } from "./clock";
import { useContent } from "./content";
import { addDays } from "./dates";
import { tripSettings } from "@/shared/trip-settings";
import { buildCities, buildIndex, cityName, isDecided, type IndexedItem, type ItemKind } from "./items";
import { hotelStays, stayIndexOf, stayPart } from "./hotel-stays";
import { usePeople } from "./people";
import { idsInOpenDecisions } from "./trip";
import { compareRanks, voteRank } from "./voteRank";

export const BALLOT_KINDS = ["destination", "hotel", "restaurant", "experience", "shop"] as const satisfies readonly ItemKind[];
export type BallotKind = (typeof BALLOT_KINDS)[number];
export const BALLOT_MIN = 2;
export const BALLOT_MAX = 5;

export interface BallotOption {
  item: IndexedItem;
  firstChoices: number;
  yes: number;
  no: number;
  score: number;
}

export interface Ballot {
  /** "hotel:westfield" when derived, the CSV `ballot` id when explicit. */
  id: string;
  kind: BallotKind;
  city?: string;
  /** A hotel ballot for one of the city's stays: "night 2 · Fri 12 Feb". */
  stay?: string;
  /** "Hotel in Westfield" (current language) */
  title: string;
  explicit: boolean;
  options: BallotOption[];
  /** Closes at the end of this day (trip time). */
  closes: string;
  /** An option that's been chosen: the ballot is decided. */
  decided?: IndexedItem;
  /** Not decided and not past its close date. */
  open: boolean;
  /** The single best-liked option (lib/voteRank.ts: ★ first, then 👍 − 👎); none on a tie or with no reactions. */
  leader?: BallotOption;
  /** Options tied on top (2+), when there's no single leader but there are reactions. */
  tie?: BallotOption[];
  /** The page to answer it on. */
  href: string;
}

const kindOf = (k: ItemKind): k is BallotKind => (BALLOT_KINDS as readonly string[]).includes(k);
const field = (it: IndexedItem, key: string) => (it.item as unknown as Record<string, string | undefined>)[key];
const HREF: Record<BallotKind, string> = {
  destination: "/destinations",
  hotel: "/hotels",
  restaurant: "/food",
  experience: "/experiences",
  shop: "/shopping",
};

export function deriveBallots(c: ContentBundle | undefined, votesFor: (id: string) => Pick<Vote, "value">[], today: string): Ballot[] {
  if (!c) return [];
  const cities = buildCities(c);
  const inDecision = idsInOpenDecisions(c);
  const groups = new Map<string, { kind: BallotKind; city?: string; stay?: number; explicit: boolean; items: IndexedItem[] }>();
  const add = (key: string, kind: BallotKind, city: string | undefined, explicit: boolean, it: IndexedItem, stay?: number) => {
    const g = groups.get(key) ?? { kind, city, stay, explicit, items: [] };
    g.items.push(it);
    groups.set(key, g);
  };
  for (const it of buildIndex(c).values()) {
    if (!kindOf(it.kind) || !it.status || it.status === "rejected" || inDecision.has(it.id)) continue;
    const explicit = field(it, "ballot");
    if (explicit) add(`ballot:${explicit}`, it.kind, it.kind === "destination" ? undefined : it.city, true, it);
    else if (it.kind === "hotel" && (it.status === "shortlisted" || isDecided(it.status))) {
      // One ballot per stay in a city slept in twice, apart; the id stays "hotel:<city>" for a city with one stay.
      const stays = hotelStays(cities.find((x) => x.slug === it.city));
      const i = stays.length > 1 ? stayIndexOf(stays, it.item as { check_in?: string; check_out?: string }) : -1;
      add(`hotel:${it.city ?? ""}${i >= 0 ? `@${stays[i].checkIn}` : ""}`, it.kind, it.city, false, it, i >= 0 ? i : undefined);
    } else if (it.status === "shortlisted")
      add(`${it.kind}:${it.kind === "destination" ? "route" : (it.city ?? "")}`, it.kind, it.kind === "destination" ? undefined : it.city, false, it);
  }

  const out: Ballot[] = [];
  for (const [key, g] of groups) {
    // A derived hotel ballot needs at least one hotel still on the shortlist: a city with only its chosen hotel isn't asked.
    if (!g.explicit && g.kind === "hotel" && !g.items.some((i) => i.status === "shortlisted")) continue;
    if (g.items.length < BALLOT_MIN || g.items.length > BALLOT_MAX) continue;
    const options: BallotOption[] = g.items.map((item) => {
      const votes = votesFor(item.id);
      const r = voteRank(votes);
      return { item, firstChoices: r.stars, yes: votes.filter((v) => v.value === 1).length, no: r.downs, score: r.score };
    });
    const ranked = [...options].sort((a, b) => compareRanks(rankOf(a), rankOf(b)));
    const reacted = ranked[0] && (ranked[0].score !== 0 || ranked[0].firstChoices > 0 || ranked[0].yes > 0);
    const top = ranked.filter((o) => compareRanks(rankOf(o), rankOf(ranked[0])) === 0);
    const decided = g.items.find((i) => i.status && isDecided(i.status));
    const stays = g.stay != null ? hotelStays(cities.find((x) => x.slug === g.city)) : [];
    const closes = closeDate(g.items, g.city, cities, stays[g.stay ?? -1]?.checkIn);
    const stay = g.stay != null ? stayPart(stays, g.stay) : undefined;
    out.push({
      id: g.explicit ? key.slice("ballot:".length) : key,
      kind: g.kind,
      city: g.city,
      stay,
      title: ballotTitle(g.kind, g.city ? (stay ? `${cityName(cities, g.city).en} · ${stay}` : cityName(cities, g.city).en) : undefined),
      explicit: g.explicit,
      options,
      closes,
      decided,
      open: !decided && today <= closes,
      leader: reacted && top.length === 1 ? top[0] : undefined,
      tie: reacted && top.length > 1 ? top : undefined,
      href: HREF[g.kind],
    });
  }
  return out.sort((a, b) => a.closes.localeCompare(b.closes) || a.title.localeCompare(b.title));
}

// The same order as every Explore list (lib/voteRank.ts): ★ first, then 👍 − 👎.
const rankOf = (o: BallotOption) => ({ stars: o.firstChoices, ups: o.yes, downs: o.no });

function closeDate(items: IndexedItem[], city: string | undefined, cities: ReturnType<typeof buildCities>, stayStart?: string): string {
  const explicit = items.map((i) => field(i, "ballot_closes")).filter((d): d is string => !!d).sort()[0];
  if (explicit) return explicit;
  const dates = items.map((i) => field(i, "date") ?? field(i, "check_in") ?? field(i, "arrive")).filter((d): d is string => !!d);
  // A hotel ballot for one stay: that stay's check-in, not the city's first arrival.
  const arrive = stayStart ?? (city ? cities.find((c) => c.slug === city)?.arrive : undefined);
  const first = [...dates, ...(arrive ? [arrive] : [])].sort()[0] ?? tripSettings().dates.start;
  return addDays(first, -1);
}

/** "Hotel in Westfield", "Food in Northgate", "Which cities". */
export function ballotTitle(kind: BallotKind, city?: string): string {
  return t.collab.ballots.title(kind, city);
}

/** An open ballot where I haven't reacted to any option yet. */
export const ballotAwaitsMe = (b: Ballot, myVote: (id: string) => number) => b.open && b.options.every((o) => myVote(o.item.id) === 0);

/** The ballots for the current content, reactions and day. */
export function useBallots(): Ballot[] {
  const { data } = useContent();
  const people = usePeople();
  const today = useToday();
  const votesFor = people.votesFor;
  return useMemo(() => deriveBallots(data, votesFor, today), [data, votesFor, today]);
}
