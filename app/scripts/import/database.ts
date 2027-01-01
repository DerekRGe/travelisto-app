/**
 * Step 4 of the importer: an older trip app's database, as the `.sql` dump `wrangler d1 export` writes, becomes a file the
 * engine's own import route takes (`npm run trip-db -- import`, docs/hosting/trip-database.md).
 *
 * Why a conversion at all: the route loads rows into a trip database that already has THIS engine's schema (62 migrations, six of
 * which rename the columns that hold a person), and only from a file in its own format (`trip-db-sql/1`). A dump from the older
 * app is at its own, older level: its person columns are still `user`, `email`, `created_by`..., and it has D1's bookkeeping
 * tables. So, locally and in memory:
 *
 *   1. load the dump into a scratch SQLite database (nothing is sent anywhere);
 *   2. find its migration level (D1's own `d1_migrations` table) and compare its tables with what THIS engine's migrations up to
 *      that level make. A column the dump has and the engine does not is either in `DB_COLUMN_RENAMES` (the older app's original
 *      names) or reported: never dropped;
 *   3. run the engine's later migrations over it (the same SQL files the Worker applies on first open), which renames the person
 *      columns and rebuilds the follower tables, keeping every row;
 *   4. convert the people with the Worker's own conversion (worker/trip-db/people.ts `peopleBackfill`, all groups): a name or
 *      address that matches a person of the roster file becomes that account id, any other becomes the placeholder `ghost:<name>`
 *      that an owner can fold into a member;
 *   5. write the result as a `trip-db-sql/1` export. Tables whose home is the shared database (worker/table-homes.ts) and D1's
 *      bookkeeping are left out, each with its reason in the row-count table.
 *
 * The count check is `rowCounts`: every table of the dump is accounted for, and a difference nothing explains fails.
 */
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { homeOf } from "../../worker/table-homes";
import { type ConvertReport, GHOST_PREFIX, isGhost, peopleBackfill, peopleIn, type RosterEntry } from "../../worker/trip-db/people";
import { FORMAT, headerText, oneLine, quoteIdent, SECTION_DATA, SECTION_INDEXES, SECTION_TABLES } from "../../worker/trip-db/sql-dump";
import { APP_DIR } from "../content-root";
import { nodeStorage } from "./node-storage";

export interface Migration {
  name: string;
  sql: string;
}

/** The migrations a trip database applies: every file but the shared-database ones, in order (worker/trip-db/migrations.ts, read from disk here). */
export function tripMigrations(dir = path.join(APP_DIR, "migrations")): Migration[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".sql") && !f.endsWith(".shared.sql"))
    .sort()
    .map((name) => ({ name, sql: readFileSync(path.join(dir, name), "utf8") }));
}

export interface DbColumnRename {
  table: string;
  /** The column in the ORIGINAL set of the older app's database. */
  from: string;
  /** The engine's column. */
  to: string;
  why: string;
}

/**
 * Columns the older app's database named after its language or currency, which this engine's migrations name neutrally. Found by
 * diffing the two sets of migration files: the same tables and types, only these names differ. Applied to a dump that has the
 * `from` column and not the `to` column, before the later migrations run.
 */
export const DB_COLUMN_RENAMES: readonly DbColumnRename[] = [
  { table: "expenses", from: "amount_cny", to: "amount_local", why: "a spend's amount in the local currency (`amount_<currency code>`)" },
  { table: "booking_reports", from: "cost_cny", to: "cost_local", why: "a booking's cost in the local currency (`cost_<currency code>`)" },
  { table: "booking_refunds", from: "amount_cny", to: "amount_local", why: "a refund's amount in the local currency (`amount_<currency code>`)" },
  { table: "journal_posts", from: "item_name_zh", to: "item_name_local", why: "the local-language name of the item a post is about (`item_name_<language code>`)" },
  { table: "journal_post_items", from: "item_name_zh", to: "item_name_local", why: "the local-language name of the item a post is about (`item_name_<language code>`)" },
  { table: "stop_edits", from: "title_zh", to: "title_local", why: "the local-language title of an added stop (`title_<language code>`)" },
];

/** Tables that are D1's or SQLite's own, never data. */
const BOOKKEEPING = (t: string) => t === "d1_migrations" || t.startsWith("_cf_") || t.startsWith("sqlite_") || t.startsWith("_trip_");

/**
 * Tables left behind on purpose: who is told what, on which device, and what was waiting to be sent. They belong to the old address, and with
 * them the timer could push or email people who were never told that the trip moved. Nobody has opted in until they turn notifications on here.
 */
const LEFT_BEHIND = new Set(["push_subscriptions", "notify_prefs", "notify_pending", "notify_journal_pending"]);

/** Tables a later migration fills from an older table, one row for each of its rows: table -> the table it reads. */
const FILLED_FROM: Readonly<Record<string, string>> = { fx_days: "fx_rates" }; // 0085_fx_days.sql

export interface TableRow {
  table: string;
  source: number;
  /** Rows in the converted file; null when the table is not carried. */
  imported: number | null;
  note: string;
}

export interface DatabaseConversion {
  /** The `trip-db-sql/1` file's text. */
  file: string;
  /** The migration the dump was at, and how many of the engine's were run over it. */
  level: string;
  replayed: number;
  columnSet: "neutral" | "original";
  renamed: string[];
  rows: TableRow[];
  /** What the count check could not explain, and every other reason the dump cannot be imported. Empty: the import may go ahead. */
  problems: string[];
  /** Rows written per table (the header of the file): what the Worker's `stats` must show after the import. */
  written: Record<string, number>;
  people: ConvertReport;
  /** The storage keys the rows refer to: `{ table, key }`, for the files check. */
  fileKeys: { table: "attachments" | "journal_photos"; id: string; key: string; contentType: string }[];
}

const count = (db: DatabaseSync, table: string) => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${quoteIdent(table)}`).get() as { n: number }).n);
const userTables = (db: DatabaseSync) => (db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY rowid").all() as { name: string }[]).map((r) => r.name);
const columnsOf = (db: DatabaseSync, table: string) => (db.prepare(`SELECT name FROM pragma_table_info(?) ORDER BY cid`).all(table) as { name: string }[]).map((r) => r.name);

/** A scratch database. Foreign keys off: a dump lists tables in an order that only `defer_foreign_keys` inside a transaction could load. */
const scratch = () => new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });

export interface ConvertOptions {
  dump: string;
  /** The trip the file is for (its header names it; the route checks nothing but the schema). */
  tripId: string;
  roster?: RosterEntry[];
  migrations?: Migration[];
  now?: Date;
}

export function convertDump(opts: ConvertOptions): DatabaseConversion {
  const migrations = opts.migrations ?? tripMigrations();
  const problems: string[] = [];
  const src = scratch();
  try {
    src.exec(opts.dump);
  } catch (e) {
    throw new Error(`the dump could not be loaded as SQLite: ${e instanceof Error ? e.message : String(e)}. Use the file \`wrangler d1 export\` wrote, unedited (the header of scripts/import-trip.ts).`);
  }

  // 1. what the dump holds
  const tables = userTables(src);
  const source: Record<string, number> = {};
  for (const t of tables) source[t] = count(src, t);

  // 2. its migration level
  let names: string[] = [];
  if (tables.includes("d1_migrations")) names = (src.prepare("SELECT name FROM d1_migrations ORDER BY name").all() as { name: string }[]).map((r) => r.name);
  if (!names.length) throw new Error("the dump has no `d1_migrations` table: it was not made by `wrangler d1 export`, or the app never ran its migrations");
  const mine = migrations.map((m) => m.name);
  const foreign = names.filter((n) => !mine.includes(n));
  if (foreign.length) throw new Error(`the dump's database has migrations this engine does not have (${foreign.slice(0, 3).join(", ")}${foreign.length > 3 ? ", ..." : ""}): it is not an older state of this engine's schema, so it cannot be replayed`);
  const levelIndex = mine.indexOf(names[names.length - 1]);
  const upTo = migrations.slice(0, levelIndex + 1);
  const missing = upTo.map((m) => m.name).filter((n) => !names.includes(n));
  if (missing.length) problems.push(`the dump skips migrations the engine has before its level (${missing.slice(0, 3).join(", ")}): its schema is not a plain older state`);

  // 3. the schema at that level, from this engine's own files, to compare with
  const ref = scratch();
  for (const m of upTo) ref.exec(m.sql);
  const renamed: string[] = [];
  for (const t of tables) {
    if (BOOKKEEPING(t)) continue;
    const refCols = columnsOf(ref, t);
    if (!refCols.length) {
      if (source[t] > 0) problems.push(`table ${t} (${source[t]} rows) is not a table of this engine's schema at ${names[names.length - 1]}`);
      continue;
    }
    for (const c of columnsOf(src, t)) {
      if (refCols.includes(c)) continue;
      const r = DB_COLUMN_RENAMES.find((x) => x.table === t && x.from === c && refCols.includes(x.to) && !columnsOf(src, t).includes(x.to));
      if (r) {
        src.exec(`ALTER TABLE ${quoteIdent(t)} RENAME COLUMN ${quoteIdent(c)} TO ${quoteIdent(r.to)}`);
        renamed.push(`${t}.${c} -> ${r.to}`);
      } else problems.push(`column ${t}.${c} is not in this engine's schema at ${names[names.length - 1]} and no mapping names it (DB_COLUMN_RENAMES in scripts/import/database.ts)`);
    }
  }

  // 4. the engine's later migrations, over the data
  const later = migrations.slice(levelIndex + 1);
  for (const m of later) {
    try {
      src.exec(m.sql);
    } catch (e) {
      throw new Error(`migration ${m.name} failed on the dump's data: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // 5. names and addresses to account ids, with the Worker's own conversion
  const people = peopleBackfill(nodeStorage(src), opts.roster ?? [], new Set(mine), { all: true });
  const mergedByTable: Record<string, number> = {};
  for (const [k, n] of Object.entries(people.merged)) mergedByTable[k.split(".")[0]] = (mergedByTable[k.split(".")[0]] ?? 0) + n;

  // Left behind before the placeholders are counted: the ones to assign are the ones the file holds, not every name seen on the way
  // (a follower's address in `user_prefs` ends on their record, and a device's owner is not carried).
  for (const t of LEFT_BEHIND) if (userTables(src).includes(t)) src.exec(`DELETE FROM ${quoteIdent(t)}`);
  people.placeholders = [...peopleIn(nodeStorage(src).sql)].filter(isGhost).map((id) => id.slice(GHOST_PREFIX.length));

  // 6. the count check
  const finalTables = userTables(src);
  const rows: TableRow[] = [];
  const written: Record<string, number> = {};
  for (const t of tables) {
    const n = source[t];
    if (BOOKKEEPING(t)) {
      rows.push({ table: t, source: n, imported: null, note: "the old database's own bookkeeping: not data" });
      continue;
    }
    if (homeOf(t) === "shared") {
      rows.push({ table: t, source: n, imported: null, note: "lives in the shared database here (worker/table-homes.ts), not in a trip's: not carried" });
      continue;
    }
    if (LEFT_BEHIND.has(t)) {
      rows.push({ table: t, source: n, imported: null, note: "left behind on purpose: nobody is notified because of an import; people turn notifications on again" });
      continue;
    }
    if (!finalTables.includes(t)) {
      rows.push({ table: t, source: n, imported: null, note: n ? "not a table of this engine: NOT carried" : "not a table of this engine; it holds no rows" });
      if (n) problems.push(`table ${t} (${n} rows) is not a table of this engine and its rows are not carried`);
      continue;
    }
    const now = count(src, t);
    const merged = mergedByTable[t] ?? 0;
    const moved = people.moved[t] ?? 0;
    written[t] = now;
    const notes = [
      merged ? `${merged} row(s) merged by the people conversion (two spellings of one person made a duplicate)` : "",
      moved ? `${moved} row(s) moved onto the follower records (the language of someone with no account yet)` : "",
    ];
    rows.push({ table: t, source: n, imported: now, note: notes.filter(Boolean).join("; ") });
    if (n - merged - moved !== now) problems.push(`table ${t}: ${n} rows in the dump, ${now} after conversion (${merged + moved} explained by the people conversion): not explained`);
  }
  // Tables the later migrations made (the plan's, the people ledger): they start empty, but for the ones a migration fills. Any other row is a surprise.
  for (const t of finalTables) {
    if (BOOKKEEPING(t) || tables.includes(t) || homeOf(t) === "shared") continue;
    const n = count(src, t);
    const from = FILLED_FROM[t];
    if (from && count(src, from) !== n) problems.push(`table ${t} holds ${n} rows, and ${from}, which the engine's migrations make it from, ${count(src, from)}`);
    else if (n && from) rows.push({ table: t, source: 0, imported: n, note: `made from ${from} by the engine's migrations, one row for each of its rows` });
    else if (n) problems.push(`table ${t} holds ${n} rows after the engine's migrations ran over the dump; it should start empty`);
    written[t] = n;
  }

  // 7. the file
  const exportedAt = (opts.now ?? new Date()).toISOString();
  const header = headerText({ format: FORMAT, tripId: opts.tripId, exportedAt, migrations: mine, tables: Object.fromEntries(Object.entries(written).filter(([, n]) => n > 0)) }, "converted from an older app's dump by scripts/import-trip.ts; nothing was held");
  const creates = (src.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND sql IS NOT NULL ORDER BY rowid").all() as { sql: string }[]).map((r) => `${r.sql};\n`);
  let data = "";
  let total = 0;
  for (const [t, n] of Object.entries(written)) {
    if (!n) continue;
    const cols = columnsOf(src, t);
    const sel = cols.map((c, k) => `quote(${quoteIdent(c)}) AS c${k}`).join(",");
    const prefix = `INSERT INTO ${quoteIdent(t)} (${cols.map(quoteIdent).join(",")}) VALUES (`;
    for (const r of src.prepare(`SELECT ${sel} FROM ${quoteIdent(t)} ORDER BY rowid`).all() as Record<string, string>[]) {
      data += `${prefix}${cols.map((_, k) => oneLine(String(r[`c${k}`]))).join(",")});\n`;
      total++;
    }
  }
  const defs = (src.prepare("SELECT sql FROM sqlite_master WHERE type IN ('index','trigger','view') AND sql IS NOT NULL ORDER BY rowid").all() as { sql: string }[]).map((r) => `${r.sql};\n`);
  const file = `${header}${SECTION_TABLES}\nPRAGMA foreign_keys=OFF;\nBEGIN;\n${creates.join("")}${SECTION_DATA}\n${data}${SECTION_INDEXES}\n${defs.join("")}COMMIT;\n-- end: rows=${total}\n`;

  const fileKeys: DatabaseConversion["fileKeys"] = [
    ...(finalTables.includes("attachments") ? (src.prepare("SELECT id, r2_key AS key, content_type AS contentType FROM attachments WHERE r2_key IS NOT NULL").all() as { id: string; key: string; contentType: string }[]).map((r) => ({ table: "attachments" as const, ...r })) : []),
    ...(finalTables.includes("journal_photos") ? (src.prepare("SELECT id, r2_key AS key, content_type AS contentType FROM journal_photos WHERE r2_key IS NOT NULL").all() as { id: string; key: string; contentType: string }[]).map((r) => ({ table: "journal_photos" as const, ...r })) : []),
  ];
  src.close();
  ref.close();
  return { file, level: names[names.length - 1], replayed: later.length, columnSet: renamed.length ? "original" : "neutral", renamed, rows, problems, written, people, fileKeys };
}

/** The row-count table, as text. */
export function rowCountTable(rows: readonly TableRow[]): string[] {
  const w = Math.max(5, ...rows.map((r) => r.table.length));
  return [
    `${"table".padEnd(w)}  ${"source".padStart(7)}  ${"imported".padStart(8)}  note`,
    ...rows.map((r) => `${r.table.padEnd(w)}  ${String(r.source).padStart(7)}  ${(r.imported === null ? "-" : String(r.imported)).padStart(8)}  ${r.note}`),
  ];
}
