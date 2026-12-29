/**
 * What is new in Explore for one person (decided 2026-12-10): the options the routine found on the trip's own sites to search, that this
 * person has not seen yet. The Worker says what was found and which of those this person has seen (worker/explore-new.ts); the app
 * holds the plan and the person's reactions. This file is the one rule that puts them together, for the card on Home and the "New"
 * mark in the lists.
 *
 *   const mine = newForMe(news, { inPlan: (id) => ids.has(id), reacted: (id) => people.myVote(id) !== 0 });
 *   mine.restaurant   // [{ id, at }], newest first
 *
 * Seen is kept for each option, not for a list: opening a list does not clear what a filter, a closed group or the map kept off the
 * screen. The app says an option was seen when its card was on screen (src/components/explore/NewMark.tsx).
 */
import { DISCOVER_NEW_DAYS } from "./discovery";
import { DISCOVER_ITEM_KINDS, type DiscoverItemKind } from "./trip-sources";

/** The most options one PUT /api/trip/explore/seen names. */
export const EXPLORE_SEEN_MAX = 100;

/** GET /api/trip/explore/new, and the answer of PUT /api/trip/explore/seen. */
export interface ExploreNew {
  /** Options the routine found lately, newest first. One not published yet is listed too: the app shows only what its plan holds. */
  found: { id: string; kind: DiscoverItemKind; at: string }[];
  /** The ids, among `found`, of the options this person has seen. */
  seen: string[];
}

export const NO_EXPLORE_NEWS: ExploreNew = { found: [], seen: [] };

export type NewByKind = Record<DiscoverItemKind, { id: string; at: string }[]>;

/**
 * The found options that are new for this person, by list, newest first. One is new when:
 *  - the plan this person sees holds it (published, and not rejected: `inPlan`);
 *  - it was found in the last DISCOVER_NEW_DAYS (`now`: an answer kept by a tab left open does not stay new for ever);
 *  - they have not seen it, and have not reacted to it (a reaction is seeing it).
 */
export function newForMe(news: ExploreNew, has: { inPlan: (id: string) => boolean; reacted: (id: string) => boolean }, now: number = Date.now()): NewByKind {
  const out = Object.fromEntries(DISCOVER_ITEM_KINDS.map((k) => [k, []])) as unknown as NewByKind;
  const seen = new Set(news.seen);
  const since = now - DISCOVER_NEW_DAYS * 24 * 3_600_000;
  for (const f of news.found) {
    const at = Date.parse(f.at);
    if (!out[f.kind] || seen.has(f.id) || !(at >= since) || !has.inPlan(f.id) || has.reacted(f.id)) continue;
    out[f.kind].push({ id: f.id, at: f.at });
  }
  // By the moment found, not by how its text is written.
  for (const k of DISCOVER_ITEM_KINDS) out[k].sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.id.localeCompare(b.id));
  return out;
}
