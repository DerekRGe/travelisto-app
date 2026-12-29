/**
 * Now and next on a trip day: which stop is happening and which comes after, from the day as the group changed it
 * (lib/day-plan.ts useDayPlan: saved order, edits, Went / Skip). Pure, so Home, the Day timeline and the map agree.
 *
 *   const nn = nowNext(plan.stops, { minutes: tripMinutes(Date.now()), me: "Alex" });
 *   nn.now?.key, nn.next?.key, nn.tonight
 *
 * Rules (post-trip review A2):
 *   - A stop marked Went or Skipped is never now or next; dropped and moved-away stops are left out.
 *   - Untimed stops keep their place in the sequence: they come after the timed stop before them.
 *   - The stop whose time has come is "now" for up to NOW_WINDOW minutes, unless someone has marked a later stop.
 *   - A later stop marked Went or Skipped means the group is past everything before it.
 *   - On a split day (stops with a `group`), only my group's stops and the shared ones count (when it is known who I am).
 *   - With `partyOf`, a stop of a journey I'm not on (its leg's travelers) doesn't count for me (decided 2026-12-14).
 *   - Nothing left: `tonight` (Home shows the hotel).
 */
import { timeMinutes, type PlannedStop } from "@/shared/stop-edits";

/** How long a started stop that nobody marked stays "now". */
export const NOW_WINDOW = 180;

export type StopState = "done" | "skipped" | "now" | "next" | "later" | "passed";

export interface NowNext<P> {
  now?: P;
  next?: P;
  /** The stop after `next` (a one-line "then"). */
  then?: P;
  /** Nothing left today. */
  tonight: boolean;
  /** Every counted stop in order, with its state. */
  rows: { p: P; state: StopState }[];
}

type Plannable = PlannedStop<{ time?: string; group?: string; group_ids?: readonly string[] }>;

export { tripMinutes } from "@/shared/deadline";

/** "Alex and Blair", "Casey, Blair" → the names. */
export const groupNames = (group: string) => group.split(/\s*(?:,|\band\b|&)\s*/).filter(Boolean);

const isGhost = (p: Plannable) => !!(p.dropped || p.movedOut);

/** Who is looking: their account id, and their name for a stop that carries no ids (a bare string is a name). */
export type Me = string | { id?: string | null; name?: string | null };

/** Some of the travelers: by account id when known (two members may share a name), and by name to show and for a stop that carries no ids. */
export interface StopParty {
  ids?: readonly string[];
  names: readonly string[];
}

/** Who a stop with no group of its own is for, when it says (a stop of a journey only some take: that journey's travelers). */
export type PartyOf<P> = (p: P) => StopParty | undefined;

/** The stop's own group, as a party. */
const groupOf = (p: Plannable): StopParty | undefined => (p.stop.group ? { ids: p.stop.group_ids, names: groupNames(p.stop.group) } : undefined);

/** Is this party me? By id when both sides have ids (two members may share a name); by name otherwise. */
const partyIsFor = (party: StopParty, me: Me): boolean => {
  const who = typeof me === "string" ? { name: me } : me;
  if (party.ids?.length && who.id) return party.ids.includes(who.id);
  return !!who.name && party.names.includes(who.name);
};

const known = (me: Me | null | undefined): me is Me => !!me && (typeof me === "string" || !!me.id || !!me.name);

/**
 * The stops that count for `me`: no ghosts; the day's shared stops, and of the stops for some (a split day's group, or with
 * `partyOf` a journey only some take) only those I'm in. The others' are shown apart (`othersToday`). Without knowing who is
 * looking, the whole day (decided 2026-12-14: a traveler in no group no longer gets every group's stops as their own).
 */
export function stopsForMe<P extends Plannable>(stops: readonly P[], me?: Me | null, partyOf?: PartyOf<P>): P[] {
  const live = stops.filter((p) => !isGhost(p));
  if (!known(me)) return live;
  return live.filter((p) => {
    const party = groupOf(p) ?? partyOf?.(p);
    return !party || partyIsFor(party, me);
  });
}

/**
 * The day's stops that are not mine (stopsForMe), by who they are for, in the day's order: another group's stops on a split
 * day, another traveler's journey. Empty when I'm not known (then every stop is mine).
 */
export function othersToday<P extends Plannable>(stops: readonly P[], me: Me | null | undefined, partyOf?: PartyOf<P>): { party: StopParty; stops: P[] }[] {
  if (!known(me)) return [];
  const mine = new Set(stopsForMe(stops, me, partyOf));
  const out = new Map<string, { party: StopParty; stops: P[] }>();
  for (const p of stops) {
    if (isGhost(p) || mine.has(p)) continue;
    const party = groupOf(p) ?? partyOf?.(p);
    if (!party) continue;
    const key = (party.ids?.length ? [...party.ids] : [...party.names]).sort().join("+");
    const entry = out.get(key) ?? { party, stops: [] };
    entry.stops.push(p);
    out.set(key, entry);
  }
  return [...out.values()];
}

/**
 * `minutesOf`: a stop's start in minutes after the trip's midnight that day (lib/stop-clock.ts), so a flight stop written in
 * another city's clock is placed by its own moment; it can be below 0 or past 1440. Left out: the stop's written clock.
 */
export function nowNext<P extends Plannable>(stops: readonly P[], opts: { minutes: number; me?: Me | null; minutesOf?: (stop: P["stop"]) => number | undefined; partyOf?: PartyOf<P> }): NowNext<P> {
  const list = stopsForMe(stops, opts.me, opts.partyOf);
  const marked = (p: P) => p.outcome === "done" || p.outcome === "skipped";
  const startOf = (p: P) => (opts.minutesOf ? opts.minutesOf(p.stop) : timeMinutes(p.stop.time));
  // The last timed stop whose time has come.
  let started = -1;
  list.forEach((p, i) => {
    const m = startOf(p);
    if (m !== undefined && m <= opts.minutes) started = i;
  });
  let lastMarked = -1;
  list.forEach((p, i) => {
    if (marked(p)) lastMarked = i;
  });
  const startedAt = started >= 0 ? startOf(list[started])! : undefined;
  const nowIndex = started >= 0 && started > lastMarked && !marked(list[started]) && opts.minutes - startedAt! < NOW_WINDOW ? started : -1;
  const from = Math.max(started, lastMarked) + 1;
  const nextIndex = list.findIndex((p, i) => i >= from && !marked(p));
  const thenIndex = nextIndex < 0 ? -1 : list.findIndex((p, i) => i > nextIndex && !marked(p));
  const rows = list.map((p, i) => ({
    p,
    state: (p.outcome === "done" ? "done" : p.outcome === "skipped" ? "skipped" : i === nowIndex ? "now" : i === nextIndex ? "next" : i < from ? "passed" : "later") as StopState,
  }));
  return {
    now: nowIndex >= 0 ? list[nowIndex] : undefined,
    next: nextIndex >= 0 ? list[nextIndex] : undefined,
    then: thenIndex >= 0 ? list[thenIndex] : undefined,
    tonight: nowIndex < 0 && nextIndex < 0,
    rows,
  };
}
