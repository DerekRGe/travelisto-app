/**
 * What each edit screen asks for (roadmap 3.3): ONE declarative description per kind of plan item. The forms, their validation
 * messages and the tests all read it, so a form cannot quietly miss a column.
 *
 * The description says what the schema cannot: the order of the fields, which control shows each, and what is tucked under
 * "More". What the schema already says it does not repeat: whether a field is required, and the choices of an enum, are read from
 * the schema in src/shared/schema.ts (`describe`). `plan-fields.test.ts` fails when a schema gains or loses a field that the
 * description does not match, so adding a column means adding it here, and its words in the catalogs (src/i18n/*\/planEdit.ts).
 *

 * Relative imports on purpose: the Worker's tests read this file too (worker/plan/draft-stamps.test.ts), and the Worker's TypeScript
 * program has no `@/` alias.
 *
 * Words: the label of field `x` is `t.planFields.x` with a capital (`formFieldLabel` in lib/plan-field-label.ts; `t.planEdit.fields` holds
 * only what a form says differently) and its help, when it has one, `t.planEdit.help.x`; the label of a
 * choice is `t.planEdit.options[value]`, else the value as it is written.
 */
import { ITEM_COLLECTIONS, type ItemCollection } from "../shared/plan/source";
import {
  PrepTopic,
  BudgetRow,
  ChangesetFrontMatter,
  DayFrontMatter,
  DayStop,
  Destination,
  Experience,
  Hotel,
  ImageRow,
  Place,
  PrepTask,
  PrepTip,
  Restaurant,
  Shop,
  TransportLeg,
} from "../shared/schema";

/** How a field is asked for. */
export type Control =
  | "text"
  | "longtext"
  | "date"
  | "time"
  | "number"
  | "select"
  | "url"
  /** One step per line; stored as "a | b | c". */
  | "steps"
  /** Item ids, separated by spaces. */
  | "idlist"
  /** One person, from the trip's members: stored as their account id (or the planner, `triage`). */
  | "person"
  /** "all", or some of the members, stored as account ids joined with "+" (a stop's group has no "all"). */
  | "people"
  /** Prepare's `who`: all, group, or some members, stored as account ids joined with "+". */
  | "who"
  /** One item of the plan, chosen by name. */
  | "itemref"
  /** A day's city: a destination, chosen by name, or "transit". */
  | "city"
  /** Several items of the plan, chosen by name (a block's places). */
  | "itemrefs"
  /** A list of lines (a page's three "in 30 seconds" bullets, a change set's ids). */
  | "lines"
  | "boolean"
  /** A day's stops: their own editor. */
  | "stops"
  /** A change set's options: their own editor. */
  | "options"
  /** Structured front matter the form keeps as it is, not edited here (a change set's `changes` and `look`, roadmap 5.8). */
  | "kept"
  /** The status: shown with its own buttons (Choose, Shortlist, Reject), not as a free choice. */
  | "status"
  /** The catalogue's entry for this place (roadmap 3.5): only when the schema has the field. */
  | "catalog";

export interface FieldSpec {
  key: string;
  control?: Control;
  /** Under "More" rather than up front. */
  more?: true;
  /** Not asked for in a form: bookkeeping the app or the assistant writes, or a value nothing shows. What a row holds stays as it is. */
  hidden?: true;
  /** May be saved empty although the schema wants the key: the form does not ask for it, and an empty one is stored as "". */
  blank?: true;
  /** For `itemref`: the kinds of item it may name. */
  refs?: readonly ItemCollection[];
}

export interface Field extends FieldSpec {
  control: Control;
  /** The schema does not accept the field left out. */
  required: boolean;
  /** The schema's choices, when it is an enum. */
  options?: readonly string[];
  /** Does the schema take this text? Missing where a form's text is not what is stored (lists), or there is no schema. */
  accepts?: (text: string) => boolean;
}

// ---------- reading the schema ----------

interface ZodLike {
  def: { type: string; out?: ZodLike; innerType?: ZodLike; element?: ZodLike };
  shape?: Record<string, ZodLike>;
  options?: readonly string[];
  safeParse(v: unknown): { success: boolean };
}

/** The type under `preprocess`, `optional` and `default`. */
function unwrap(s: ZodLike): ZodLike {
  let cur = s;
  for (let i = 0; i < 10; i++) {
    if (cur.def.type === "pipe" && cur.def.out) cur = cur.def.out;
    else if (cur.def.innerType) cur = cur.def.innerType;
    else break;
  }
  return cur;
}

/** The keys of an object schema (or of the objects of an array field) with the schema of each. */
export function schemaShape(schema: unknown): Record<string, ZodLike> {
  let s = unwrap(schema as ZodLike);
  if (s.def.type === "array" && s.def.element) s = unwrap(s.def.element);
  return s.shape ?? {};
}

const optionsOf = (s: ZodLike): readonly string[] | undefined => {
  const u = unwrap(s);
  return u.def.type === "enum" ? u.options : undefined;
};
/** Does the schema refuse the field left out? An empty form field is left out. */
const isRequired = (s: ZodLike): boolean => !s.safeParse(undefined).success;

// ---------- what each key is ----------

const DATES = new Set(["decided_on", "ballot_closes", "added_on", "arrive", "depart", "date", "book_by", "booking_opens", "check_in", "check_out", "arrive_date", "on_sale", "opens", "due", "checked", "checked_on", "accepted_on", "about_date"]);
const TIMES = new Set(["start_time", "depart_time", "arrive_time", "time", "end"]);
const NUMBERS = new Set(["lat", "lng", "from_lat", "from_lng", "to_lat", "to_lng", "order", "nights", "minutes", "est_local", "est_usd", "actual_local", "actual_usd"]);
const LONG = new Set(["reason", "notes", "pros", "cons", "dishes", "summary", "weather_note", "what", "why", "dietary_notes", "evidence", "phrase", "body", "travel", "heights_note", "modifications", "weather"]);
const URLS = new Set(["source_url", "booking_url", "url", "michelin_url", "link", "license_url"]);

/** The control a key gets unless the schema says it is a choice. */
function controlOf(key: string, options: readonly string[] | undefined): Control {
  if (key === "status" && options?.includes("rejected")) return "status";
  if (key === "catalog_id") return "catalog";
  if (key === "travelers") return "people";
  if (key === "who") return "who";
  if (key === "steps") return "steps";
  if (key === "aliases") return "idlist";
  if (options) return "select";
  if (DATES.has(key)) return "date";
  if (TIMES.has(key)) return "time";
  if (NUMBERS.has(key)) return "number";
  if (URLS.has(key)) return "url";
  if (LONG.has(key)) return "longtext";
  return "text";
}

const f = (key: string, more?: true, extra: Partial<FieldSpec> = {}): FieldSpec => ({ key, ...(more ? { more } : {}), ...extra });

/** What a decision-tracked row has in common (schema.ts `tracked`). */
const hide = (key: string, extra: Partial<FieldSpec> = {}): FieldSpec => f(key, true, { hidden: true, ...extra });
const TRACKED = [f("id"), f("status"), hide("decided_on"), f("reason", true), hide("source"), hide("suggested_by", { control: "person" }), f("ballot", true), f("ballot_closes", true)];
const ORIGIN = [hide("added_on"), f("source_type", true), f("source_url", true)];
const GEO = [f("lat"), f("lng"), f("name_local", true), f("address_local", true), f("catalog_id", true)];

// ---------- the kinds ----------

export type CollectionId =
  | "destinations"
  | "hotels"
  | "restaurants"
  | "shopping"
  | "experiences"
  | "transport"
  | "places"
  | "prep-tasks"
  | "prep-tips"
  | "budget"
  | "days"
  | "pages"
  | "changesets"
  | "images"
  | "aliases"
  | "retired-facts"
  | "notes";

export type Shape = "item" | "table" | "budget" | "day" | "page" | "changeset" | "note";

export interface Collection {
  id: CollectionId;
  shape: Shape;
  /** The part of the plan source it is in, and for items the collection. */
  item?: ItemCollection;
  /** The schema its rows pass (the one the write route checks). */
  schema?: unknown;
  /** Fields in the order a form shows them. */
  fields: FieldSpec[];
  /** The write routes' name for it (`/api/plan/<api>/…`). */
  api: string;
  /** Its rows have a status: they are rejected with a reason, never deleted. */
  tracked: boolean;
  /** Only the trip's owner edits it. */
  ownerOnly?: true;
  /** Only the rows that are there: no add, no delete (photos: no upload here). */
  editOnly?: true;
}

const itemCollection = (id: ItemCollection, schema: unknown, fields: FieldSpec[], tracked = true): Collection => ({ id, shape: "item", item: id, schema, fields, api: "items", tracked });

/** Can a row of it be deleted from the edit screens (the write routes' `DELETE`)? A row with a status is rejected instead; places are the exception (a place may still be deleted, but a retired one is rejected). */
export const deletable = (c: Collection): boolean => !c.editOnly && (!c.tracked || c.item === "places");

export const COLLECTIONS: Collection[] = [
  itemCollection("destinations", Destination, [...TRACKED, f("name_en"), f("name_local", undefined, { blank: true }), f("lat"), f("lng"), f("catalog_id", true), f("order", true), f("arrive", true), f("depart", true), f("nights", true), f("day_trip_from", true, { control: "itemref", refs: ["destinations"] }), f("weather_note", true), f("summary", true)]),
  itemCollection("hotels", Hotel, [
    ...TRACKED,
    f("name_en"),
    f("city", undefined, { control: "city" }),
    f("check_in"),
    f("check_out"),
    ...GEO,
    hide("category"),
    f("tag", true),
    f("area", true),
    f("metro", true),
    f("room_type", true),
    f("beds", true),
    f("max_occ", true),
    f("occ_verified", true),
    f("est_local_night", true),
    hide("rating"),
    hide("smoking"),
    hide("heights_note"),
    f("pros", true),
    f("cons", true),
    f("source_url", true),
    f("booking_url", true),
  ]),
  itemCollection("restaurants", Restaurant, [...TRACKED, f("name_en"), f("city", undefined, { control: "city" }), f("tier"), f("meal"), f("date"), f("cuisine"), f("dishes"), f("price_local_pp"), f("needs_booking"), f("book_by"), ...GEO, f("dietary_notes", true), f("url", true), f("michelin_url", true), f("notes", true), f("duration", true), ...ORIGIN]),
  itemCollection("shopping", Shop, [...TRACKED, f("name_en"), f("city", undefined, { control: "city" }), f("kind"), f("what"), f("hours"), f("date"), f("metro", true), ...GEO, f("url", true), f("notes", true), ...ORIGIN]),
  itemCollection("experiences", Experience, [...TRACKED, f("name_en"), f("city", undefined, { control: "city" }), f("kind"), f("date"), f("start_time"), f("duration"), f("provider"), f("price_local_pp"), f("needs_booking"), f("book_by"), f("booking_opens", true), ...GEO, f("heights_note", true), f("url", true), f("notes", true), ...ORIGIN]),
  itemCollection("transport", TransportLeg, [
    ...TRACKED,
    f("kind"),
    f("travelers"),
    f("date"),
    f("from_city"),
    f("to_city"),
    f("from_place"),
    f("to_place"),
    f("depart_time"),
    f("arrive_time"),
    f("arrive_date"),
    f("number"),
    f("segments", true),
    f("duration", true),
    f("class", true),
    f("price_local_pp", true),
    f("on_sale", true),
    f("part_of", true, { control: "itemref", refs: ["transport"] }),
    f("from_lat", true),
    f("from_lng", true),
    f("to_lat", true),
    f("to_lng", true),
    f("catalog_id", true),
    f("notes", true),
  ]),
  itemCollection("places", Place, [f("id"), f("status"), hide("decided_on"), f("reason", true), f("name_en"), f("city", undefined, { control: "city" }), f("kind"), f("lat"), f("lng"), f("name_local", true), f("address_local", true), f("catalog_id", true), f("notes", true), f("private", true)]),
  {
    id: "prep-tasks",
    shape: "table",
    schema: PrepTask,
    api: "prep-tasks",
    tracked: true,
    fields: [f("id"), f("title"), f("topic"), f("status"), hide("decided_on"), f("reason", true), f("who"), f("opens"), f("due"), f("minutes"), f("why"), f("steps"), f("link", true), f("items", true, { control: "idlist" }), f("aliases", true), hide("source"), f("checked", true)],
  },
  {
    id: "prep-tips",
    shape: "table",
    schema: PrepTip,
    api: "prep-tips",
    tracked: true,
    fields: [f("id"), f("title"), f("topic"), f("kind"), f("status"), hide("decided_on"), f("reason", true), f("body"), f("phrase"), f("steps"), f("source_type"), f("source_url"), f("checked", true), hide("added_by", { control: "person" }), hide("added_on"), hide("backlog_id")],
  },
  {
    id: "budget",
    shape: "budget",
    schema: BudgetRow,
    api: "budget",
    tracked: false,
    fields: [f("category"), f("item"), f("city", undefined, { control: "city" }), f("date"), f("est_local"), hide("est_usd"), f("actual_local"), hide("actual_usd"), f("status"), f("item_id", undefined, { control: "itemref", refs: ["hotels", "experiences", "restaurants", "transport", "shopping"] }), f("notes")],
  },
  { id: "days", shape: "day", schema: DayFrontMatter, api: "days", tracked: false, fields: [] },
  { id: "pages", shape: "page", api: "pages", tracked: false, fields: [] },
  { id: "changesets", shape: "changeset", schema: ChangesetFrontMatter, api: "changesets", tracked: false, fields: [] },
  {
    id: "images",
    shape: "table",
    schema: ImageRow,
    api: "images",
    tracked: false,
    editOnly: true,
    fields: [f("id"), f("permission"), f("evidence"), f("checked_on"), f("kind"), f("credit"), f("creator"), f("title"), f("source_url"), f("license"), f("license_url"), f("modifications"), f("uploaded_by", true), f("file", true)],
  },
  { id: "aliases", shape: "table", api: "aliases", tracked: false, ownerOnly: true, fields: [f("id", undefined, { control: "itemref" }), f("alias")] },
  { id: "retired-facts", shape: "table", api: "retired-facts", tracked: false, ownerOnly: true, fields: [f("pattern"), f("unless"), f("reason"), f("since"), f("allow")] },
  { id: "notes", shape: "note", api: "notes", tracked: false, ownerOnly: true, fields: [] },
];

export const collectionOf = (id: string): Collection | undefined => COLLECTIONS.find((c) => c.id === id);


// ---------- the parts that are not one flat row ----------

/** A day's own fields. Its stops are edited by their own editor. */
export const DAY_FIELDS: FieldSpec[] = [
  f("date"),
  f("title"),
  f("city", undefined, { control: "city" }),
  f("status", true),
  f("summary", true),
  f("overnight", true, { control: "itemref", refs: ["hotels"] }),
  f("hero", true, { control: "itemref", refs: [...ITEM_COLLECTIONS] }),
  hide("weather"),
  f("stops", undefined, { control: "stops" }),
];

/** One stop of a day. `ref` is the item it is about; `refs` the places of a block. */
export const STOP_FIELDS: FieldSpec[] = [
  hide("id"),
  f("time"),
  f("end"),
  f("title"),
  f("kind"),
  f("ref", undefined, { control: "itemref", refs: ITEM_COLLECTIONS }),
  f("refs", true, { control: "itemrefs", refs: ITEM_COLLECTIONS }),
  f("travel", true),
  f("travel_ref", true, { control: "itemref", refs: ["transport"] }),
  f("group", true, { control: "people" }),
  f("label", true),
  f("notes", true),
  f("link", true),
  f("optional", true, { control: "boolean" }),
];

export const CHANGESET_FIELDS: FieldSpec[] = [
  f("id"),
  f("title"),
  f("proposed_by", true, { control: "person" }),
  f("date"),
  f("affects", undefined, { control: "lines" }),
  f("backlog_ids", true, { control: "lines" }),
  hide("published"),
  f("closes", true),
  f("about_date", true),
  hide("accepted_on"),
  hide("chosen"),
  f("options", true, { control: "options" }),
  f("decider", true),
  f("changes", true, { control: "kept" }),
  f("look", true, { control: "kept" }),
  f("icon", true, { control: "kept" }),
];
export const OPTION_FIELDS: FieldSpec[] = [f("id"), f("title"), f("summary"), f("affects", undefined, { control: "lines" })];

/** The front matter the builder reads of a page (worker/plan/collections.ts `PageData`). */
export const PAGE_FIELDS: FieldSpec[] = [f("title"), f("section"), f("group"), f("order"), f("icon", true), f("summary", true), f("topic", true), f("tldr", true, { control: "lines" })];
/** The choices of a page's `section` (the same as schema.ts `Section`). */
export const PAGE_SECTIONS = ["trip", "explore", "prepare", "collaborate"] as const;

// ---------- the description, whole ----------

/**
 * The fields of a spec list as a form shows them: the schema's word on required and on choices added to the layout. A field the
 * schema does not have is left out (only `catalog_id` is allowed to be missing: it waits for the catalogue, roadmap 3.5). With no
 * schema (a page's front matter has none in schema.ts) every field stays and `extraOptions` gives the choices.
 */
export function describe(specs: readonly FieldSpec[], schema?: unknown, extraOptions: Record<string, readonly string[]> = {}): Field[] {
  const shape = schema === undefined ? null : schemaShape(schema);
  return specs
    .filter((s) => !shape || s.key in shape)
    .map((s) => {
      const own = shape?.[s.key];
      const options = (own ? optionsOf(own) : undefined) ?? extraOptions[s.key];
      return { ...s, control: s.control ?? controlOf(s.key, options), required: own ? isRequired(own) && !s.blank : false, ...(options ? { options } : {}), ...(own ? { accepts: (text: string) => own.safeParse(text).success } : {}) };
    });
}

/** The fields of a collection's rows. */
export const fieldsOf = (c: Collection): Field[] => describe(c.fields, c.schema);

/** A page's front matter and a day's fields, as forms show them. */
export const pageFields = (): Field[] => describe(PAGE_FIELDS, undefined, { section: PAGE_SECTIONS, topic: PrepTopic.options });
export const dayFields = (): Field[] => describe(DAY_FIELDS, DayFrontMatter);
export const stopFields = (): Field[] => describe(STOP_FIELDS, DayStop);
export const changesetFields = (): Field[] => describe(CHANGESET_FIELDS, ChangesetFrontMatter);
export const optionFields = (): Field[] => describe(OPTION_FIELDS, ChangesetFrontMatter.shape.options);

/** The keys a description names that the schema does not have (the catalogue's `catalog_id` is allowed to be missing: it waits for 3.5). */
export function missingFromSchema(specs: readonly FieldSpec[], schema: unknown): string[] {
  const shape = schemaShape(schema);
  return specs.map((s) => s.key).filter((k) => !(k in shape) && k !== "catalog_id");
}

/** The keys the schema has that the description does not name: a column no form would show. */
export function notInDescription(specs: readonly FieldSpec[], schema: unknown): string[] {
  const named = new Set(specs.map((s) => s.key));
  return Object.keys(schemaShape(schema)).filter((k) => !named.has(k));
}

