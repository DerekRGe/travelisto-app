/**
 * A draft that still names people by display name (roadmap 3.16). Before 3.11 a plan's person fields held display names; a draft stored then
 * (or a kept version's source) is refused by the check until each field holds an account id. This converts such a source by the trip's roster,
 * and NEVER GUESSES:
 *
 *   - an id of the roster, a placeholder (`ghost:<name>`) and the words the field allows (`all`, `group`, `triage`) stay as they are;
 *   - the assistant's old name (`ASSISTANT_NAMES`, "Claude") in a field that allows `triage` becomes `triage`, unless someone on the roster has
 *     that name too (then it is ambiguous, as below);
 *   - a name (any case or spacing) that exactly one person of the roster has becomes that person's id;
 *   - a name that two or more people of the roster have is AMBIGUOUS: left as written and reported, for the owner to fix by hand;
 *   - a name nobody has is UNMATCHED: left as written and reported (it is not turned into a placeholder here: that is the importer's choice).
 *
 * Pure and idempotent: a converted source converts to itself with an empty report. Lists are read as names separated by a comma, `+`, `&` or "and".
 */
import { ASSISTANT, ASSISTANT_NAMES, formatPeople, GHOST_TOKEN, PERSON_FIELDS, type PersonField } from "./people";
import type { CsvTable, PlanSource } from "./source";

export interface RosterName {
  id: string;
  name: string;
}

/** A person field the conversion could not decide. `where` is the row (`items/hotels: ch-x`, `itinerary/days/2027-02-09`) and `field` its column. */
export interface UndecidedName {
  where: string;
  field: PersonField;
  name: string;
}
export interface DraftPeopleReport {
  /** Fields rewritten, by field. */
  converted: Partial<Record<PersonField, number>>;
  ambiguous: UndecidedName[];
  unmatched: UndecidedName[];
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
const namesIn = (v: string) => v.split(/\s*[,+&]\s*/).map((s) => s.trim()).filter(Boolean);

export function convertDraftPeople(source: PlanSource, roster: readonly RosterName[]): { source: PlanSource; report: DraftPeopleReport } {
  const ids = new Set(roster.map((r) => r.id));
  const byName = new Map<string, string[]>();
  for (const r of roster) byName.set(norm(r.name), [...(byName.get(norm(r.name)) ?? []), r.id]);
  const report: DraftPeopleReport = { converted: {}, ambiguous: [], unmatched: [] };

  /** One value of one field as the ids it holds, or as written when any name in it is undecided. */
  const convert = (field: PersonField, value: string, where: string): string => {
    const spec = PERSON_FIELDS[field];
    const v = value.trim();
    if (!v) return value;
    if (spec.words.includes(v.toLowerCase())) return v.toLowerCase();
    const already = v.split("+").map((s) => s.trim());
    if (already.every((p) => ids.has(p) || spec.words.includes(p) || GHOST_TOKEN.test(p))) return value;
    const names = spec.many ? namesIn(v) : [v];
    let undecided = false;
    const out = names.map((n) => {
      if (ids.has(n) || spec.words.includes(n) || GHOST_TOKEN.test(n)) return n;
      const found = byName.get(norm(n)) ?? [];
      const assistant = spec.words.includes(ASSISTANT) && ASSISTANT_NAMES.some((a) => norm(a) === norm(n));
      if (assistant && !found.length) return ASSISTANT;
      if (assistant) {
        report.ambiguous.push({ where, field, name: n });
        undecided = true;
        return n;
      }
      if (found.length === 1) return found[0];
      (found.length ? report.ambiguous : report.unmatched).push({ where, field, name: n });
      undecided = true;
      return n;
    });
    // A value with something undecided is left exactly as written: half a list rewritten would hide what is still wrong.
    return undecided ? value : formatPeople(out);
  };

  const touch = (field: PersonField, row: Record<string, string>, where: string): Record<string, string> => {
    const v = row[field];
    if (typeof v !== "string" || !v.trim()) return row;
    const to = convert(field, v, where);
    if (to === v) return row;
    report.converted[field] = (report.converted[field] ?? 0) + 1;
    return { ...row, [field]: to };
  };
  const table = (t: CsvTable, label: string, fields: readonly PersonField[]): CsvTable => ({
    ...t,
    rows: t.rows.map((row) => fields.reduce((r, f) => touch(f, r, `${label}: ${row.id ?? "?"}`), row)),
  });

  const items = Object.fromEntries(
    Object.entries(source.items).map(([coll, t]) => [coll, table(t, `items/${coll}`, coll === "transport" ? ["suggested_by", "travelers"] : ["suggested_by"])]),
  ) as PlanSource["items"];
  const days = source.days.map((d) => {
    const stops = (d.data as { stops?: unknown }).stops;
    if (!Array.isArray(stops)) return d;
    let changed = false;
    const next = stops.map((s) => {
      const g = (s as { group?: unknown } | null)?.group;
      if (typeof g !== "string" || !g.trim()) return s;
      const to = convert("group", g, `itinerary/days/${d.name.replace(/\.md$/, "")}`);
      if (to === g) return s;
      changed = true;
      report.converted.group = (report.converted.group ?? 0) + 1;
      return { ...(s as object), group: to };
    });
    return changed ? { ...d, data: { ...d.data, stops: next } } : d;
  });
  return { source: { ...source, items, prepTasks: table(source.prepTasks, "prep-tasks", ["who"]), prepTips: table(source.prepTips, "prep-tips", ["added_by"]), days }, report };
}
