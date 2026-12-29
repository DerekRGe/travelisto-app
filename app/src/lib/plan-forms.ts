/**
 * The plumbing between a form and a plan row (roadmap 3.3), pure so it can be tested without a screen: a form holds text per
 * field; a row is the record the server stores. And the server's refusal, a list of `field: what is wrong` lines, put back on the
 * fields it names.
 */
import type { Row } from "@/shared/plan/source";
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
    if (v === "" && !(existing && f.key in existing)) delete out[f.key];
    else out[f.key] = v;
  }
  return out;
}

/** The keys whose text differs between two rows, over the fields a form shows. */
export function changedFields(fields: readonly Field[], a: Row | undefined, b: Row | undefined): string[] {
  return fields.filter((f) => (a?.[f.key] ?? "") !== (b?.[f.key] ?? "")).map((f) => f.key);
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
