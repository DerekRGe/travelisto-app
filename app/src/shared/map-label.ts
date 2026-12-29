/**
 * Map labels: the short name a pin shows on the map. The full title stays on the timeline card, in the pin's tap card
 * and in its accessible name; the map only has room for the place.
 *
 *   mapLabelOf("Check in: The Rest, a two-bedroom house in Porto (booked)", { item: "The Rest (two-bedroom house)" })
 *     → "The Rest"
 *
 * The rule, first that fits in MAP_LABEL_MAX characters:
 *   1. the stop's own `label` (a day file can give one when the title has to stay long)
 *   2. the name of the item the stop points at (`ref`), tidied the same way as the title (not for a transport leg:
 *      its "name" is a route); a flight is its number and where it goes ("QF167 to Lisbon")
 *   3. the title, tidied: the "(…)" asides dropped, a leading activity phrase dropped ("Lunch at", "Check in:",
 *      "Coffee stop at" — LEAD below), a trailing clause dropped ("…, a two-bedroom house", "… and the lakefront walk")
 *      when what's left stands alone
 *   then the shortest of those, cut at a word boundary with "…".
 * The phrase list is English: the day files are written in English.
 *
 * Authors (and the triage routine): lead a stop's title with the place ("Dunsandel Store", not "Coffee stop at
 * Dunsandel Store"; what we do there goes in `notes` or `kind`), and give `label:` when the title must stay long.
 * `npm run validate` warns about stops whose map label is still longer than MAP_LABEL_MAX (scripts: mapLabelWarnings).
 */

/** The longest map label that reads at a glance (about three words). */
export const MAP_LABEL_MAX = 24;

/**
 * Leading activity phrases, dropped from a title (case-insensitive, at the start). A few become a short phrase of their
 * own (a car hire's stop is about the car, not the car park it's in). Keep them here, in one place.
 */
const LEAD: [RegExp, string][] = [
  [/^pick up the (?:[\w-]+ ){0,2}car\b.*$/i, "Pick up the car"],
  [/^return the (?:[\w-]+ ){0,2}car\b.*$/i, "Return the car"],
  [/^(?:check[- ]in|check[- ]out|last dinner|first dinner|dinner|lunch|breakfast|brunch|coffee|stop|visit)\s*:\s*/i, ""],
  [/^(?:a |an |the )?(?:quick |late |early |slow |last |first )?(?:coffee stop|coffee|lunch|dinner|breakfast|brunch|drinks?|pies|ice cream|tea|a drink|a look|a walk|a swim|a stop|stop|feed the [\w-]+|collect the bags|photos?) (?:at|in|by|on) /i, ""],
  [/^(?:visit|see|walk to|walk around|stroll through|tour of|explore) /i, ""],
];
/** Clauses after these, dropped when what comes before stands alone. */
const TRAIL = [", ", " — ", " – ", " - ", " and ", " & ", " with ", " or "];

const ASIDES = /\s*[(（][^)）]*[)）]/g;

/** Tidy a title or a name for the map: asides out, the activity phrase off the front, a trailing clause off the end. */
export function tidyLabel(text: string | undefined): string {
  let s = (text ?? "").replace(ASIDES, "").replace(/\s{2,}/g, " ").trim();
  for (const [re, to] of LEAD) {
    if (!re.test(s)) continue;
    const rest = s.replace(re, to).trim();
    if (rest) s = rest;
    break;
  }
  // "Lake Sintra: coffee and a last look" → "Lake Sintra"; "Faraway Museum: cultural performance" → "Faraway Museum".
  const colon = s.indexOf(": ");
  if (colon > 0 && standsAlone(s.slice(0, colon))) s = s.slice(0, colon);
  for (const sep of TRAIL) {
    const i = s.indexOf(sep);
    if (i > 0 && standsAlone(s.slice(0, i))) {
      s = s.slice(0, i);
      break;
    }
  }
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Long enough to name a place on its own: two words, or one of eight letters or more. */
const standsAlone = (s: string) => s.trim().split(/\s+/).length >= 2 || s.trim().length >= 8;

/** Cut at a word boundary to fit `max`, with "…". */
export function ellipsise(s: string, max = MAP_LABEL_MAX): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const sp = cut.lastIndexOf(" ");
  // Never end on a little word ("Hooker Valley track to…").
  const head = (sp > max / 2 ? cut.slice(0, sp) : cut).replace(/[\s,;:–—-]+$/, "").replace(/\s+(?:to|and|of|the|a|an|at|in|on|by|with|or|for|&)$/i, "");
  return `${head}…`;
}

export interface MapLabelSource {
  /** The stop's own short label (day file `label`). */
  label?: string;
  /** The referenced item's name (not a transport leg's). */
  item?: string;
  /** A flight's number and where it lands: "QF167 to Lisbon". */
  flight?: { number?: string; to?: string };
}

/** The candidates in order, before any cutting: what mapLabelOf picks from. */
function candidates(title: string, src: MapLabelSource): string[] {
  const out: string[] = [];
  if (src.label?.trim()) out.push(src.label.trim());
  if (src.flight?.number) out.push(src.flight.to ? `${src.flight.number} to ${src.flight.to}` : src.flight.number, src.flight.number);
  if (src.item?.trim()) out.push(tidyLabel(src.item));
  out.push(tidyLabel(title));
  return out.filter(Boolean);
}

/** The label a pin shows on the map (see the rule at the top). */
export function mapLabelOf(title: string, src: MapLabelSource = {}, max = MAP_LABEL_MAX): string {
  const all = candidates(title, src);
  const fits = all.find((c) => c.length <= max);
  if (fits) return fits;
  return ellipsise([...all].sort((a, b) => a.length - b.length)[0] ?? title, max);
}

/** Over the target even before cutting (so the map shows "…"): what the validation warning lists. */
export function mapLabelTooLong(title: string, src: MapLabelSource = {}, max = MAP_LABEL_MAX): boolean {
  return !candidates(title, src).some((c) => c.length <= max);
}

/** "lisbon" / "mount-test" → "Lisbon" / "Mount Test" (a leg's city slug, for a flight's label). */
const titleCase = (slug: string) => slug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

/**
 * What a day-file stop's map label is made from: its own `label`, and the row its `ref` points at (a transport row is a
 * route, not a name: a flight gives its number and where it lands, any other leg nothing).
 */
export function stopLabelSource(
  stop: { label?: string },
  row?: { name_en?: string; kind?: string; number?: string; from_city?: string; to_city?: string },
): MapLabelSource {
  const leg = row && row.from_city !== undefined;
  return {
    ...(stop.label ? { label: stop.label } : {}),
    ...(row && !leg && row.name_en ? { item: row.name_en } : {}),
    ...(leg && row.kind === "flight" && row.number ? { flight: { number: row.number, to: row.to_city ? titleCase(row.to_city) : undefined } } : {}),
  };
}

/** The validation warning: each stop on the map (with a `ref` or `refs`) whose label is over MAP_LABEL_MAX even after shortening. */
export function mapLabelWarnings(
  stops: readonly { title: string; label?: string; ref?: string; refs?: readonly string[] }[],
  rowOf: (id: string) => Parameters<typeof stopLabelSource>[1],
): string[] {
  return stops.flatMap((s) => {
    if (!s.ref && !s.refs?.length) return [];
    const src = stopLabelSource(s, s.ref ? rowOf(s.ref) : undefined);
    if (!mapLabelTooLong(s.title, src)) return [];
    return [`stop "${s.title}": its map label would be "${mapLabelOf(s.title, src)}" (over ${MAP_LABEL_MAX} characters); lead the title with the place, or add label: "…" (at most ${MAP_LABEL_MAX})`];
  });
}
