/**
 * Group-favourites ordering for option lists: what the group likes rises to the top of its city.
 *
 *   const byVotes = useVoteOrder();         // (a, b) => number, or undefined for a family reader
 *   const sort = thenBy(byVotes, pageOrder) // ties keep the page's own order
 *
 * The one rule (every Explore list: Food, Things to do, Hotels, Shopping, other destinations; and a ballot's leader):
 *   1. more ★ top picks first
 *   2. then a higher net 👍 (yes − no)
 *   3. then the list's own order (a meal's date, the name…); Array.sort is stable.
 * Options nobody has reacted to sit in the middle (net 0) in their own order; options with more 👎 than 👍 sink.
 * Only the options are reordered: chosen and booked items keep the page order (Explore lists show them first, or in
 * their own tab), and rejected ones stay in "Show rejected" at the bottom.
 *
 * The order follows the reactions live: reacting in an item's sheet (optimistic, people.vote) moves its card in the
 * list behind the sheet at once. (The earlier trip app took the order once per visit because its buttons sat on the cards,
 * and a card must not jump away under your finger; here the buttons are only in the sheet.)
 */
import { useMemo } from "react";
import type { Vote } from "@/shared/api";
import { usePeople } from "./people";

export interface VoteRank {
  /** ★ 2 + 👍 1 + 👎 -1, summed. */
  score: number;
  stars: number;
  ups: number;
  downs: number;
}

export function voteRank(votes: Pick<Vote, "value">[]): VoteRank {
  let score = 0;
  let stars = 0;
  let ups = 0;
  let downs = 0;
  for (const v of votes) {
    score += v.value;
    if (v.value === 2) stars++;
    else if (v.value === 1) ups++;
    else if (v.value < 0) downs++;
  }
  return { score, stars, ups, downs };
}

/** Best first: more ★, then a higher 👍 − 👎. 0 on a tie (the caller's own order decides). */
export function compareRanks(a: Pick<VoteRank, "stars" | "ups" | "downs">, b: Pick<VoteRank, "stars" | "ups" | "downs">): number {
  return b.stars - a.stars || b.ups - b.downs - (a.ups - a.downs);
}

type ById = (a: { id: string }, b: { id: string }) => number;

/** A comparator over item ids, ranked by the votes in `votes` (0 on a tie). */
export function byGroupVotes(votes: Pick<Vote, "target_id" | "value">[]): ById {
  const byId = new Map<string, Pick<Vote, "value">[]>();
  for (const v of votes) byId.set(v.target_id, [...(byId.get(v.target_id) ?? []), v]);
  const ranks = new Map<string, VoteRank>();
  for (const [id, vs] of byId) ranks.set(id, voteRank(vs));
  const none: VoteRank = { score: 0, stars: 0, ups: 0, downs: 0 };
  return (a, b) => compareRanks(ranks.get(a.id) ?? none, ranks.get(b.id) ?? none);
}

/** `first`, then `then` (the page's own order) on a tie. */
export function thenBy<T>(first: ((a: T, b: T) => number) | undefined, then: ((a: T, b: T) => number) | undefined): ((a: T, b: T) => number) | undefined {
  if (!first) return then;
  if (!then) return first;
  return (a, b) => first(a, b) || then(a, b);
}

/**
 * The comparator for the current reactions (see the top of the file): a new one whenever the reactions change, so the
 * lists re-sort at once. Undefined for a family reader: they never see reactions, so their lists keep the page order.
 */
export function useVoteOrder(): ById | undefined {
  const { state, isFamily } = usePeople();
  const votes = state?.votes;
  return useMemo(() => (isFamily || !votes ? undefined : byGroupVotes(votes)), [isFamily, votes]);
}
