/**
 * The plumbing between a form and a plan row (roadmap 3.3), pure so it can be tested without a screen: a form holds text per
 * field; a row is the record the server stores. And the server's refusal, a list of `field: what is wrong` lines, put back on the
 * fields it names.
 */
import type { Row } from "@/shared/plan/source";
import { isPlanLink } from "@/shared/schema";
import type { Field } from "./plan-fields";

export type Values = Record<string, string>;

/** A row as form values: every field has a text, empty when the row has none. */
export function valuesFromRow(fields: readonly Field[], row: Row | undefined): Values {
  return Object.fromEntries(fields.map((f) => [f.key, row?.[f.key] ?? ""]));
}

/**
 * The row to send. Fields the form does not show stay as the row has them; a field left empty is left out unless the row already
 * had it (an empty value there means the person cleared it).
 */
export function rowFromValues(fields: readonly Field[], values: Values, existing?: Row): Row {
  const out: Row = { ...(existing ?? {}) };
  for (const f of fields) {
    const v = (values[f.key] ?? "").trim();
    if (v === "" && f.blank) out[f.key] = "";
    else if (v === "" && !(existing && f.key in existing)) delete out[f.key];
    else out[f.key] = v;
  }
  return out;
}

/** The keys whose text differs between two rows, over the fields a form shows. */
export function changedFields(fields: readonly Field[], a: Row | undefined, b: Row | undefined): string[] {
  return fields.filter((f) => (a?.[f.key] ?? "") !== (b?.[f.key] ?? "")).map((f) => f.key);
}

/** What a form can say is wrong before the server is asked: `t.planEdit.form.wrong` has the words. */
export type Wrong = "time" | "endTime" | "endFirst" | "date" | "dateFirst" | "number" | "whole" | "url" | "city";

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Written as a clock time, right or wrong ("25:99"), not in words ("evening", "~18:00"). */
const CLOCK_LIKE = /^\d{1,2}:\d{1,2}$/;
const WHOLE = new Set(["nights", "order", "minutes"]);
/** An end that may not come before its start; `same`: the two may be equal. */
const PAIRS = [
  { from: "arrive", to: "depart", same: true },
  { from: "check_in", to: "check_out", same: false },
  { from: "date", to: "arrive_date", same: true },
];

function wrongText(f: Field, v: string): Wrong | undefined {
  const refused = f.accepts ? !f.accepts(v) : false;
  if (f.control === "time") return refused || (CLOCK_LIKE.test(v) && !CLOCK.test(v)) ? "time" : undefined;
  if (f.control === "number") return refused || !Number.isFinite(Number(v)) ? "number" : WHOLE.has(f.key) && !/^\d+$/.test(v) ? "whole" : undefined;
  if (f.control === "date") return refused ? "date" : undefined;
  if (f.control === "url" || f.key === "link") return isPlanLink(v) ? undefined : "url";
  if (f.control === "city") return refused ? "city" : undefined;
  return undefined;
}

/**
 * What is wrong with a form's texts, by field. Only what differs from `before` (the row as it was) is judged, so an old value the
 * plan already holds never stops someone changing another field.
 */
export function wrongFields(fields: readonly Field[], values: Values, before: Values = {}): Record<string, Wrong> {
  const text = (key: string) => (values[key] ?? "").trim();
  const changed = (key: string) => text(key) !== (before[key] ?? "").trim();
  const has = new Set(fields.map((f) => f.key));
  const out: Record<string, Wrong> = {};
  for (const f of fields) {
    const v = text(f.key);
    const wrong = v && changed(f.key) ? wrongText(f, v) : undefined;
    if (wrong) out[f.key] = wrong;
  }
  for (const { from, to, same } of PAIRS) {
    if (!has.has(from) || !has.has(to) || !text(from) || !text(to) || out[from] || out[to] || !(changed(from) || changed(to))) continue;
    if (text(to) < text(from) || (!same && text(to) === text(from))) out[to] = "dateFirst";
  }
  // A stop's end: a clock time, after a start that is one.
  if (has.has("time") && has.has("end") && text("end") && !out.time && (changed("time") || changed("end"))) {
    if (!CLOCK.test(text("end")) || !CLOCK.test(text("time"))) out.end = "endTime";
    else if (text("end") <= text("time")) out.end = "endFirst";
  }
  return out;
}

export interface Problems {
  /** The message of each field the server named, by its path (`lat`, `stops.1.time`). */
  byField: Record<string, string>;
  /** Lines that name no field of this form (`record: …`, or a field it does not show). */
  general: string[];
}

/** `lat: Too small…` → the field. The server writes `path: message`, the path being `record` for a rule across fields. */
export function sortProblems(lines: readonly string[], known: (path: string) => boolean): Problems {
  const byField: Record<string, string> = {};
  const general: string[] = [];
  for (const line of lines) {
    const at = line.indexOf(": ");
    const path = at === -1 ? "" : line.slice(0, at);
    const message = at === -1 ? line : line.slice(at + 2);
    if (path && path !== "record" && known(path)) byField[path] = byField[path] ? `${byField[path]}; ${message}` : message;
    else general.push(path && path !== "record" ? line : message);
  }
  return { byField, general };
}

/** A short name for a row, from a name: letters and digits in lower case, joined by dashes. */
export function slugify(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

/** The id a new row gets: the slug of its name, made different from every id in use. */
export function freeId(name: string, taken: ReadonlySet<string>, prefix = ""): string {
  const base = `${prefix}${slugify(name)}`.replace(/^-+/, "") || "new";
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

export const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
