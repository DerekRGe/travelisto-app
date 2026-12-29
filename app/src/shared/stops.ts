/**
 * Optional stops ("detours"): a stop the day can do without. A day file marks one with `optional: true`
 * or by its title ("Optional: …", "… (optional)", "… (optional, ~20 min)"); the build sets `optional`
 * from the title, so the flag survives translation. On the day the travelers mark each one Went or
 * Skipped (D1 stop_outcomes, migration 0029): Went puts it back on the main line of the day, and only
 * then do family members see it (worker/assets.ts drops the rest from their plan file).
 *
 *   isOptionalTitle("The Roof (optional)")                   // true
 *   withoutOptionalMark("Disney Store (optional, before Disney day)") // "Disney Store (before Disney day)"
 *   stopKeys("2026-11-18", stops)                             // ["2026-11-18~sh-yu-garden", …, "2026-11-18~n4"]
 */

/** English and Spanish (the translated plan keeps the word). */
const WORD = "op[tc]ional";
const PREFIX = new RegExp(`^\\s*${WORD}\\s*[:：–—-]\\s*`, "i");
/** "(optional)", "(optional, ~20 min)", "(optional: wander)" and the full-width brackets. */
const BRACKET = new RegExp(`\\s*[(（]\\s*${WORD}\\b\\s*[,;:，：]?\\s*([^()（）]*)[)）]`, "i");

export const isOptionalTitle = (title: string) => PREFIX.test(title) || BRACKET.test(title);

/** The title without its "optional" mark: the layout says it instead. A note in the same brackets stays. */
export function withoutOptionalMark(title: string): string {
  return title
    .replace(PREFIX, "")
    .replace(BRACKET, (_, rest: string) => (rest.trim() ? ` (${rest.trim()})` : ""))
    .trim();
}

/** What the group did with an optional stop. No row: not decided yet. */
export const STOP_OUTCOMES = ["done", "skipped"] as const;
export type StopOutcomeState = (typeof STOP_OUTCOMES)[number];

/** A stop key: the day, then the stop's ref (a second stop with the same ref gets "~2"), or its place in the day ("n4") without one. */
export const STOP_KEY = /^\d{4}-\d{2}-\d{2}~[a-z0-9][a-z0-9-]{0,80}(?:~\d{1,2})?$/;

/**
 * A place inside a block (src/shared/blocks.ts) has its own Went / Skip, keyed by the block's stop key and the
 * place's item id: "2026-11-18~n4#sh-tagi". The block counts as Went once any of its places is.
 */
export const memberKey = (stopKey: string, itemId: string) => `${stopKey}#${itemId}`;
/** A stop key, or a place-in-a-block key (memberKey). */
export const OUTCOME_KEY = /^\d{4}-\d{2}-\d{2}~[a-z0-9][a-z0-9-]{0,80}(?:~\d{1,2})?(?:#[a-z0-9][a-z0-9-]{0,80})?$/;

/**
 * A stop is a place we are at: a sight, a meal, a check-in, a rental desk, an airport for a flight. Getting from one
 * to the next (a drive, a ride, a walk, "fuel in Fairview if we need it") is not a stop: it is the next stop's
 * `travel`, with its transport row in `travel_ref`. These legs take you straight to a place where you board and
 * land, so they stay stops; every other kind (car, transfer, bus, metro) is a way there.
 */
export const STOP_LEG_KINDS: ReadonlySet<string> = new Set(["flight", "hsr", "train", "boat"]);
/** A title that only describes getting somewhere: "Drive Lisbon → Porto", "Uber back to the hotel", "Fairview: fuel and a stretch". */
const TRAVEL_TITLE = /^\s*(?:drive|driving|ride|walk|uber|taxi|didi|transfer|bus|shuttle)\b|\b(?:re)?fuel\b/i;

/** The parts of a transport row the rule needs. `hire`: other rows are `part_of` it (a car hire: its desk is a place). */
export interface RuleLeg {
  kind: string;
  status?: string;
  date?: string;
  arrive_date?: string;
  from_lat?: number | null;
  from_lng?: number | null;
  to_lat?: number | null;
  to_lng?: number | null;
  hire?: boolean;
}

/** A leg that starts and ends at one place (a hire's desk, a day with a driver) is a place, not a way there. */
const samePlace = (l: RuleLeg) => l.from_lat != null && l.from_lng != null && l.to_lat != null && l.to_lng != null && Math.abs(l.from_lat - l.to_lat) < 0.01 && Math.abs(l.from_lng - l.to_lng) < 0.01;

/**
 * What's wrong with a day's stops by that rule, for `npm run validate` (scripts/build-content.ts). `legOf` finds a
 * transport row by id (undefined for anything else).
 *
 *   travelStopProblems("2027-02-10", [{ title: "Drive Lisbon → Porto", kind: "transport", ref: "tr-chc-sintra" }], legOf)
 *   // ['stop "Drive Lisbon → Porto" is a drive, not a place: …']
 */
export function travelStopProblems(
  date: string,
  stops: readonly { title: string; kind?: string; ref?: string; refs?: string[]; travel?: string; travel_ref?: string }[],
  legOf: (id: string) => RuleLeg | undefined,
): string[] {
  const out: string[] = [];
  const move = "Move it into the `travel` of the stop it leads to (its row, if any, into that stop's `travel_ref`), as data/README.md → Day file front matter says";
  for (const s of stops) {
    const leg = s.ref ? legOf(s.ref) : undefined;
    if (leg && !STOP_LEG_KINDS.has(leg.kind) && !leg.hire && !samePlace(leg))
      out.push(`stop "${s.title}" is a ${leg.kind === "car" ? "drive" : "ride"} (${s.ref}, kind ${leg.kind}), not a place. ${move}.`);
    else if (!s.refs && TRAVEL_TITLE.test(s.title) && (s.kind === "transport" || !s.kind) && !(leg && (STOP_LEG_KINDS.has(leg.kind) || leg.hire)))
      out.push(`stop "${s.title}" only says how to get somewhere, so it isn't a stop. ${move}; advice such as "fuel in Fairview if needed" goes in the same note.`);
    else if (s.kind === "transport" && !s.ref)
      out.push(`stop "${s.title}" is kind transport with no ref: a getting-there stop must be a flight, train, ferry or hire desk row. ${move}.`);
    if (s.travel_ref) {
      const via = legOf(s.travel_ref);
      if (!via) out.push(`stop "${s.title}": travel_ref "${s.travel_ref}" is not a transport id in data/transport.csv`);
      else if (via.status === "rejected") out.push(`stop "${s.title}": travel_ref "${s.travel_ref}" is rejected`);
      else if (STOP_LEG_KINDS.has(via.kind)) out.push(`stop "${s.title}": travel_ref "${s.travel_ref}" is a ${via.kind}; a ${via.kind} is a stop of its own (ref), not the way to one`);
      else if (via.hire) out.push(`stop "${s.title}": travel_ref "${s.travel_ref}" is a car hire; point it at the drive (a row that is part_of the hire), or leave it out`);
      else if (via.date && (date < via.date || date > (via.arrive_date || via.date))) out.push(`stop "${s.title}" is on ${date}, but its travel_ref "${s.travel_ref}" has date ${via.date}`);
      if (!s.travel?.trim()) out.push(`stop "${s.title}" has a travel_ref but no travel: say how we get there in plain words`);
    }
  }
  return out;
}

/**
 * Keys for every stop of a day, in order. They come from the full list of stops (before family's
 * filtering) and from refs and positions only, so English, Spanish and the family file agree.
 */
export function stopKeys(date: string, stops: readonly { ref?: string }[]): string[] {
  const seen = new Map<string, number>();
  return stops.map((s, i) => {
    const base = s.ref && /^[a-z0-9][a-z0-9-]*$/.test(s.ref) ? s.ref : `n${i}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return `${date}~${base}${n > 1 ? `~${n}` : ""}`;
  });
}
