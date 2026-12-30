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

/** A stop key: the day, then the stop's `id`, or its ref (a second stop with the same ref gets "~2"), or its place in the day ("n4") without one. */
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

/** What a stop key says after the day: an item id, a place in the day (`n4`), or the stop's own `id`. */
export const STOP_ID = /^[a-z0-9][a-z0-9-]{0,80}(?:~\d{1,2})?$/;

/**
 * Keys for every stop of a day, in order: its `id` when it has one, else its ref, else its place in the day. They come from the full
 * list of stops (before family's filtering) and from these only, so English, Spanish and the family file agree.
 */
export function stopKeys(date: string, stops: readonly { id?: string; ref?: string }[]): string[] {
  const own = stops.map((s) => (s.id && STOP_ID.test(s.id) ? s.id : undefined));
  const used = new Set(own.filter((x) => x !== undefined));
  const given = new Set<string>();
  return stops.map((s, i) => {
    // An id written twice names the first of them.
    const id = own[i];
    if (id && !given.has(id)) {
      given.add(id);
      return `${date}~${id}`;
    }
    const base = s.ref && /^[a-z0-9][a-z0-9-]*$/.test(s.ref) ? s.ref : `n${i}`;
    let free = base;
    for (let n = 2; used.has(free); n++) free = `${base}~${n}`;
    used.add(free);
    return `${date}~${free}`;
  });
}

interface Pinned {
  id?: string;
  ref?: string;
  title?: unknown;
  time?: unknown;
  kind?: unknown;
}
const newStopId = () => `s-${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
const words = (v: unknown) => String(v ?? "").trim().toLowerCase();

/**
 * The stops of a day about to be written (`after`), so that each keeps the key it had in the day as it is (`before`): what was marked or
 * changed on a stop stays with that stop wherever it is put (roadmap E.3). A stop is known by its `id`, then by its item, its title,
 * and last by its time and kind (one that was only renamed). A stop with no place of its own that is new gets a key no stop has had. An
 * `id` is kept only where the key would be another without it, so a day nobody reordered is stored as it was.
 */
export function pinStops<S extends Pinned>(date: string, before: readonly Pinned[], after: readonly S[]): S[] {
  const suffix = (k: string) => k.slice(date.length + 1);
  const had = stopKeys(date, before).map(suffix);
  const free = new Set(had);
  const want: (string | undefined)[] = after.map((s) => {
    if (!s.id || !STOP_ID.test(s.id)) return undefined;
    free.delete(s.id);
    return s.id;
  });
  want.forEach((id, i) => {
    if (id && want.indexOf(id) !== i) want[i] = undefined;
  });
  const match = (same: (b: Pinned, a: S) => boolean) =>
    after.forEach((a, i) => {
      if (want[i]) return;
      const at = before.findIndex((b, k) => free.has(had[k]) && same(b, a));
      if (at < 0) return;
      want[i] = had[at];
      free.delete(had[at]);
    });
  // The surest match first: one place visited twice in a day, or one title used twice, is told apart by its title and time.
  const ref = (b: Pinned, a: S) => !!a.ref && b.ref === a.ref;
  const title = (b: Pinned, a: S) => !!words(a.title) && words(b.title) === words(a.title);
  const time = (b: Pinned, a: S) => !!a.time && b.time === a.time;
  match((b, a) => ref(b, a) && title(b, a) && time(b, a));
  match((b, a) => ref(b, a) && title(b, a));
  match((b, a) => ref(b, a) && time(b, a));
  match(ref);
  match((b, a) => title(b, a) && time(b, a));
  match(title);
  // Another place is another stop, whatever its time.
  match((b, a) => !b.ref && !a.ref && time(b, a) && b.kind === a.kind);
  const taken = new Set([...had, ...want.filter((x) => x !== undefined)]);
  after.forEach((a, i) => {
    if (want[i]) return;
    want[i] = a.ref && STOP_ID.test(a.ref) && !taken.has(a.ref) ? a.ref : newStopId();
    taken.add(want[i]!);
  });
  const keys = want.map((w) => `${date}~${w}`);
  const out = after.map((s, i) => ({ ...s, id: want[i] }) as S);
  for (let i = 0; i < out.length; i++) {
    const { id: _id, ...bare } = out[i];
    const next = out.map((s, k) => (k === i ? (bare as S) : s));
    if (stopKeys(date, next).every((k, n) => k === keys[n])) out[i] = bare as S;
  }
  return out;
}
