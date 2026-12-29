/**
 * People in the plan (roadmap 3.11). A plan field that names a person holds the person's ACCOUNT ID, never a display name: the name is read
 * from the trip's roster where it is shown, so a rename shows at once and a published file needs no republish. This module is the ONE place
 * that parses, formats, checks and resolves those fields (the schema, the builder, the write routes, the forms, the importer and the app all use it).
 *
 * The fields (`PERSON_FIELDS`):
 *   suggested_by  (every tracked item)   one id, or `triage` for what the assistant suggested
 *   added_by      (a Prepare tip)        one id, or `triage`
 *   proposed_by   (a change set)         one id, or `triage`: who wrote the proposal, shown on its card
 *   travelers     (a transport leg)      `all`, or ids joined by `+`
 *   who           (a Prepare task)       `all`, `group`, or ids joined by `+`
 *   group         (a day's stop)         ids joined by `+`: who this stop is for when the travelers are apart
 *
 * Encoding: one string, ids joined by `+` (the plan's rows are string records, as in the CSV). The reserved words `all`, `group` and `triage`
 * stay words. An id is what the account system made (letters, digits, `-`, `_`), or a placeholder `ghost:<name>` (a name from old data that
 * matched nobody on the trip; an owner can assign it later, worker/people.ts).
 *
 * The SHAPE is checked wherever the plan is read (`personShapeProblem`); WHO is on the trip is not known to the plan, so membership is checked
 * where the roster is known: the Worker's write routes and the check and publish (`buildPlan`'s `people` option), with the same sentence
 * (`notOnTripMessage`).
 */

export const ALL = "all";
export const GROUP = "group";
/** What the assistant suggested or added: the same literal the `*_by_id` columns of trip data use. */
export const ASSISTANT = "triage";
/**
 * The names an older plan gives the assistant in a person field (`suggested_by`, `added_by`): "this row was suggested by the planner, not by a
 * traveler". The importer (scripts/import/people.ts) and the draft conversion (people-convert.ts) turn each into `triage`. Matched whatever
 * the case. A name an older app used that is not here becomes a placeholder on import; add it here.
 */
export const ASSISTANT_NAMES: readonly string[] = ["Claude"];
/** The prefix of a placeholder id (the same one trip data uses, worker/trip-db/people.ts). */
export const GHOST_PREFIX = "ghost:";
export const SEPARATOR = "+";

export type PersonField = "suggested_by" | "added_by" | "proposed_by" | "travelers" | "who" | "group";

export interface PersonFieldSpec {
  /** A list of people, or one. */
  many: boolean;
  /** The words the field may hold instead of people. */
  words: readonly string[];
}
export const PERSON_FIELDS: Readonly<Record<PersonField, PersonFieldSpec>> = {
  suggested_by: { many: false, words: [ASSISTANT] },
  added_by: { many: false, words: [ASSISTANT] },
  proposed_by: { many: false, words: [ASSISTANT] },
  travelers: { many: true, words: [ALL] },
  who: { many: true, words: [ALL, GROUP] },
  group: { many: true, words: [] },
};

const RESERVED: ReadonlySet<string> = new Set([ALL, GROUP, ASSISTANT]);

/** An account id as the account system makes it, and as the sample accounts have it (`seed-alex`). */
export const ID_TOKEN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** A placeholder: a name that may not hold the separators the lists use. */
export const GHOST_TOKEN = /^ghost:[^\s+,|](?:[^+,|\r\n]{0,58}[^\s+,|])?$/u;

export const isGhostId = (token: string) => token.startsWith(GHOST_PREFIX);
export const isPersonToken = (token: string): boolean => ID_TOKEN.test(token) || GHOST_TOKEN.test(token);

/** The tokens of a field's value, in order: `"a+b"` gives `["a", "b"]`; empty or missing gives `[]`. */
export function parsePeople(value: string | null | undefined): string[] {
  return (value ?? "")
    .split(SEPARATOR)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** The tokens as the one string a field stores: no repeats, in the order given. */
export function formatPeople(tokens: readonly string[]): string {
  return [...new Set(tokens.map((t) => t.trim()).filter(Boolean))].join(SEPARATOR);
}

/** The tokens of a value that are people (not reserved words). */
export const peopleIn = (value: string | null | undefined, field: PersonField): string[] => parsePeople(value).filter((t) => !PERSON_FIELDS[field].words.includes(t));

/** Whether this field's value is a reserved word on its own (`all`, `group`, `triage`). */
export const isWord = (value: string | null | undefined, field: PersonField): boolean => {
  const v = (value ?? "").trim();
  return v !== "" && PERSON_FIELDS[field].words.includes(v);
};

/** Does this field's value include this person (an id)? `all` and `group` include nobody by name: the caller decides what they mean. */
export const includesPerson = (value: string | null | undefined, id: string | null | undefined): boolean => !!id && parsePeople(value).includes(id);

/** What is wrong with the SHAPE of a field's value (before anyone asks who is on the trip), or undefined. An empty value is for the schema to judge. */
export function personShapeProblem(field: PersonField, value: string | null | undefined): string | undefined {
  const spec = PERSON_FIELDS[field];
  const v = (value ?? "").trim();
  if (v === "") return undefined;
  const tokens = v.split(SEPARATOR).map((s) => s.trim());
  if (!spec.many && tokens.length > 1) return `${field} names one person (an account id${spec.words.length ? `, or ${spec.words.join(" or ")}` : ""})`;
  if (tokens.some((t) => t === "")) return `${field} has an empty place in its list (ids are joined by ${SEPARATOR} with nothing between)`;
  for (const t of tokens) {
    if (spec.words.includes(t)) {
      if (tokens.length > 1) return `${field}: "${t}" stands alone; it cannot be listed with people`;
      continue;
    }
    // A word another field uses is not an id here (`group` in a leg's travelers).
    if (!isPersonToken(t) || RESERVED.has(t)) return `${field} holds "${t}", which is not an account id (an id, or ${spec.words.length ? `${spec.words.join(", ")}, or ` : ""}ghost:<name> for a placeholder)`;
  }
  return undefined;
}

/** The sentence both the write routes and the build use when a person field names someone who is not on this trip. */
export const notOnTripMessage = (field: PersonField, token: string): string =>
  `${field}: "${token}" is not on this trip (a person is written as their account id, not a name; ask an owner to add them first)`;

/** Who in this value is not on the trip: `isMember` knows every id of the roster (members and people who left); a placeholder is always accepted. */
export function notOnTrip(field: PersonField, value: string | null | undefined, isMember: (id: string) => boolean): string | undefined {
  for (const t of peopleIn(value, field)) if (!isGhostId(t) && !isMember(t)) return notOnTripMessage(field, t);
  return undefined;
}

/** The shape, then (when the roster is known) membership: the first problem, or undefined. */
export const personProblem = (field: PersonField, value: string | null | undefined, isMember?: (id: string) => boolean): string | undefined =>
  personShapeProblem(field, value) ?? (isMember ? notOnTrip(field, value, isMember) : undefined);

// ---------- where the fields are ----------

/** The record kinds that hold person fields, and which fields each holds. A transport leg is an item. */
export const RECORD_PEOPLE = {
  item: ["suggested_by"],
  transport: ["suggested_by", "travelers"],
  prepTask: ["who"],
  prepTip: ["added_by"],
} as const satisfies Record<string, readonly PersonField[]>;
export type RecordKind = keyof typeof RECORD_PEOPLE;

/** The person-field problems of one CSV record (the source form: text). `isMember`: leave out to check the shape only. */
export function recordPeopleProblems(kind: RecordKind, record: Readonly<Record<string, unknown>>, isMember?: (id: string) => boolean): string[] {
  const out: string[] = [];
  for (const field of RECORD_PEOPLE[kind]) {
    const v = record[field];
    if (typeof v !== "string") continue;
    const p = personProblem(field, v, isMember);
    if (p) out.push(p);
  }
  return out;
}

/** Only the membership half: who in this record is not on the trip, for a value whose shape the schema already judged. */
export function recordMembershipProblems(kind: RecordKind, record: Readonly<Record<string, unknown>>, isMember: (id: string) => boolean): string[] {
  const out: string[] = [];
  for (const field of RECORD_PEOPLE[kind]) {
    const v = record[field];
    if (typeof v !== "string" || personShapeProblem(field, v)) continue;
    const p = notOnTrip(field, v, isMember);
    if (p) out.push(p);
  }
  return out;
}

/** The person-field problems of a day's front matter: each stop's `group`. Keyed by the stop's place in the list so a sentence can say which. */
export function dayPeopleProblems(stops: unknown, isMember?: (id: string) => boolean, membershipOnly = false): string[] {
  if (!Array.isArray(stops)) return [];
  const out: string[] = [];
  stops.forEach((s, i) => {
    const g = (s as { group?: unknown } | null)?.group;
    if (typeof g !== "string") return;
    const p = membershipOnly ? (personShapeProblem("group", g) || !isMember ? undefined : notOnTrip("group", g, isMember)) : personProblem("group", g, isMember);
    if (p) out.push(`stops.${i}.${p}`);
  });
  return out;
}

// ---------- names ----------

/** The name an id is shown under, or undefined when the roster has no such person. A placeholder knows its own name. */
export type NameLookup = (id: string) => string | undefined;

/** One token as it is shown: its name, a placeholder's own name, else `unknown` (never the raw id). */
export function nameForToken(token: string, lookup: NameLookup, unknown: string): string {
  if (isGhostId(token)) return token.slice(GHOST_PREFIX.length) || unknown;
  return lookup(token) ?? unknown;
}

/**
 * The people a value names, as the names to show: a reserved word is left out, a person is their name now, an id nobody knows is `unknown`.
 * (A reserved word is not a name: the caller says what `all`, `group` or `triage` mean in its own words.)
 */
export function namesOf(value: string | null | undefined, field: PersonField, lookup: NameLookup, unknown: string): string[] {
  return peopleIn(value, field).map((t) => nameForToken(t, lookup, unknown));
}

/**
 * A value as the comma-separated text the app's name-based screens and the followers' file have always read (`"all"`, `"Blair"`, `"Blair, Casey"`).
 * A reserved word stays a word.
 */
export function nameText(value: string | null | undefined, field: PersonField, lookup: NameLookup, unknown: string): string {
  const v = (value ?? "").trim();
  if (v === "") return "";
  if (isWord(v, field)) return v;
  return namesOf(v, field, lookup, unknown).join(", ");
}

/** The ids a value names, reserved words and placeholders included, as the comma-separated list trip data keeps for a booking (`"id, id"` or `"all"`). */
export const asBookingList = (value: string | null | undefined): string => parsePeople(value).join(", ");
