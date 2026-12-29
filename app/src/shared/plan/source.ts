/**
 * A plan as plain data: everything a plan folder holds (CSV rows, day files, change sets, pages, notes), before any
 * validation. It is JSON-safe, so it can be read from a folder (scripts/plan-folder.ts), stored in a trip's database
 * (worker/plan/store.ts) and read back, and `buildPlan` (./build.ts) turns it into the four content files either way.
 *
 * Nothing here is checked: a row is the text of a CSV record, a day is its front matter and its markdown. The zod
 * schemas in src/shared/schema.ts are the single validator, applied by `buildPlan` and by the write routes.
 */

/** The seven collections whose ids share one namespace (a day's stop may point at any of them). */
export const ITEM_COLLECTIONS = ["destinations", "hotels", "restaurants", "shopping", "experiences", "transport", "places"] as const;
export type ItemCollection = (typeof ITEM_COLLECTIONS)[number];

/** The `kind` an item row has in the database, per collection. */
export const ITEM_KIND: Record<ItemCollection, string> = {
  destinations: "destination",
  hotels: "hotel",
  restaurants: "restaurant",
  shopping: "shop",
  experiences: "experience",
  transport: "transport",
  places: "place",
};

/** Where each CSV-shaped collection lives in a plan folder (and the name its errors use). */
export const CSV_FILES = {
  destinations: "data/destinations.csv",
  hotels: "research/hotels/options.csv",
  restaurants: "data/restaurants.csv",
  shopping: "data/shopping.csv",
  experiences: "data/experiences.csv",
  transport: "data/transport.csv",
  places: "data/places.csv",
  prepTasks: "data/prep-tasks.csv",
  prepTips: "data/prep-tips.csv",
  images: "data/images.csv",
  budget: "budget/budget.csv",
  aliases: "data/aliases.csv",
  retiredFacts: "data/retired-facts.csv",
} as const;

export type Row = Record<string, string>;

export interface CsvTable {
  /** The file's path in a plan folder: what error messages call it. */
  file: string;
  /** False when the folder had no such file. A table read from the database is always present. */
  present: boolean;
  /** The header, in order. In the database it is the keys the rows use, in order of first appearance. */
  columns: string[];
  /** The records, in file order, as text (no types yet). */
  rows: Row[];
  /** Problems the CSV parser reported (`row` counts from 0 without the header). Not kept in the database. */
  parseErrors: { row: number; message: string }[];
}

/** A markdown file with a front matter: the day files and the change sets. `name` is the file name. */
export interface DocFile {
  name: string;
  data: Record<string, unknown>;
  body: string;
}

/** A published markdown file. `updated` is the day it last changed (was: its last git commit). */
export interface PageFile {
  path: string;
  data: Record<string, unknown>;
  body: string;
  updated?: string;
}

/** A text file the plan carries that is not a page but that tools read (the translation glossary and overrides). */
export interface NoteFile {
  path: string;
  body: string;
}

export interface PlanSource {
  items: Record<ItemCollection, CsvTable>;
  prepTasks: CsvTable;
  prepTips: CsvTable;
  images: CsvTable;
  budget: CsvTable;
  aliases: CsvTable;
  retiredFacts: CsvTable;
  days: DocFile[];
  changesets: DocFile[];
  pages: PageFile[];
  notes: NoteFile[];
}

export const emptyTable = (file: string, present = false): CsvTable => ({ file, present, columns: [], rows: [], parseErrors: [] });

export function emptyPlanSource(): PlanSource {
  return {
    items: Object.fromEntries(ITEM_COLLECTIONS.map((c) => [c, emptyTable(CSV_FILES[c])])) as Record<ItemCollection, CsvTable>,
    prepTasks: emptyTable(CSV_FILES.prepTasks),
    prepTips: emptyTable(CSV_FILES.prepTips),
    images: emptyTable(CSV_FILES.images),
    budget: emptyTable(CSV_FILES.budget),
    aliases: emptyTable(CSV_FILES.aliases),
    retiredFacts: emptyTable(CSV_FILES.retiredFacts),
    days: [],
    changesets: [],
    pages: [],
    notes: [],
  };
}

/**
 * Makes front matter JSON-safe. YAML turns an unquoted date into a Date: at exactly midnight UTC it becomes
 * `YYYY-MM-DD`, any other instant its full ISO string. Everything else passes through unchanged.
 */
export function jsonSafe(v: unknown): unknown {
  if (v instanceof Date) {
    const iso = v.toISOString();
    return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso;
  }
  if (Array.isArray(v)) return v.map(jsonSafe);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, jsonSafe(x)]));
  return v;
}

/** The order the builder (and the database) keep: plain string order, as `Array.prototype.sort` does. */
export const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
