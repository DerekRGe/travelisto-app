/**
 * The people of an older plan, as account ids (roadmap 3.11). An older trip app's plan names people by display name: a row's
 * `suggested_by`, a leg's `travelers`, a prepare task's `who`, a tip's `added_by`, a stop's `group`. The engine's plan holds account ids
 * (src/shared/plan/people.ts), so the importer's roster step reaches these fields the way it reaches the database's:
 *
 *   - a name that matches someone of the roster file (`--roster`: id, name, optional email), whatever its case, becomes that account's id;
 *   - a name in `ASSISTANT_NAMES` (column-map.ts) becomes `triage`: the planner suggested it, not a traveler;
 *   - any other name becomes the placeholder `ghost:<name>`, exactly as the database path does (worker/trip-db/people.ts), which an owner
 *     assigns later; the report counts them (never lists them: the summary may be shared);
 *   - the reserved words `all` and `group` stay words, and a value that already is an account id of the roster stays.
 *
 * Lists: a leg's `travelers` is "Blair, Casey"; a task's `who` is "blair+casey"; a stop's `group` is "Blair and Casey" or "Alex". All are
 * read as lists of names (a comma, a `+`, an `&` or the word "and" between them) and written as ids joined by `+`.
 */
import { ALL, ASSISTANT, formatPeople, GHOST_PREFIX, GROUP, isGhostId, PERSON_FIELDS, type PersonField } from "../../src/shared/plan/people";
import type { CsvTable, PlanSource } from "../../src/shared/plan/source";
import { makeResolver } from "../../worker/trip-db/people";
import { ASSISTANT_NAMES } from "./column-map";

export interface RosterRow {
  id: string;
  name: string;
  email?: string;
}

export interface PeopleReport {
  /** Values rewritten, by field. */
  converted: Partial<Record<PersonField, number>>;
  /** Values that named the planner and became `triage`. */
  assistant: number;
  /** Distinct names that matched no one and became placeholders: only how many (names stay out of the summary). */
  placeholders: number;
}

/** A name as one token of a list: trimmed, and without the characters a list is joined with (a placeholder keeps the rest). */
const tidy = (s: string) => s.replace(/[+,|\r\n]+/g, " ").replace(/\s+/g, " ").trim();

/** The names a list value holds: separated by a comma, `+`, `&` or "and". */
const namesIn = (v: string) => v.split(/\s*(?:[,+&]|\band\b)\s*/i).map((s) => s.trim()).filter(Boolean);

/** Converts every person field of a source to ids. Pure: the source is returned as a copy, the input is not changed. */
export function convertPlanPeople(source: PlanSource, roster: readonly RosterRow[], assistantNames: readonly string[] = ASSISTANT_NAMES): { source: PlanSource; report: PeopleReport } {
  const resolve = makeResolver(roster.map((r) => ({ id: r.id, name: r.name, email: r.email ?? "" })));
  const planner = new Set(assistantNames.map((n) => n.trim().toLowerCase()));
  const known = new Set(roster.map((r) => r.id));
  const report: PeopleReport = { converted: {}, assistant: 0, placeholders: 0 };
  const made = new Set<string>();

  const one = (name: string): string => {
    const n = tidy(name);
    if (planner.has(n.toLowerCase())) {
      report.assistant++;
      return ASSISTANT;
    }
    if (known.has(n) || n === ASSISTANT) return n;
    const id = resolve(n);
    if (isGhostId(id) && !made.has(id.toLowerCase())) {
      made.add(id.toLowerCase());
      report.placeholders++;
    }
    return id;
  };

  const convert = (field: PersonField, value: string): string => {
    const v = value.trim();
    if (!v) return value;
    const spec = PERSON_FIELDS[field];
    const lower = v.toLowerCase();
    if ((spec.words.includes(ALL) && lower === ALL) || (spec.words.includes(GROUP) && lower === GROUP)) return lower;
    // A value already in the engine's form (ids and words joined by +, nothing else) stays as it is.
    const parts = v.split("+").map((s) => s.trim());
    if (parts.length && parts.every((p) => known.has(p) || p === ASSISTANT || (p.startsWith(GHOST_PREFIX) && p.length > GHOST_PREFIX.length))) return formatPeople(parts);
    const names = spec.many ? namesIn(v) : [v];
    return formatPeople(names.map(one).filter(Boolean));
  };

  const touch = (field: PersonField, row: Record<string, string>): Record<string, string> => {
    const v = row[field];
    if (typeof v !== "string" || !v.trim()) return row;
    const to = convert(field, v);
    if (to === v) return row;
    report.converted[field] = (report.converted[field] ?? 0) + 1;
    return { ...row, [field]: to };
  };
  const table = (t: CsvTable, fields: readonly PersonField[]): CsvTable => ({ ...t, rows: t.rows.map((row) => fields.reduce((r, f) => touch(f, r), row)) });

  const items = Object.fromEntries(
    Object.entries(source.items).map(([coll, t]) => [coll, table(t, coll === "transport" ? ["suggested_by", "travelers"] : ["suggested_by"])]),
  ) as PlanSource["items"];
  const days = source.days.map((d) => {
    const stops = (d.data as { stops?: unknown }).stops;
    if (!Array.isArray(stops) || !stops.some((s) => typeof (s as { group?: unknown })?.group === "string")) return d;
    return {
      ...d,
      data: {
        ...d.data,
        stops: stops.map((s) => {
          const g = (s as { group?: unknown } | null)?.group;
          if (typeof g !== "string" || !g.trim()) return s;
          const to = convert("group", g);
          if (to !== g) report.converted.group = (report.converted.group ?? 0) + 1;
          return { ...(s as object), group: to };
        }),
      },
    };
  });
  return { source: { ...source, items, prepTasks: table(source.prepTasks, ["who"]), prepTips: table(source.prepTips, ["added_by"]), days }, report };
}

/** One line for the summary: how many values were converted, how many named the planner, how many placeholders were made. */
export function peopleSummary(r: PeopleReport): string {
  const n = Object.values(r.converted).reduce((a, b) => a + (b ?? 0), 0);
  return `${n} value(s) converted to account ids (${Object.entries(r.converted).map(([f, c]) => `${f} ${c}`).join(", ") || "none"}); ${r.assistant} named the planner and became ${ASSISTANT}; ${r.placeholders} name(s) matched no one in the roster and became placeholders`;
}
