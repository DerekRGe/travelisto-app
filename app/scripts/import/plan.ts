/**
 * Step 1 and 2 of the importer: read a trip repo's plan folder, map its columns to the engine's (column-map.ts), and run the
 * same checks the plan has anywhere: the date cross-checks and `buildPlan`. Nothing is written. The trip's settings must be
 * installed (`installTripSettings`) before this runs: the checks read them.
 */
import { buildPlan, type PlanCounts } from "../../src/shared/plan/build";
import type { PlanSource } from "../../src/shared/plan/source";
import { runDateChecks } from "../date-checks";
import { readPlanFolder } from "../plan-folder";
import { type ColumnSet, type MapReport, mapColumns } from "./column-map";
import { convertPlanPeople, type PeopleReport, type RosterRow } from "./people";

export interface PlanImport {
  /** The plan in the engine's column names: what is uploaded. */
  source: PlanSource;
  map: MapReport;
  /** What the roster step did to the plan's person fields (names to account ids, scripts/import/people.ts). */
  people: PeopleReport;
  columnSet: ColumnSet;
  errors: string[];
  warnings: string[];
  counts: PlanCounts;
  /** Rows per source collection (what the importer read), for the summary and for the upload's check. */
  rows: Record<string, number>;
}

/** Rows and files in a source, by collection name. */
export function sourceRows(s: PlanSource): Record<string, number> {
  return {
    ...Object.fromEntries(Object.entries(s.items).map(([k, t]) => [k, t.rows.length])),
    prepTasks: s.prepTasks.rows.length,
    prepTips: s.prepTips.rows.length,
    images: s.images.rows.length,
    budget: s.budget.rows.length,
    aliases: s.aliases.rows.length,
    retiredFacts: s.retiredFacts.rows.length,
    days: s.days.length,
    changesets: s.changesets.length,
    pages: s.pages.length,
    notes: s.notes.length,
  };
}

/** Check an already-mapped source. `dateReport` is the date cross-checks' result (they read a folder until roadmap 3.7). */
export function checkSource(source: PlanSource, dateReport?: { errors: string[]; warnings: string[] }, people?: ReadonlySet<string>): Pick<PlanImport, "errors" | "warnings" | "counts"> {
  const result = buildPlan(source, { generatedAt: new Date(0).toISOString(), dateReport, people });
  return { errors: result.errors, warnings: result.warnings, counts: result.counts };
}

/**
 * `roster`: the accounts of the trip's people (the importer's `--roster`). The plan's person fields hold names in an older plan: each becomes the
 * matching account's id, the planner becomes `triage`, and a name that matches no one becomes a placeholder (scripts/import/people.ts).
 */
export function importPlanFolder(root: string, roster: readonly RosterRow[] = []): PlanImport {
  const raw = readPlanFolder(root);
  const mapped = mapColumns(raw);
  const { source, report: people } = convertPlanPeople(mapped.source, roster);
  const report = mapped.report;
  // With a roster the plan is also checked against it: every id in a person field is an account of it, or a placeholder.
  const checked = checkSource(source, runDateChecks(root), roster.length ? new Set(roster.map((r) => r.id)) : undefined);
  // A column the engine does not know is already an error of buildPlan ("isn't in the schema"); a clash of old and new names is ours.
  const errors = [...report.conflicts, ...checked.errors];
  return { source, map: report, people, columnSet: report.columnSet, errors, warnings: checked.warnings, counts: checked.counts, rows: sourceRows(source) };
}
