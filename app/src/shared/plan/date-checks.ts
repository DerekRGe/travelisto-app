/**
 * Date consistency checks for the plan (rules and how to fix a failure: docs/date-consistency.md).
 *
 * Pure: they work on a `PlanSource` (./source.ts), so the same checks run on a plan folder (scripts/date-checks.ts reads one)
 * and on a trip's plan tables (the Worker's check and publish routes). No files, no node imports.
 *
 * The same dates are written in many places: the day files, the data rows, and the prose on every
 * published page. When the schedule changes, the copies that nobody updates drift. These checks
 * read all of them and compare them with the structured plan:
 *
 *   mandatory (errors: block `npm run validate`, `npm run build` and the deploy)
 *     - a weekday that doesn't match its date ("Thu 11-24")
 *     - a day-file stop whose data row has a different date or time
 *     - day files that don't run from TRIP_START to TRIP_END (trip.json) without gaps
 *     - a day file whose city doesn't include that date, or a dated row outside its city's stay
 *     - in plan files (trip/, itinerary/, research/destinations/): a city's written stay range or night
 *       count that differs from data/destinations.csv
 *     - the "Dates" row of a city's research page
 *     - a retired fact from data/retired-facts.csv
 *   advisory (warnings: printed; `--strict` and scripts/date-sweep.ts treat them as errors)
 *     - a city's range or nights anywhere else: research notes, logistics, data rows, budget lines
 *       ("Northgate 3 nights" in a video's notes, or a budget line that follows a data edit)
 *     - an item mentioned next to a date that isn't its date in the data ("Disney on 11-26"). It's a
 *       guess about which date a sentence means, so a false alarm mustn't stop a deploy.
 *
 * A line or CSV cell that is history on purpose ends with `<!-- history -->`. Except for the weekday check, every
 * check of prose skips it. trip/decisions.md (a log) and rejected rows are always history.
 */
import { perTrip, tripSettings } from "../trip-settings";
import { tripNights, withNights } from "../nights";
import { destinationDrift, slugOfCity, tripRoute, type StayDay } from "../stays";
import { byText, type CsvTable, type PlanSource } from "./source";

/** The year the trip starts in. */
const startYear = () => Number(tripSettings().dates.start.slice(0, 4));
/** The years the planning window touches, first to last. */
const windowYears = (): number[] => {
  const { windowStart, windowEnd } = tripSettings().dates;
  const first = Number(windowStart.slice(0, 4));
  return Array.from({ length: Number(windowEnd.slice(0, 4)) - first + 1 }, (_, i) => first + i);
};
/** The months of the planning window as "MM" alternatives ("02", "12|01|02"): only those read "MM-DD" as a date. Every month between the ends counts. */
const tripMonths = () => {
  const { windowStart, windowEnd } = tripSettings().dates;
  let y = Number(windowStart.slice(0, 4));
  let m = Number(windowStart.slice(5, 7));
  const last = Number(windowEnd.slice(0, 4)) * 12 + Number(windowEnd.slice(5, 7));
  const months: string[] = [];
  while (y * 12 + m <= last && months.length < 12) {
    months.push(String(m).padStart(2, "0"));
    if (++m > 12) [m, y] = [1, y + 1];
  }
  return months.join("|");
};
const dayNumber = (isoDate: string) => Date.parse(`${isoDate}T00:00:00Z`) / 86_400_000;

/**
 * The year of a date written without one. The candidates are the years in which the date falls inside the planning window; one: that year.
 * Several (a window over a year long): the one inside the trip's own dates when exactly one is, else the earliest. None: the year that puts the date
 * nearest the window (a tie: the trip's start year), so a date outside the window is still read, and callers filter it out where they need to.
 */
export function yearFor(month: number, day: number): number {
  const { start, end, windowStart, windowEnd } = tripSettings().dates;
  const years = windowYears();
  const inside = years.filter((y) => valid(y, month, day) && iso(y, month, day) >= windowStart && iso(y, month, day) <= windowEnd);
  if (inside.length === 1) return inside[0];
  if (inside.length > 1) {
    const own = inside.filter((y) => iso(y, month, day) >= start && iso(y, month, day) <= end);
    return own.length === 1 ? own[0] : inside[0];
  }
  let best = startYear();
  let bestGap = Number.POSITIVE_INFINITY;
  for (let y = years[0] - 1; y <= years[years.length - 1] + 1; y++) {
    if (!valid(y, month, day)) continue;
    const t = iso(y, month, day);
    const gap = t < windowStart ? dayNumber(windowStart) - dayNumber(t) : dayNumber(t) - dayNumber(windowEnd);
    if (gap < bestGap || (gap === bestGap && y === startYear())) [best, bestGap] = [y, gap];
  }
  return best;
}

/** The end of a range that starts at `start`: an end year written is kept; without one the end is never before the start (a month before it is the next year, a bare day before it the next month). */
function rangeEndIso(start: string, endYear: string | undefined, endMonth: string | undefined, endDay: string): string {
  const [sy, sm] = start.split("-").map(Number);
  const day = Number(endDay);
  if (endYear) return iso(Number(endYear), Number(endMonth ?? sm), day);
  let y = sy;
  let m = endMonth ? Number(endMonth) : sm;
  if (iso(y, m, day) < start) {
    if (endMonth) y += 1;
    else if (++m > 12) [m, y] = [1, y + 1];
  }
  return iso(y, m, day);
}

export const PUBLISHED_DIRS = ["trip", "itinerary", "research", "logistics", "packing", "budget", "bookings"];
/** Files whose dates aren't our current plan: the decision log. Any other file marks its own history with `<!-- history -->` (below). */
export const HISTORY_FILES = new Set([
  "trip/decisions.md",
]);
/** One line: `… <!-- history -->` at the end. A section: `<!-- history:start -->` … `<!-- history:end -->`. */
export const HISTORY_MARK = /<!--\s*history\s*-->/;
const HISTORY_START = /<!--\s*history:start\s*-->/;
const HISTORY_END = /<!--\s*history:end\s*-->/;

/** CSV columns that hold links or structured values, not prose. */
const NOT_PROSE = new Set(["id", "url", "booking_url", "michelin_url", "lat", "lng", "from_lat", "from_lng", "to_lat", "to_lng", "segments", "link", "source", "source_url", "aliases", "items"]);

// ── Text sources ────────────────────────────────────────────────────────────────

/** One line of prose to check: a markdown line, or one text field of a CSV row. */
export interface Line {
  where: string;
  text: string;
  history: boolean;
  /** The file, and for CSV fields the row id (for data/retired-facts.csv `allow`). */
  file: string;
  rowId?: string;
}

/** The data tables whose cells are prose to check (rows as the source has them: raw, with their history marks and spaces), in the order their lines are reported. */
function dataTables(source: PlanSource): CsvTable[] {
  const { destinations, experiences, restaurants, shopping, transport, places, hotels } = source.items;
  return [destinations, experiences, restaurants, shopping, transport, places, hotels, source.budget, source.prepTasks, source.prepTips];
}

/** Where the body of a page or day file starts in its file: lines before it (the front matter), by path. Default 0: lines count from the body. */
export type BodyOffsets = ReadonlyMap<string, number>;

/** The front matter's text values as lines ("summary: …"), so the checks that read a page's front matter still see it. */
function frontMatterLines(path: string, data: Record<string, unknown>): Line[] {
  const out: Line[] = [];
  const add = (key: string, v: unknown) => {
    if (typeof v === "string" && v) out.push({ where: `${path}:front matter (${key})`, text: `${key}: ${v}`, history: HISTORY_FILES.has(path) || HISTORY_MARK.test(v), file: path });
    else if (Array.isArray(v)) for (const x of v) add(key, x);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) add(k, x);
  };
  for (const [k, v] of Object.entries(data)) add(k, v);
  return out;
}

export function collectLines(source: PlanSource, offsets: BodyOffsets = new Map()): Line[] {
  const lines: Line[] = [];
  // The published pages and the day files (every markdown file the plan holds), in path order.
  const files = [...source.pages.map((p) => ({ path: p.path, data: p.data, body: p.body })), ...source.days.map((d) => ({ path: `itinerary/days/${d.name}`, data: d.data, body: d.body }))].sort((a, b) => byText(a.path, b.path));
  for (const page of files) {
    const file = page.path;
    const always = HISTORY_FILES.has(file);
    const offset = offsets.get(file) ?? 0;
    lines.push(...frontMatterLines(file, page.data));
    let block = false;
    page.body.split("\n").forEach((text, i) => {
      if (HISTORY_START.test(text)) block = true;
      lines.push({ where: `${file}:${i + 1 + offset}`, text, history: always || block || HISTORY_MARK.test(text), file });
      if (HISTORY_END.test(text)) block = false;
    });
  }
  for (const table of dataTables(source)) {
    const file = table.file;
    table.rows.forEach((row, i) => {
      const id = row.id || row.item_id || undefined;
      for (const [field, text] of Object.entries(row)) {
        if (!text || NOT_PROSE.has(field)) continue;
        lines.push({ where: `${file}:${i + 2} (${id ?? row.item ?? "?"}).${field}`, text, history: row.status === "rejected" || HISTORY_MARK.test(text), file, rowId: id });
      }
    });
  }
  return lines;
}

// ── Dates in text ───────────────────────────────────────────────────────────────

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MON = "(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\\.?";
/** Units that turn "10-20" into a quantity ("10-20 min"), not a date. */
const UNIT = "(?!\\s?(?:min|mins|minutes|h\\b|hrs?|hours?|km|m\\b|°|%|C\\b|kg|cm|days?|nights?|people|pax|years?|weeks?|stor))";
const dateRe = perTrip(() => new RegExp(
  [
    `(?<![\\w-])(${windowYears().join("|")})-(\\d{2})-(\\d{2})(?![\\w:])`, // 2026-11-17
    `(?<![\\w-])(${tripMonths()})-(\\d{2})(?![\\w:-])${UNIT}`, // 11-24 (the trip's months only: "10-20 min" is a quantity)
    `\\b${MON} (\\d{1,2})(?![\\d:])\\b`, // Nov 17
    `\\b(\\d{1,2}) ${MON}(?!\\w)`, // 17 Nov
  ].join("|"),
  "g",
));

export interface DateToken {
  iso: string;
  index: number;
  end: number;
}

const valid = (y: number, m: number, d: number) => m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

/** Every date in a line; a year left out comes from the planning window (`yearFor`). */
export function findDates(text: string): DateToken[] {
  const out: DateToken[] = [];
  for (const m of text.matchAll(dateRe())) {
    let y: number | undefined;
    let mo: number;
    let d: number;
    if (m[1]) [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    else if (m[4]) [mo, d] = [Number(m[4]), Number(m[5])];
    else if (m[6]) [mo, d] = [MONTHS.indexOf(m[6].slice(0, 3).toLowerCase()) + 1, Number(m[7])];
    else [mo, d] = [MONTHS.indexOf(m[9].slice(0, 3).toLowerCase()) + 1, Number(m[8])];
    y ??= yearFor(mo, d);
    if (valid(y, mo, d)) out.push({ iso: iso(y, mo, d), index: m.index, end: m.index + m[0].length });
  }
  return out;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAY_RE = /\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:day|sday|nesday|rsday|urday)?\b\.?,?\s+(?:the\s+)?/g;
export const weekdayOf = (isoDate: string) => {
  const [y, m, d] = isoDate.split("-").map(Number);
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
};

/** "Thu 11-24" where 11-24 is a Tuesday. */
export function weekdayMismatches(text: string): string[] {
  const dates = findDates(text);
  const out: string[] = [];
  for (const m of text.matchAll(WEEKDAY_RE)) {
    const at = m.index + m[0].length;
    const date = dates.find((d) => d.index === at);
    if (date && weekdayOf(date.iso) !== m[1]) out.push(`"${m[0]}${text.slice(date.index, date.end)}": ${date.iso} is a ${weekdayOf(date.iso)}`);
  }
  return out;
}

// ── Items and their dates ───────────────────────────────────────────────────────

/** Something on the plan with a date or a date range, and the names prose uses for it. */
export interface Anchor {
  id: string;
  names: string[];
  start: string;
  end: string;
  /** Cities: the arrive/depart range must match exactly when written as a range, and nights too. */
  city?: { nights: number };
}

const core = (name: string) => name.replace(/\s*[(（].*$/, "").trim();

export function anchorsFrom(source: PlanSource): Anchor[] {
  const aliases = new Map<string, string[]>();
  for (const r of source.aliases.rows) if (r.id && r.alias) aliases.set(r.id, [...(aliases.get(r.id) ?? []), r.alias.trim()]);
  const names = (r: Record<string, string>) =>
    [core(r.name_en ?? ""), core(r.name_local ?? ""), ...(aliases.get(r.id) ?? [])].filter((n) => n.length >= 2);
  const out: Anchor[] = [];
  for (const r of source.items.destinations.rows)
    if (r.status === "chosen" && r.arrive && r.depart && !r.day_trip_from)
      out.push({ id: r.id, names: names(r), start: r.arrive, end: r.depart, city: { nights: Number(r.nights) } });
    else if (r.status === "chosen" && r.arrive) out.push({ id: r.id, names: names(r), start: r.arrive, end: r.depart || r.arrive });
  for (const t of [source.items.experiences, source.items.restaurants, source.items.shopping])
    for (const r of t.rows) if (r.status !== "rejected" && r.date) out.push({ id: r.id, names: names(r), start: r.date, end: r.date });
  return out;
}

interface Hit {
  anchor: Anchor;
  index: number;
  end: number;
}

const lowerGap = (text: string, from: number, to: number) => (to >= from ? text.slice(from, to) : "x");

function findNames(text: string, anchors: Anchor[]): Hit[] {
  const hits: Hit[] = [];
  const lower = text.toLowerCase();
  for (const a of anchors)
    for (const n of a.names) {
      const needle = n.toLowerCase();
      const latin = /^[\x20-\x7e]+$/.test(n);
      let i = lower.indexOf(needle);
      while (i >= 0) {
        const before = lower[i - 1] ?? " ";
        const after = lower[i + needle.length] ?? " ";
        if (!latin || (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after))) hits.push({ anchor: a, index: i, end: i + needle.length });
        i = lower.indexOf(needle, i + 1);
      }
    }
  // Overlapping names ("Hillgate Old Wall" ⊃ "Old Wall"): keep the longest.
  hits.sort((x, y) => x.index - y.index || y.end - x.end);
  const kept = hits.filter((h, i) => !hits.slice(0, i).some((o) => o.index <= h.index && o.end >= h.end));
  // Names of the same item side by side ("Westfield 西田", "Funland 游乐园") are one mention.
  const merged: Hit[] = [];
  for (const h of kept) {
    const last = merged.at(-1);
    if (last && last.anchor === h.anchor && /^[\s*_/]*$/.test(lowerGap(text, last.end, h.index))) last.end = h.end;
    else merged.push({ ...h });
  }
  return merged;
}

/** Words just before a date that make it about another time on purpose: "moved from 11-28", "instead of 11-19". */
const LEAD_IN =
  /\b(moved? (?:from|to)|moves to|can move to|was|were|had(?: picked)?|picked|used to(?: be)?|instead of|not|rather than|formerly|previously|old|or|with|swap(?:ped)? with|until|before|since|in case|re-?check(?:ed)?|check|opens?|on sale|book(?:ed)? (?:by|on))\b[^.;|]{0,14}$/i;
/** A city's stay written as a range: "Westfield (11-19 → 11-21)", "Eastport (now 4 nights, 11-23 → 27)", "| Northgate 北门 | 4 | 11-15 → 11-19". */
const rangeRe = perTrip(() => new RegExp(`^(?:[^.;]{0,30}?)((?:(?:${windowYears().join("|")})-)?\\d{2}-\\d{2})\\s*(?:→|->|–|—|\\bto\\b)\\s*((?:(?:\\d{4}-)?\\d{2}-)?\\d{2})\\b`));
/** Only punctuation, local-script characters, numbers and "nights"/"now" may sit between the city and its range ("Northgate sightseeing days (11-16 to 11-19)" is not the stay). */
const RANGE_PREFIX = /^(?:[^A-Za-z.;]|\b(?:nights?|now|n)\b)*$/;
const NIGHTS_RE = /^[\s*:(|\u3400-\u9fff]{0,12}(\d{1,2})\s?(?:n\b|nights?\b)/;

/**
 * A comma between a name and a date usually starts another clause ("an extra Eastport day, but the
 * Sat 11-28 flights"), except in "Name, date" labels: "The Bund 外滩, evening of 11-25", "Disneyland, Thu 11-26".
 */
const crossesClause = (between: string) => {
  const comma = between.lastIndexOf(",");
  return comma >= 0 && !/^,\s*(?:(?:the\s+)?(?:evening|morning|afternoon|night)\s+of\s+|on\s+|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\w*\.?,?\s+)+[*_]*\s*$/.test(between.slice(comma));
};
const nextDay = (d: string) => {
  const [y, m, day] = d.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, day + 1)).toISOString().slice(0, 10);
};
const inRange = (d: string, a: Anchor) => d >= a.start && d <= a.end;
const short = (d: string) => d.slice(5);

/** Files where a city's written stay has to match the plan: the rest are notes, and may disagree for a while. */
export const isPlanFile = (file: string) => /^(?:trip|itinerary)\/|^research\/destinations\/(?!_)/.test(file);

/** What the prose check found: a city's written stay is mandatory in plan files, an item near a date is advisory. */
export interface Mismatch {
  message: string;
  mandatory: boolean;
}

/**
 * Items written next to a date that isn't theirs ("Disney day (Nov 19)" when Disney is 11-24),
 * and city ranges or night counts that differ from data/destinations.csv.
 */
export function itemDateMismatches(text: string, anchors: Anchor[]): string[] {
  return itemDateFindings(text, anchors).map((m) => m.message);
}

export function itemDateFindings(text: string, anchors: Anchor[]): Mismatch[] {
  const names = findNames(text, anchors);
  if (!names.length) return [];
  const dates = findDates(text).filter((d) => d.iso >= tripSettings().dates.windowStart && d.iso <= tripSettings().dates.windowEnd);
  const out: Mismatch[] = [];
  const used = new Set<DateToken>();
  const label = (h: Hit) => text.slice(h.index, h.end);

  const plan = (a: Anchor) => (a.start === a.end ? short(a.start) : `${short(a.start)} → ${short(a.end)}`);
  /** The end of a range that starts at `d` ("11-23 to 11-27", "Nov 8–28"), if there is one. */
  const rangeEnd = (d: DateToken): string | undefined => {
    const m = text.slice(d.end).match(/^\s*(?:→|->|–|—|to)\s*(?:(?:(\d{4})-)?(\d{2})-)?(\d{1,2})\b/);
    if (!m) return undefined;
    const end = rangeEndIso(d.iso, m[1], m[2], m[3]);
    for (const o of dates) if (o.index > d.end && o.index <= d.end + m[0].length) used.add(o);
    return end;
  };
  const check = (h: Hit, d: DateToken, shown: string) => {
    used.add(d);
    const end = rangeEnd(d);
    const ok = end ? d.iso <= h.anchor.end && end >= h.anchor.start : inRange(d.iso, h.anchor);
    if (!ok) out.push({ message: `${shown}: ${h.anchor.id} is ${plan(h.anchor)} in the data`, mandatory: false });
  };

  for (const [i, h] of names.entries()) {
    // Date-first style ("11-24 Disney", "11-19 Westfield Muslim Quarter · 11-20 …"): the date just before
    // the name is its date, and the next date belongs to the next item.
    const before = [...dates]
      .reverse()
      .find((d) => d.end <= h.index && h.index - d.end <= 25 && !/[.,;:()|·]|\b(?:or|and|then|instead|vs)\b/.test(text.slice(d.end, h.index)));
    if (before) {
      if (!used.has(before) && !LEAD_IN.test(text.slice(Math.max(0, before.index - 30), before.index)))
        check(h, before, `${text.slice(before.index, before.end)} … ${label(h)}`);
      continue;
    }

    const nextOther = names.slice(i + 1).find((o) => o.anchor !== h.anchor);
    const stop = text.slice(h.end).search(/[.;!?](\s|$)/);
    const limit = Math.min(h.end + 45, nextOther?.index ?? Number.POSITIVE_INFINITY, stop >= 0 ? h.end + stop : Number.POSITIVE_INFINITY);
    const after = text.slice(h.end);

    // Cities: "Westfield (11-19 → 11-21)", "Northgate 4n".
    if (h.anchor.city) {
      const r = after.match(rangeRe());
      if (r && (r.index ?? 0) + r[0].length <= 45 && RANGE_PREFIX.test(r[0].slice(0, r[0].indexOf(r[1])))) {
        const start = r[1].length === 5 ? `${yearFor(Number(r[1].slice(0, 2)), Number(r[1].slice(3)))}-${r[1]}` : r[1];
        const [endYear, endMonth, endDay] = /^\d{4}-/.test(r[2]) ? r[2].split("-") : r[2].length === 5 ? [undefined, ...r[2].split("-")] : [undefined, undefined, r[2]];
        const endRaw = rangeEndIso(start, endYear, endMonth, endDay);
        if (start !== h.anchor.start || endRaw !== h.anchor.end)
          out.push({ message: `${label(h)} ${short(start)} → ${short(endRaw)}: the plan is ${short(h.anchor.start)} → ${short(h.anchor.end)} (data/destinations.csv)`, mandatory: true });
        for (const d of dates) if (d.index >= h.end && d.index <= h.end + (r.index ?? 0) + r[0].length) used.add(d);
        continue;
      }
      const n = after.match(NIGHTS_RE);
      if (n && Number(n[1]) !== h.anchor.city.nights) out.push({ message: `${label(h)} ${n[1]} nights: the plan is ${h.anchor.city.nights} (data/destinations.csv)`, mandatory: true });
    }

    const d = dates.find((x) => x.index >= h.end && x.index < limit && !used.has(x) && !crossesClause(text.slice(h.end, x.index)));
    if (!d || LEAD_IN.test(text.slice(Math.max(h.end, d.index - 30), d.index))) {
      if (d) used.add(d);
      continue;
    }
    check(h, d, `${label(h)} … ${text.slice(d.index, d.end)}`);
  }
  return out;
}

/**
 * The "Dates" row of a city's research page (research/destinations/westfield.md → dest-westfield):
 * "- **Dates:** Thu 2026-11-12 to Sat 2026-11-14", "| **Dates** | **Day trip on Wed 2026-11-18** |".
 */
export function cityPageDates(line: Line, anchors: Anchor[]): string[] {
  const slug = line.file.match(/^research\/destinations\/([a-z-]+)\.md$/)?.[1];
  if (!slug || !/\*\*Dates?:?\*\*/.test(line.text)) return [];
  const a = anchors.find((x) => x.id === `dest-${slug}`);
  if (!a) return [];
  const [first, second] = findDates(line.text).filter((d) => d.iso >= tripSettings().dates.windowStart && d.iso <= tripSettings().dates.windowEnd);
  if (!first) return [];
  const wrote = second ? `${short(first.iso)} → ${short(second.iso)}` : short(first.iso);
  const ok = first.iso === a.start && (!second || second.iso === a.end);
  return ok ? [] : [`Dates ${wrote}: ${a.id} is ${a.start === a.end ? short(a.start) : `${short(a.start)} → ${short(a.end)}`} in data/destinations.csv`];
}

// ── Retired facts ───────────────────────────────────────────────────────────────

export interface Retired {
  pattern: RegExp;
  unless?: RegExp;
  source: string;
  reason: string;
  allow: string[];
}

/** A retired-facts pattern: `/regex/flags`, or plain text matched as written (any case). Throws on a regex that does not compile. */
export const toRegExp = (s: string) => {
  const m = s.match(/^\/(.*)\/([a-z]*)$/);
  return m ? new RegExp(m[1], m[2].includes("i") ? m[2] : `${m[2]}i`) : new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
};

export function retiredFacts(source: PlanSource, errors: string[]): Retired[] {
  const out: Retired[] = [];
  // A row with more fields than the header: the reader records it as a parse error (scripts/plan-folder.ts), the pattern is the likely culprit.
  const bad = new Set(source.retiredFacts.parseErrors.map((e) => e.row));
  source.retiredFacts.rows.forEach((r, i) => {
    if (bad.has(i)) {
      errors.push(`${source.retiredFacts.file}:${i + 2}: too many columns. Put a pattern that contains a comma in "double quotes"`);
      return;
    }
    try {
      out.push({
        pattern: toRegExp(r.pattern),
        unless: r.unless ? toRegExp(r.unless) : undefined,
        source: r.pattern,
        reason: `${r.reason}${r.since ? ` (since ${r.since})` : ""}`,
        allow: (r.allow ?? "").split(/[,;]\s*/).filter(Boolean),
      });
    } catch (e) {
      errors.push(`${source.retiredFacts.file}:${i + 2}: bad pattern ${r.pattern}: ${(e as Error).message}`);
    }
  });
  return out;
}

export function retiredHits(line: Line, facts: Retired[]): string[] {
  const out: string[] = [];
  for (const f of facts) {
    if (f.allow.some((a) => a === line.file || a === line.rowId || (a.endsWith("/") && line.file.startsWith(a)))) continue;
    if (f.pattern.test(line.text) && !f.unless?.test(line.text)) out.push(`retired: ${f.source}: ${f.reason}`);
  }
  return out;
}

// ── The plan's own structure ────────────────────────────────────────────────────

interface Stop {
  time?: string;
  title?: string;
  ref?: string;
  /** A block's places (src/shared/blocks.ts): each is on that day, with no time of its own. */
  refs?: string[];
}

/** A day's stops with each place of a block as a stop of its own on that day (no time: a block's places aren't timed). */
const withMembers = (stops: Stop[]): Stop[] =>
  stops.flatMap((s) => [s, ...(Array.isArray(s.refs) ? s.refs.filter((r) => typeof r === "string").map((ref) => ({ title: `${s.title ?? ""} · ${ref}`, ref })) : [])]);

/** Day files vs data rows, the trip dates and the cities' stays. */
export function structureErrors(source: PlanSource): string[] {
  const errors: string[] = [];
  const rows = new Map<string, Record<string, string> & { _file: string }>();
  for (const t of [source.items.experiences, source.items.restaurants, source.items.shopping, source.items.transport])
    for (const r of t.rows) rows.set(r.id, { ...r, _file: t.file });
  const cities = source.items.destinations.rows.filter((r) => r.status === "chosen" && r.arrive);
  const cityHas = (city: string, d: string) => {
    const c = cities.find((x) => x.id === `dest-${city}`);
    return !c || (d >= c.arrive && d <= (c.depart || c.arrive));
  };

  const dayFiles = source.days.filter((d) => /^\d{4}-\d{2}-\d{2}\.md$/.test(d.name)).sort((a, b) => byText(a.name, b.name));
  const dates = dayFiles.map((d) => d.name.slice(0, 10));
  if (dates.length) {
    if (dates[0] !== tripSettings().dates.start || dates.at(-1) !== tripSettings().dates.end)
      errors.push(
        `itinerary/days: the day files run ${dates[0]} → ${dates.at(-1)}, but the app's trip dates are ${tripSettings().dates.start} → ${tripSettings().dates.end}. Update trip.json at the plan folder's root (and the date ranges in app/src/i18n) or the day files`,
      );
    for (let i = 1; i < dates.length; i++) {
      const expect = nextDay(dates[i - 1]);
      if (dates[i] !== expect) errors.push(`itinerary/days: no day file for ${expect} (the days must run without gaps)`);
    }
  }

  // Every day each ref is a stop on: an item can be on two days (added in the app on another day, the Edit day flow),
  // and its row's single `date` then only has to be one of them.
  const refDays = new Map<string, Set<string>>();
  for (const { name, data } of dayFiles) {
    const date = String(data.date ?? name.slice(0, 10)).slice(0, 10);
    for (const s of withMembers((Array.isArray(data.stops) ? data.stops : []) as Stop[])) if (s.ref) refDays.set(s.ref, (refDays.get(s.ref) ?? new Set()).add(date));
  }

  for (const { name, data } of dayFiles) {
    const f = `itinerary/days/${name}`;
    const date = String(data.date ?? name.slice(0, 10)).slice(0, 10);
    if (data.city && data.city !== "transit" && !cityHas(String(data.city), date))
      errors.push(`${f}: city "${data.city}", but dest-${data.city} in data/destinations.csv doesn't include ${date}`);
    const stops = withMembers((Array.isArray(data.stops) ? data.stops : []) as Stop[]);
    const byRef = new Map<string, Stop[]>();
    for (const s of stops) if (s.ref) byRef.set(s.ref, [...(byRef.get(s.ref) ?? []), s]);
    for (const [ref, list] of byRef) {
      const r = rows.get(ref);
      if (!r?.date || r.status === "rejected") continue;
      if (r.date !== date && r.arrive_date !== date) {
        // On two days: fine while the row's date is one of them (the other day's file is checked against its own times).
        if (refDays.get(ref)?.has(r.date)) continue;
        errors.push(`${f}: stop "${list[0].title}" is on ${date}, but ${ref} in ${r._file} has date ${r.date}`);
        continue;
      }
      const t = r.start_time || r.depart_time;
      const clock = (s?: string) => (s && /^\d{1,2}:\d{2}$/.test(s) ? s.padStart(5, "0") : undefined);
      const times = list.map((s) => clock(String(s.time ?? ""))).filter(Boolean);
      if (r.date === date && clock(t) && times.length && !times.includes(clock(t)))
        errors.push(`${f}: stop "${list[0].title}" is at ${times.join("/")}, but ${ref} in ${r._file} has ${r.start_time ? "start_time" : "depart_time"} ${t}`);
    }
  }

  for (const t of [source.items.experiences, source.items.restaurants, source.items.shopping])
    t.rows.forEach((r, i) => {
      if (r.status !== "rejected" && r.date && r.city && !cityHas(r.city, r.date))
        errors.push(`${t.file}:${i + 2} (${r.id}): date ${r.date} is outside the ${r.city} stay in data/destinations.csv`);
    });

  errors.push(...stayErrors(source, dayFiles.map((d) => d.data)));
  return errors;
}

/**
 * data/destinations.csv's `order`, `arrive`, `depart` and `nights` against the day files (src/shared/stays.ts): where we
 * sleep each night (`overnight` → the hotel's city) and the order the stops visit the cities. The day files win.
 */
function stayErrors(source: PlanSource, dayData: Record<string, unknown>[]): string[] {
  const cityOf = new Map<string, string>();
  for (const t of [source.items.experiences, source.items.restaurants, source.items.shopping, source.items.places, source.items.hotels])
    for (const r of t.rows) if (r.id && r.city) cityOf.set(r.id, r.city);
  const dests = source.items.destinations.rows;
  for (const r of dests) if (r.id) cityOf.set(r.id, r.id.replace(/^dest-/, ""));
  const chosen = dests.filter((r) => r.status === "chosen");
  const known = new Set(chosen.map((r) => slugOfCity(r.id.replace(/^dest-/, ""))));
  const days: StayDay[] = dayData.map((d) => ({
    date: String(d.date instanceof Date ? d.date.toISOString() : (d.date ?? "")).slice(0, 10),
    city: typeof d.city === "string" ? d.city : undefined,
    overnight: typeof d.overnight === "string" ? d.overnight : undefined,
    stops: Array.isArray(d.stops) ? (d.stops as { ref?: unknown; refs?: unknown }[]).map((s) => ({ ref: typeof s.ref === "string" ? s.ref : undefined, refs: Array.isArray(s.refs) ? s.refs.filter((x): x is string => typeof x === "string") : undefined })) : [],
  }));
  if (!days.length) return [];
  // The nights as the pages show them (src/shared/nights.ts): a day without `overnight` sleeps where a chosen hotel's dates say.
  const hotels = source.items.hotels.rows.map((r) => ({ id: r.id, city: r.city, status: r.status, check_in: r.check_in, check_out: r.check_out }));
  const route = tripRoute(withNights(days, tripNights(days, hotels)), (id) => cityOf.get(id), (s) => known.has(s));
  const out: string[] = [];
  for (const r of chosen) {
    const slug = slugOfCity(r.id.replace(/^dest-/, ""));
    const visit = route.visits.find((v) => v.city === slug);
    const where = `data/destinations.csv (${r.id})`;
    const fix = `cd app && npx tsx scripts/data.ts set ${r.id} …`;
    if (!visit) {
      if (r.arrive || r.depart || Number(r.nights || 0) > 0)
        out.push(`${where}: no day file visits ${r.name_en || slug} (no stop, hotel or day city there), but the row has dates or nights. Clear arrive, depart and nights, or reject the row`);
      continue;
    }
    for (const m of destinationDrift(r, visit)) out.push(`${where}: ${m} (the day files are the plan; fix with ${fix})`);
  }
  return out;
}

// ── Everything ──────────────────────────────────────────────────────────────────

export interface DateReport {
  /** Mandatory checks: these fail validation and the build. */
  errors: string[];
  /** Advisory checks: printed, and fatal only with `--strict` and in scripts/date-sweep.ts. */
  warnings: string[];
}

export function runDateChecks(source: PlanSource, offsets?: BodyOffsets): DateReport {
  const errors = structureErrors(source);
  const warnings: string[] = [];
  const anchors = anchorsFrom(source);
  const facts = retiredFacts(source, errors);
  for (const line of collectLines(source, offsets)) {
    for (const m of weekdayMismatches(line.text)) errors.push(`${line.where}: wrong weekday ${m}`);
    if (line.history) continue;
    for (const m of itemDateFindings(line.text, anchors)) (m.mandatory && isPlanFile(line.file) ? errors : warnings).push(`${line.where}: ${m.message}`);
    for (const m of cityPageDates(line, anchors)) errors.push(`${line.where}: ${m}`);
    for (const m of retiredHits(line, facts)) errors.push(`${line.where}: ${m}`);
  }
  return { errors, warnings };
}
