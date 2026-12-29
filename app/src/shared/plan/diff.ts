/**
 * The change log's field-level diff (roadmap 3.4): what a line of `plan_changes` (the row before and after, as JSON) changed, as data a
 * screen can put in words. Pure: the Worker computes it (worker/plan/history.ts) so the app never receives a page's whole text, and so
 * the same rules apply to every reader.
 *
 *   diffChange("plan_items", "rest-fish-shack", "change", before, after)
 *   // { kind: "row", itemKind: "restaurant", label: "Fish Shack", fields: [{ field: "name_en", op: "changed", from: "A", to: "B" }] }
 *
 * Rules: a value that is long (over LONG characters, or a page body) is reported as changed with both lengths, never as text; a day's
 * stops are compared apart from its other fields, by a stable identity (the stop's `ref`, else its title; a repeat gets its number),
 * so a stop that only moved is "moved", not removed and added; a whole-plan replacement (an import, a restore, a reset) is one line with
 * the counts of each part; an order change is how many places moved. `updated` (the day a page last changed) is a consequence of a
 * change, not a change.
 */

import { type NameLookup, nameText, type PersonField } from "./people";

/** A string longer than this (or with a line break) is not shown: only its length. */
export const LONG = 160;

export interface FieldDiff {
  field: string;
  op: "added" | "removed" | "changed";
  /** The old and new value as short text. Absent for the side that does not exist, and for a long value. */
  from?: string;
  to?: string;
  /** A long value: only how long it was and is. */
  long?: { from: number; to: number };
}

export interface StopDiff {
  op: "added" | "removed" | "moved" | "changed";
  title: string;
  ref?: string;
  /** Where the stop was and is (1-based), for moved. */
  from?: number;
  to?: number;
  fields?: FieldDiff[];
}

export type ChangeDiff =
  | { kind: "counts"; parts: { part: string; from: number; to: number }[] }
  | { kind: "order"; collection: string; moved: number }
  | { kind: "row"; itemKind?: string; label?: string; fields: FieldDiff[]; stops?: StopDiff[] };

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);

/** A JSON text that is the same for the same value whatever order its keys were written in. */
export function canonicalJson(v: unknown): string {
  const sort = (x: unknown): unknown =>
    Array.isArray(x) ? x.map(sort) : isObject(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, y]) => [k, sort(y)])) : x;
  return JSON.stringify(sort(v));
}

const parse = (text: string | null): unknown => {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** A value as text, or its length when it is too long to show. */
function show(field: string, v: unknown): { text?: string; length?: number } {
  const text = typeof v === "string" ? v : v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  return field === "body" || text.length > LONG || text.includes("\n") ? { length: text.length } : { text };
}

/** The fields two flat records differ in, in the order they first appear (the newer record's first). */
function diffFields(a: Json, b: Json): FieldDiff[] {
  const out: FieldDiff[] = [];
  for (const field of new Set([...Object.keys(b), ...Object.keys(a)])) {
    const x = a[field];
    const y = b[field];
    if (x === undefined && y === undefined) continue;
    if (x !== undefined && y !== undefined && canonicalJson(x) === canonicalJson(y)) continue;
    const op = x === undefined ? "added" : y === undefined ? "removed" : "changed";
    const from = x === undefined ? undefined : show(field, x);
    const to = y === undefined ? undefined : show(field, y);
    if (from?.length !== undefined || to?.length !== undefined) {
      out.push({ field, op, long: { from: from?.length ?? (from?.text?.length ?? 0), to: to?.length ?? (to?.text?.length ?? 0) } });
    } else out.push({ field, op, ...(from ? { from: from.text } : {}), ...(to ? { to: to.text } : {}) });
  }
  return out;
}

/** The record a row's view holds, flat: `data` spread out, with `kind`, `name` and `body` beside it. `updated` is left out. */
function flat(view: unknown, withoutStops: boolean): Json {
  if (!isObject(view)) return {};
  const out: Json = {};
  for (const k of ["kind", "name", "body"]) if (view[k] !== undefined) out[k] = view[k];
  if (isObject(view.data)) for (const [k, v] of Object.entries(view.data)) if (!(withoutStops && k === "stops")) out[k] = v;
  return out;
}

const LABEL_KEYS = ["name_en", "title", "name", "title_en", "id"];
function labelOf(view: unknown): string | undefined {
  if (!isObject(view)) return undefined;
  const sources = [isObject(view.data) ? view.data : {}, view];
  for (const key of LABEL_KEYS) for (const s of sources) if (typeof s[key] === "string" && s[key].trim() && (s[key] as string).length <= LONG) return (s[key] as string).trim();
  return undefined;
}

// ---------- a day's stops ----------

interface Keyed {
  key: string;
  stop: Json;
  index: number;
}
/** A stop's identity: its ref, else its title; the second stop with the same one gets "#2". */
function keyed(stops: unknown): Keyed[] {
  const seen = new Map<string, number>();
  return (Array.isArray(stops) ? stops : []).map((s, index) => {
    const stop = isObject(s) ? s : {};
    const base = typeof stop.ref === "string" && stop.ref ? `ref:${stop.ref}` : `title:${String(stop.title ?? "")}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { key: n > 1 ? `${base}#${n}` : base, stop, index };
  });
}

/** The longest run of keys both lists have in the same order: a stop outside it is one that moved. */
function inOrder(a: string[], b: string[]): Set<string> {
  const table: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  const keep = new Set<string>();
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      keep.add(a[i]);
      i++;
      j++;
    } else if (table[i + 1][j] >= table[i][j + 1]) i++;
    else j++;
  }
  return keep;
}

export function diffStops(before: unknown, after: unknown): StopDiff[] {
  const a = keyed(before);
  const b = keyed(after);
  const inA = new Map(a.map((k) => [k.key, k]));
  const inB = new Map(b.map((k) => [k.key, k]));
  const common = (list: Keyed[], other: Map<string, Keyed>) => list.filter((k) => other.has(k.key)).map((k) => k.key);
  const steady = inOrder(common(a, inB), common(b, inA));
  const label = (s: Json) => ({ title: String(s.title ?? ""), ...(typeof s.ref === "string" && s.ref ? { ref: s.ref } : {}) });
  const out: StopDiff[] = [];
  for (const k of b) {
    const old = inA.get(k.key);
    if (!old) {
      out.push({ op: "added", ...label(k.stop), to: k.index + 1 });
      continue;
    }
    const fields = diffFields(old.stop, k.stop);
    const moved = !steady.has(k.key);
    if (moved) out.push({ op: "moved", ...label(k.stop), from: old.index + 1, to: k.index + 1, ...(fields.length ? { fields } : {}) });
    else if (fields.length) out.push({ op: "changed", ...label(k.stop), fields });
  }
  for (const k of a) if (!inB.has(k.key)) out.push({ op: "removed", ...label(k.stop), from: k.index + 1 });
  return out;
}

// ---------- one line of the log ----------

/**
 * The fields of each table that name a person (src/shared/plan/people.ts). The change is judged on the ids (a rename is not a change), and shown as names.
 */
const PERSON_FIELDS_BY_TABLE: Record<string, Record<string, PersonField>> = {
  plan_items: { suggested_by: "suggested_by", travelers: "travelers" },
  plan_prep_tasks: { who: "who" },
  plan_prep_tips: { added_by: "added_by" },
  plan_changesets: { proposed_by: "proposed_by" },
};

/** How to name the people a diff shows: the roster's lookup, and what to call an id nobody knows (never the id). */
export interface PeopleNames {
  lookup: NameLookup;
  someone: string;
}

function named(fields: FieldDiff[], table: Record<string, PersonField>, names: PeopleNames): FieldDiff[] {
  return fields.map((f) => {
    const field = table[f.field];
    if (!field) return f;
    const show = (v: string | undefined) => (v === undefined ? v : nameText(v, field, names.lookup, names.someone));
    return { ...f, ...(f.from !== undefined ? { from: show(f.from) } : {}), ...(f.to !== undefined ? { to: show(f.to) } : {}) };
  });
}

/** `before` and `after` are the JSON texts `plan_changes` keeps (null for a row that did not exist). `names`: show the people the diff names as their names. */
export function diffChange(tbl: string, rowId: string, action: "add" | "change" | "remove", before: string | null, after: string | null, names?: PeopleNames): ChangeDiff {
  const a = parse(before);
  const b = parse(after);

  if (tbl === "plan") {
    const x = isObject(a) ? a : {};
    const y = isObject(b) ? b : {};
    const parts = [...new Set([...Object.keys(y), ...Object.keys(x)])].map((part) => ({ part, from: Number(x[part] ?? 0), to: Number(y[part] ?? 0) }));
    return { kind: "counts", parts };
  }
  if (rowId.startsWith("order")) {
    const x = Array.isArray(a) ? a.map(String) : [];
    const y = Array.isArray(b) ? b.map(String) : [];
    return { kind: "order", collection: rowId.slice("order".length).replace(/^:/, ""), moved: y.filter((id, i) => x[i] !== id).length };
  }

  const view = b ?? a;
  const itemKind = isObject(view) && typeof view.kind === "string" ? view.kind : undefined;
  const label = labelOf(view);
  const head = { ...(itemKind ? { itemKind } : {}), ...(label ? { label } : {}) };
  if (action !== "change") return { kind: "row", ...head, fields: [] };
  const days = tbl === "plan_days";
  const rawStops = days ? diffStops(isObject(a) && isObject(a.data) ? a.data.stops : undefined, isObject(b) && isObject(b.data) ? b.data.stops : undefined) : [];
  const stops = names ? rawStops.map((s) => (s.fields ? { ...s, fields: named(s.fields, { group: "group" }, names) } : s)) : rawStops;
  const fields = diffFields(flat(a, days), flat(b, days));
  return { kind: "row", ...head, fields: names && PERSON_FIELDS_BY_TABLE[tbl] ? named(fields, PERSON_FIELDS_BY_TABLE[tbl], names) : fields, ...(stops.length ? { stops } : {}) };
}
