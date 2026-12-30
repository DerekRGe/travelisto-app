/**
 * What each plan table accepts from a write (roadmap 3.2): the shared schemas in src/shared/schema.ts are the one validator, so a
 * person in the app, a script and Claude Code all pass the same door. Pure: no database, no request. `routes.ts` reads a request,
 * `write.ts` stores what passes.
 *
 * A row is a `View`: the record as it is stored (the source form of a CSV record or a markdown file's front matter), plus the
 * markdown body or the kind where the table has one. The checks a row can pass alone are made here (its schema, its keys, its id);
 * the checks across rows (a stop that names an id, a chosen thing that needs a booking) are the build's, run by `check` and `publish`.
 */
import { z } from "zod";
import { routeFor } from "../../src/shared/plan/build";
import { pinStops } from "../../src/shared/stops";
import { PUBLISHED_DIRS, toRegExp } from "../../src/shared/plan/date-checks";
import { ASSISTANT, dayPeopleProblems, notOnTrip, type RecordKind, recordMembershipProblems } from "../../src/shared/plan/people";
import { type PhotoRule, photoRuleProblems } from "../../src/shared/photo-rule";
import { ITEM_KIND } from "../../src/shared/plan/source";
import {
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
  PrepTopic,
  Restaurant,
  Shop,
  TransportLeg,
} from "../../src/shared/schema";

export type Json = Record<string, unknown>;

/** A stored row as the routes show it, log it and compare it. `data` is the source record; `kind` and `body` where the table has them. */
export interface View {
  kind?: string;
  data?: Json;
  body?: string;
  /** Pages only: the day the page last changed. */
  updated?: string;
  /** Change sets only: the file name that sets their order. */
  name?: string;
}

/** What a write request carries. Which parts a table takes is said by its `check`. */
export interface Input {
  kind?: string;
  data?: Json;
  body?: string;
  updated?: string;
}

export type Check = { ok: true; view: View } | { ok: false; problems: string[] };

export interface Coll {
  /** The URL segment, and what an error calls the collection. */
  name: string;
  table: string;
  /** The primary key's columns, in the order of the URL's key parts (a budget row's key is its own counter). */
  keys: readonly string[];
  /** Columns written beside the key, `data` and the stamps. */
  columns: readonly ("kind" | "status" | "body" | "updated" | "name")[];
  /** Columns a row keeps from its first write (an item's kind). */
  fixed?: readonly string[];
  /** Rows have a place in their collection. `scope` narrows it (an item's place is among its kind). */
  ordered?: { scope?: "kind" };
  /** Rows with a `status` are never deleted: a decided-against option is written `rejected` with a reason. Items are tracked but for a place (`isTracked`). */
  tracked: boolean;
  /** The URL names the row: its parts, or null when the key is not well formed. */
  keyParts(raw: string[]): string[] | null;
  /** `isMember`: knows every id of the trip's roster; with it a person field is checked against the roster too (roadmap 3.11). Left out: the shape only. */
  check(keys: string[], input: Input, existing: View | null, isMember?: IsMember, write?: WriteContext): Check;
}

/** Whether an id is someone on this trip (a member, or a person who left): what the plan's person fields may name. */
export type IsMember = (id: string) => boolean;

/** Who writes, and the deployment's photo rule (src/shared/photo-rule.ts): what a photo's record is checked against at the door. Left out: the shape only. */
export interface WriteContext {
  /** An account id, or `triage`. */
  by: string;
  photoRule: PhotoRule;
}

// ---------- shared pieces ----------

const fail = (...problems: string[]): Check => ({ ok: false, problems });
const issues = (e: z.ZodError) => e.issues.map((i) => `${i.path.join(".") || "record"}: ${i.message}`);
const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const shapeOf = (schema: z.ZodType): Record<string, unknown> => (schema as unknown as { shape?: Record<string, unknown> }).shape ?? {};

/** Columns that moved to the app's database: the folder build says so too (src/shared/plan/build.ts MOVED_TO_APP). */
const MOVED = ["confirmation_ref", "quoted_local", "quoted_on"];

/** Keys a record has that a schema does not know: zod would drop them silently, so the door refuses them (the folder build's unknown-column check, at the door). */
function unknownKeys(schema: z.ZodType, record: Json, prefix = ""): string[] {
  const shape = shapeOf(schema);
  return Object.keys(record)
    .filter((k) => !(k in shape))
    .map((k) => `${prefix}${k}: ${MOVED.includes(k) ? "has moved to the app's own records and is not part of the plan" : "isn't in the schema (src/shared/schema.ts)"}`);
}

/** A CSV record is text, field by field: the source form the folder reader and the importer write. A finite JSON number is accepted and written as the text a CSV would hold ("-37.8"); anything else that is not text is refused. */
function textRecord(data: Json | undefined): { ok: true; record: Record<string, string> } | { ok: false; problems: string[] } {
  if (!isRecord(data)) return { ok: false, problems: ["data: an object of fields is required"] };
  const record: Record<string, string> = {};
  const problems: string[] = [];
  for (const [k, v] of Object.entries(data)) {
    if (typeof v === "string") record[k] = v;
    else if (typeof v === "number" && Number.isFinite(v)) record[k] = String(v);
    else problems.push(`${k}: must be text or a finite number, as in the CSV (write "12" or 12)`);
  }
  return problems.length ? { ok: false, problems } : { ok: true, record };
}

/** A CSV-shaped row: text fields only, no key the schema lacks, the schema's own checks, and the key in the URL is the row's own id. */
function csvRow(schema: z.ZodType, keyField: string, key: string, input: Input, extra: Pick<View, "kind"> = {}, people?: { kind: RecordKind; isMember?: IsMember }): Check {
  const rec = textRecord(input.data);
  if (!rec.ok) return { ok: false, problems: rec.problems };
  const problems = unknownKeys(schema, rec.record);
  const parsed = schema.safeParse(rec.record);
  if (!parsed.success) problems.push(...issues(parsed.error));
  // Who is on the trip is the roster's to say: the shape is the schema's (above).
  if (people?.isMember) problems.push(...recordMembershipProblems(people.kind, rec.record, people.isMember));
  if ((rec.record[keyField] ?? "").trim() !== key) problems.push(`${keyField}: must be "${key}", the one in the address`);
  return problems.length ? { ok: false, problems } : { ok: true, view: { ...extra, data: rec.record } };
}

/** Markdown text a person writes: bounded, so one row cannot outgrow what a build holds. */
const MAX_BODY = 200_000;
function bodyOf(input: Input): { ok: true; body: string } | { ok: false; problems: string[] } {
  if (input.body === undefined) return { ok: true, body: "" };
  if (input.body.length > MAX_BODY) return { ok: false, problems: [`body: at most ${MAX_BODY} characters`] };
  return { ok: true, body: input.body };
}

const oneKey = (raw: string[]) => (raw.length === 1 && raw[0] ? [raw[0]] : null);

// ---------- the seven item kinds ----------

export const ITEM_SCHEMA: Record<string, z.ZodType> = { destination: Destination, hotel: Hotel, restaurant: Restaurant, shop: Shop, experience: Experience, transport: TransportLeg, place: Place };
const ITEM_KINDS = Object.values(ITEM_KIND);

export const items: Coll = {
  name: "items",
  table: "plan_items",
  keys: ["id"],
  columns: ["kind", "status"],
  fixed: ["kind"],
  ordered: { scope: "kind" },
  tracked: true, // refined per row below: a place can be deleted
  keyParts: oneKey,
  check(keys, input, existing, isMember) {
    const kind = input.kind ?? existing?.kind;
    if (!kind || !(kind in ITEM_SCHEMA)) return fail(`kind: one of ${ITEM_KINDS.join(", ")}`);
    if (existing?.kind && existing.kind !== kind) return fail(`kind: an item's kind cannot change (${keys[0]} is a ${existing.kind}); write a new item and reject this one`);
    return csvRow(ITEM_SCHEMA[kind], "id", keys[0], input, { kind }, { kind: kind === "transport" ? "transport" : "item", isMember });
  },
};

// ---------- prepare ----------

export const prepTasks: Coll = {
  name: "prep-tasks",
  table: "plan_prep_tasks",
  keys: ["id"],
  columns: ["status"],
  ordered: {},
  tracked: true,
  keyParts: oneKey,
  check: (keys, input, _existing, isMember) => csvRow(PrepTask, "id", keys[0], input, {}, { kind: "prepTask", isMember }),
};

export const prepTips: Coll = {
  name: "prep-tips",
  table: "plan_prep_tips",
  keys: ["id"],
  columns: ["status"],
  ordered: {},
  tracked: true,
  keyParts: oneKey,
  check: (keys, input, _existing, isMember) => csvRow(PrepTip, "id", keys[0], input, {}, { kind: "prepTip", isMember }),
};

// ---------- the plan's smaller tables ----------

export const images: Coll = {
  name: "images",
  table: "plan_images",
  keys: ["item_id"],
  columns: [],
  ordered: {},
  tracked: false,
  keyParts: oneKey,
  check(keys, input, existing, isMember, write) {
    const checked = csvRow(ImageRow, "id", keys[0], input);
    if (!checked.ok || !write) return checked;
    const next = checked.view.data as Record<string, string>;
    const stored = (existing?.data ?? null) as Record<string, string> | null;
    // A new photo, or a new basis for one, follows the deployment's setting; a stored record keeps showing and can be corrected.
    const problems = photoRuleProblems(next, write.photoRule, stored);
    const kept = !!stored && stored.file === next.file && stored.permission === next.permission && stored.uploaded_by === next.uploaded_by;
    if (next.permission === "uploaded" && !kept) {
      // An upload is recorded as its uploader's: a person names themselves. The routine may copy a stored upload to another item (images share).
      const from = write.by === ASSISTANT ? undefined : write.by;
      if (from && next.uploaded_by !== from) problems.push("uploaded_by: a photo you upload is recorded as yours (your account id)");
      else if (isMember && next.uploaded_by && !isMember(next.uploaded_by)) problems.push(`uploaded_by: "${next.uploaded_by}" is not on this trip`);
    }
    return problems.length ? fail(...problems) : checked;
  },
};

/** A budget row has no key of its own: the URL carries its counter. */
export const budget: Coll = {
  name: "budget",
  table: "plan_budget_rows",
  keys: ["id"],
  columns: [],
  ordered: {},
  tracked: false,
  keyParts: (raw) => (raw.length === 1 && /^\d+$/.test(raw[0]) ? [raw[0]] : null),
  check(_keys, input) {
    const rec = textRecord(input.data);
    if (!rec.ok) return { ok: false, problems: rec.problems };
    const problems = unknownKeys(BudgetRow, rec.record);
    const parsed = BudgetRow.safeParse(Object.fromEntries(Object.entries(rec.record).map(([k, v]) => [k, v.trim()])));
    if (!parsed.success) problems.push(...issues(parsed.error));
    return problems.length ? { ok: false, problems } : { ok: true, view: { data: rec.record } };
  },
};

export const Alias = z.object({ id: z.string().min(1), alias: z.string().min(1) });
export const aliases: Coll = {
  name: "aliases",
  table: "plan_aliases",
  keys: ["item_id", "alias"],
  columns: [],
  ordered: {},
  tracked: false,
  keyParts: (raw) => (raw.length === 2 && raw[0] && raw[1] ? raw : null),
  check(keys, input) {
    const rec = textRecord(input.data);
    if (!rec.ok) return { ok: false, problems: rec.problems };
    const problems = unknownKeys(Alias, rec.record);
    const parsed = Alias.safeParse(rec.record);
    if (!parsed.success) problems.push(...issues(parsed.error));
    if ((rec.record.id ?? "").trim() !== keys[0]) problems.push(`id: must be "${keys[0]}", the one in the address`);
    if ((rec.record.alias ?? "").trim() !== keys[1]) problems.push(`alias: must be "${keys[1]}", the one in the address`);
    return problems.length ? { ok: false, problems } : { ok: true, view: { data: rec.record } };
  },
};

export const RetiredFact = z.object({ pattern: z.string().min(1), unless: z.string().optional(), reason: z.string().min(1), since: z.string().optional(), allow: z.string().optional() });
export const retiredFacts: Coll = {
  name: "retired-facts",
  table: "plan_retired_facts",
  keys: ["pattern"],
  columns: [],
  ordered: {},
  tracked: false,
  keyParts: oneKey,
  check(keys, input) {
    const rec = textRecord(input.data);
    if (!rec.ok) return { ok: false, problems: rec.problems };
    const problems = unknownKeys(RetiredFact, rec.record);
    const parsed = RetiredFact.safeParse(rec.record);
    if (!parsed.success) problems.push(...issues(parsed.error));
    if ((rec.record.pattern ?? "").trim() !== keys[0]) problems.push(`pattern: must be "${keys[0]}", the one in the address`);
    for (const f of ["pattern", "unless"] as const)
      if (rec.record[f])
        try {
          toRegExp(rec.record[f]);
        } catch (e) {
          problems.push(`${f}: not a pattern: ${(e as Error).message}`);
        }
    return problems.length ? { ok: false, problems } : { ok: true, view: { data: rec.record } };
  },
};

// ---------- days and change sets: front matter and markdown ----------

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Nested records the front-matter schema would silently trim: a day's stops and a change set's options. */
function nestedKeys(schema: z.ZodType, list: unknown, where: string): string[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry, i) => (isRecord(entry) ? unknownKeys(schema, entry, `${where}.${i}.`) : []));
}

export const days: Coll = {
  name: "days",
  table: "plan_days",
  keys: ["date"],
  columns: ["body"],
  tracked: false,
  keyParts: (raw) => (raw.length === 1 && DATE.test(raw[0]) ? [raw[0]] : null),
  check(keys, input, existing, isMember) {
    if (!isRecord(input.data)) return fail("data: the day's front matter is required");
    const body = bodyOf(input);
    if (!body.ok) return { ok: false, problems: body.problems };
    const problems = [...unknownKeys(DayFrontMatter, input.data), ...nestedKeys(DayStop, input.data.stops, "stops")];
    if (isMember) problems.push(...dayPeopleProblems(input.data.stops, isMember, true));
    const parsed = DayFrontMatter.safeParse(input.data);
    if (!parsed.success) problems.push(...issues(parsed.error));
    if (input.data.date !== keys[0]) problems.push(`date: must be "${keys[0]}", the day in the address`);
    return problems.length ? { ok: false, problems } : { ok: true, view: { data: pinned(keys[0], existing?.data, input.data), body: body.body } };
  },
};

/** The day as it is stored: each stop keeps the key it had, so what people marked and changed on it stays with it. */
function pinned(date: string, before: Record<string, unknown> | undefined, data: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(before?.stops) || !Array.isArray(data.stops)) return data;
  return { ...data, stops: pinStops(date, before.stops.filter(isRecord), data.stops.filter(isRecord)) };
}

const OPTION_KEYS = z.object({ id: z.string(), title: z.string(), summary: z.string().optional(), affects: z.array(z.string()).optional() });
export const changesets: Coll = {
  name: "changesets",
  table: "plan_changesets",
  keys: ["id"],
  columns: ["name", "body"],
  tracked: false,
  keyParts: oneKey,
  check(keys, input, existing, isMember) {
    if (!isRecord(input.data)) return fail("data: the change set's front matter is required");
    const body = bodyOf(input);
    if (!body.ok) return { ok: false, problems: body.problems };
    const problems = [...unknownKeys(ChangesetFrontMatter, input.data), ...nestedKeys(OPTION_KEYS, input.data.options, "options")];
    const parsed = ChangesetFrontMatter.safeParse(input.data);
    if (!parsed.success) problems.push(...issues(parsed.error));
    if (isMember && typeof input.data.proposed_by === "string") {
      const who = notOnTrip("proposed_by", input.data.proposed_by, isMember);
      if (who) problems.push(who);
    }
    if (input.data.id !== keys[0]) problems.push(`id: must be "${keys[0]}", the one in the address`);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/.test(keys[0])) problems.push("id: letters, digits, dots, dashes and underscores only");
    return problems.length ? { ok: false, problems } : { ok: true, view: { data: input.data, body: body.body, name: existing?.name ?? `${keys[0]}.md` } };
  },
};

// ---------- pages and notes ----------

/** The front matter the builder reads of a page (src/shared/plan/build.ts): anything else would be ignored, so it is refused. */
export const PageData = z.object({
  title: z.string().min(1).optional(),
  section: z.enum(["trip", "explore", "prepare", "collaborate"]).optional(),
  group: z.string().min(1).optional(),
  order: z.number().finite().optional(),
  icon: z.string().min(1).optional(),
  summary: z.string().min(1).optional(),
  topic: PrepTopic.optional(),
  tldr: z.array(z.string()).optional(),
});

export const pages: Coll = {
  name: "pages",
  table: "plan_pages",
  keys: ["path"],
  columns: ["body", "updated"],
  tracked: false,
  keyParts: oneKey,
  check(keys, input) {
    const path = keys[0];
    const where = PUBLISHED_DIRS.some((d) => path.startsWith(`${d}/`)) && /^[\w./-]+\.md$/.test(path) && !path.split("/").some((p) => p === ".." || p === "." || p === "");
    if (!where) return fail(`path: a markdown file under ${PUBLISHED_DIRS.join(", ")} (for example trip/overview.md)`);
    if (!routeFor(path)) return fail(`path: the builder has no route for ${path}; put it under a folder it publishes (research/<group>/<name>.md, logistics/, packing/, trip/, bookings/, budget/)`);
    const data = input.data ?? {};
    if (!isRecord(data)) return fail("data: the page's front matter must be an object");
    const body = bodyOf(input);
    if (!body.ok) return { ok: false, problems: body.problems };
    const problems = Object.keys(data)
      .filter((k) => !(k in PageData.shape))
      .map((k) => `${k}: isn't read by the builder (it reads ${Object.keys(PageData.shape).join(", ")})`);
    const parsed = PageData.safeParse(Object.fromEntries(Object.entries(data).filter(([k]) => k in PageData.shape)));
    if (!parsed.success) problems.push(...issues(parsed.error));
    if (problems.length) return { ok: false, problems };
    if (input.updated !== undefined && !DATE.test(input.updated)) return fail("updated: a date, YYYY-MM-DD");
    return { ok: true, view: { data, body: body.body, ...(input.updated ? { updated: input.updated } : {}) } };
  },
};

/** The text files tools read that are not pages: the translation glossary and overrides (src/shared/plan/source.ts NoteFile). */
export const notes: Coll = {
  name: "notes",
  table: "plan_notes",
  keys: ["path"],
  columns: ["body"],
  tracked: false,
  keyParts: oneKey,
  check(keys, input) {
    if (!/^i18n\/[A-Za-z0-9._-]+\.(md|json|txt)$/.test(keys[0])) return fail("path: a note is a .md, .json or .txt file in i18n/ (for example i18n/glossary.es-MX.md)");
    if (input.data !== undefined) return fail("data: a note is text only; send body");
    if (input.body === undefined) return fail("body: the note's text is required");
    const body = bodyOf(input);
    return body.ok ? { ok: true, view: { body: body.body } } : { ok: false, problems: body.problems };
  },
};

/** `status` of a stored item: what the column holds. */
export const statusOf = (data: Json | undefined): string | null => (typeof data?.status === "string" && data.status.trim() ? data.status.trim() : null);

/**
 * Does this row have a status, so that it is rejected instead of deleted? A place added by mistake can still be deleted; a place
 * once rejected (`plan reject`, decided 2026-12-18) is a decision and stays.
 */
export const isTracked = (coll: Coll, view: View | null): boolean => coll.tracked && !(coll === items && view?.kind === "place" && statusOf(view.data) !== "rejected");
