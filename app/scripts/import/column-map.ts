/**
 * The column mapping of the importer (roadmap 3.6): an older trip's plan folder in, a `PlanSource` in this engine's
 * neutral column names out. Two column sets exist:
 *
 *   - "neutral": the names this engine's schema (src/shared/schema.ts) uses: `name_local`, `address_local`, `price_local_pp`,
 *     `est_local_night`, `est_local`, `actual_local`, and `phrase` on a phrase tip. A trip app that already renamed its columns
 *     this way (the engine was started from one) maps to itself: no entry below applies.
 *   - "original": the names an earlier trip app used before they were made trip-neutral: the local language and the local
 *     currency written into the column name (`name_<language code>`, `price_<currency code>_pp`, ...).
 *
 * The table below is the whole of the difference, found by comparing the CSV headers of both sets against the schema. Each
 * entry names the table, the column in the ORIGINAL set (`from`) and the engine's column (`to`). Nothing about a trip is
 * named: the language and currency codes are part of the column names being mapped and appear only as suffix patterns.
 *
 * What is NOT in the table: a column that exists on only one side and is a plain optional column of the schema (an original
 * set that has no `items` column on a prep task, or no `part_of` on a leg, just leaves those empty). A column that is in
 * neither the schema nor this table is reported by `unknownColumns` and is never dropped silently.
 */
import { z } from "zod";
import { BudgetRow, Destination, Experience, Hotel, ImageRow, Place, PrepTask, PrepTip, Restaurant, Shop, TransportLeg } from "../../src/shared/schema";
import { ITEM_COLLECTIONS, type CsvTable, type PlanSource } from "../../src/shared/plan/source";

export type TableKey = keyof Pick<PlanSource, "prepTasks" | "prepTips" | "images" | "budget" | "aliases" | "retiredFacts"> | (typeof ITEM_COLLECTIONS)[number];

export interface ColumnRename {
  table: TableKey;
  /** The column in the ORIGINAL set. */
  from: string;
  /** The engine's column. */
  to: string;
  /** Why this entry exists. */
  why: string;
}

const LANG_NAME = "local-language name (`name_<language code>` in the original set)";
const LANG_ADDRESS = "local-language address (`address_<language code>`)";
const PRICE_PP = "price per person in the local currency (`price_<currency code>_pp`)";

/** The assistant's names in an older plan's person fields: one list, kept with the people rules (src/shared/plan/people.ts). */
export { ASSISTANT_NAMES } from "../../src/shared/plan/people";

/** Every rename from the original column names to the neutral ones. Order does not matter. */
export const COLUMN_RENAMES: readonly ColumnRename[] = [
  // ----- from the ORIGINAL set (names carry a language code or a currency code) -----
  { table: "destinations", from: "name_zh", to: "name_local", why: LANG_NAME },
  { table: "hotels", from: "name_zh", to: "name_local", why: LANG_NAME },
  { table: "hotels", from: "address_zh", to: "address_local", why: LANG_ADDRESS },
  { table: "hotels", from: "est_cny_night", to: "est_local_night", why: "estimated price per night in the local currency (`est_<currency code>_night`)" },
  { table: "restaurants", from: "name_zh", to: "name_local", why: LANG_NAME },
  { table: "restaurants", from: "address_zh", to: "address_local", why: LANG_ADDRESS },
  { table: "restaurants", from: "price_cny_pp", to: "price_local_pp", why: PRICE_PP },
  { table: "shopping", from: "name_zh", to: "name_local", why: LANG_NAME },
  { table: "shopping", from: "address_zh", to: "address_local", why: LANG_ADDRESS },
  { table: "experiences", from: "name_zh", to: "name_local", why: LANG_NAME },
  { table: "experiences", from: "address_zh", to: "address_local", why: LANG_ADDRESS },
  { table: "experiences", from: "price_cny_pp", to: "price_local_pp", why: PRICE_PP },
  { table: "transport", from: "price_cny_pp", to: "price_local_pp", why: PRICE_PP },
  { table: "places", from: "name_zh", to: "name_local", why: LANG_NAME },
  { table: "places", from: "address_zh", to: "address_local", why: LANG_ADDRESS },
  // the phrase a phrase tip shows someone, written in the local language (`<language code>` in the original set)
  { table: "prepTips", from: "zh", to: "phrase", why: "the phrase in the local language that a phrase tip shows (column named by its language code)" },
  { table: "budget", from: "est_cny", to: "est_local", why: "estimate in the local currency (`est_<currency code>`)" },
  { table: "budget", from: "actual_cny", to: "actual_local", why: "actual spend in the local currency (`actual_<currency code>`)" },
];

/** The schema each table's rows are checked against: the one source of the columns a table may have. */
const SCHEMAS: Record<TableKey, z.ZodType<unknown> | null> = {
  destinations: Destination,
  hotels: Hotel,
  restaurants: Restaurant,
  shopping: Shop,
  experiences: Experience,
  transport: TransportLeg,
  places: Place,
  prepTasks: PrepTask,
  prepTips: PrepTip,
  images: ImageRow,
  budget: BudgetRow,
  aliases: null, // no schema: the two columns below
  retiredFacts: null, // read by the date checks: the columns below
};
const FIXED_COLUMNS: Partial<Record<TableKey, readonly string[]>> = {
  aliases: ["id", "alias"],
  retiredFacts: ["pattern", "unless", "reason", "since", "allow"],
};

/** The columns the engine accepts on a table. */
export function knownColumns(table: TableKey): Set<string> {
  const schema = SCHEMAS[table] as unknown as { shape?: Record<string, unknown> } | null;
  if (schema?.shape) return new Set(Object.keys(schema.shape));
  return new Set(FIXED_COLUMNS[table] ?? []);
}

export const ALL_TABLES: readonly TableKey[] = [...ITEM_COLLECTIONS, "prepTasks", "prepTips", "images", "budget", "aliases", "retiredFacts"];

export function tableOf(source: PlanSource, key: TableKey): CsvTable {
  return (ITEM_COLLECTIONS as readonly string[]).includes(key) ? source.items[key as (typeof ITEM_COLLECTIONS)[number]] : (source[key as Exclude<TableKey, (typeof ITEM_COLLECTIONS)[number]>] as CsvTable);
}

export type ColumnSet = "neutral" | "original" | "mixed";

export interface MapReport {
  columnSet: ColumnSet;
  /** `table.from -> to`, one per column that was renamed. */
  renamed: string[];
  /** Columns that are in neither the engine's schema nor the mapping, `file: column`. Never dropped silently: the check lists them as errors too. */
  unknown: string[];
  /** A table that has both the original and the neutral name of one column (the rows would be ambiguous). */
  conflicts: string[];
}

/** Which set a plan is written in: "original" when any table uses an original name that the engine does not know. */
export function detectColumnSet(source: PlanSource): ColumnSet {
  let original = false;
  let neutralSide = false;
  for (const r of COLUMN_RENAMES) {
    const cols = tableOf(source, r.table).columns;
    if (cols.includes(r.from)) original = true;
    if (cols.includes(r.to)) neutralSide = true;
  }
  if (original && neutralSide) return "mixed";
  return original ? "original" : "neutral";
}

/** Rename the original columns of every table to the neutral ones, in place of a copy. Returns what it did and what it could not place. */
export function mapColumns(source: PlanSource): { source: PlanSource; report: MapReport } {
  const copy = structuredClone(source);
  const report: MapReport = { columnSet: detectColumnSet(source), renamed: [], unknown: [], conflicts: [] };
  for (const key of ALL_TABLES) {
    const t = tableOf(copy, key);
    for (const r of COLUMN_RENAMES.filter((x) => x.table === key)) {
      if (!t.columns.includes(r.from)) continue;
      if (t.columns.includes(r.to)) {
        report.conflicts.push(`${t.file}: has both "${r.from}" and "${r.to}"`);
        continue;
      }
      t.columns = t.columns.map((c) => (c === r.from ? r.to : c));
      t.rows = t.rows.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k === r.from ? r.to : k, v]))) as typeof t.rows;
      report.renamed.push(`${key}.${r.from} -> ${r.to}`);
    }
    if (t.present) {
      const known = knownColumns(key);
      for (const c of t.columns) if (!known.has(c)) report.unknown.push(`${t.file}: ${c}`);
    }
  }
  return { source: copy, report };
}
