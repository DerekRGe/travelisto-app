/**
 * Export and import of a trip database's data (the housekeeping behind task 1.7's backup and restore).
 *
 * Format: JSON-safe chunks, `{ table, columns, rows }`, one table per chunk, never more than about
 * `CHUNK_BYTES` of row text (a single row larger than that is a chunk of its own; a value is at most 8 MB in a
 * Durable Object, far under the RPC message limit). Why not SQL text: a statement is limited to 100 KB, so
 * re-inserting a long value as a literal could fail, and quoting is a place for bugs; import binds the values.
 * A BLOB is `{ "$blob": "<base64>" }` so a chunk survives `JSON.stringify`. The schema is not in the dump: a
 * trip database makes its own schema by running its migrations, so a dump is only valid for the same migrations
 * (the dump carries the applied migration names; import refuses a dump from a newer schema).
 *
 * Export reads a table page by page (`LIMIT/OFFSET` by rowid), so a large database is a series of small RPCs
 * the caller loops over with the returned cursor. It is a consistent snapshot only if nothing writes between
 * calls; the caller pauses writes (task 1.7) or accepts that.
 */
import { MIGRATIONS_TABLE } from "./migrate";

export const CHUNK_BYTES = 1_000_000;
const PAGE_ROWS = 200;

export interface DumpChunk {
  table: string;
  columns: string[];
  rows: unknown[][];
}
export interface ExportCursor {
  table: number;
  offset: number;
}
export interface ExportPage {
  /** Null only when there is nothing (left) to export. */
  chunk: DumpChunk | null;
  /** Pass this to the next call; null when the export is complete. */
  next: ExportCursor | null;
  /** Migrations applied in this database, so a restore can check it is not loading data from a newer schema. */
  migrations: string[];
}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

/**
 * The tables holding trip data, in creation order (parents before children), without SQLite's and our own bookkeeping. The local simulator
 * keeps a table of its own in every object (`__miniflare_do_name`, one row), so without leaving it out no local trip would ever count as empty.
 */
export function dataTables(sql: SqlStorage): { name: string; withoutRowid: boolean }[] {
  return sql
    .exec(`SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name NOT LIKE '\\_trip\\_%' ESCAPE '\\' AND name NOT LIKE '\\_\\_miniflare\\_%' ESCAPE '\\' AND name <> '${MIGRATIONS_TABLE}' ORDER BY rowid`)
    .toArray()
    .map((r) => ({ name: r.name as string, withoutRowid: /without\s+rowid/i.test(String(r.sql)) }));
}

function encode(v: unknown): unknown {
  if (v instanceof ArrayBuffer) {
    let bin = "";
    for (const b of new Uint8Array(v)) bin += String.fromCharCode(b); // not fromCharCode(...bytes): that overflows the stack on a big value
    return { $blob: btoa(bin) };
  }
  return v;
}
function decode(v: unknown): unknown {
  if (v && typeof v === "object" && "$blob" in v) {
    const bin = atob(String((v as { $blob: string }).$blob));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0)).buffer;
  }
  return v;
}

export function exportPage(sql: SqlStorage, cursor: ExportCursor | null, migrations: string[], maxBytes = CHUNK_BYTES): ExportPage {
  const tables = dataTables(sql);
  let { table, offset } = cursor ?? { table: 0, offset: 0 };
  // Skip empty tables so a chunk is never empty unless the export is over.
  while (table < tables.length) {
    const t = tables[table];
    const rows: unknown[][] = [];
    let columns: string[] = [];
    let bytes = 0;
    let more = true;
    while (more && bytes < maxBytes) {
      const cur = sql.exec(`SELECT * FROM ${quote(t.name)} ORDER BY ${t.withoutRowid ? "1" : "rowid"} LIMIT ? OFFSET ?`, PAGE_ROWS, offset);
      columns = cur.columnNames;
      const page = [...cur.raw()];
      for (const row of page) {
        const enc = row.map(encode);
        rows.push(enc);
        bytes += JSON.stringify(enc).length;
      }
      offset += page.length;
      more = page.length === PAGE_ROWS;
    }
    if (rows.length === 0) {
      table++;
      offset = 0;
      continue;
    }
    const doneTable = !more;
    const next = doneTable ? (table + 1 < tables.length ? { table: table + 1, offset: 0 } : null) : { table, offset };
    return { chunk: { table: t.name, columns, rows }, next, migrations };
  }
  return { chunk: null, next: null, migrations };
}

/** Delete every row of every data table (children first), so an import replaces rather than merges. One transaction. */
export function clearData(sql: SqlStorage) {
  for (const t of dataTables(sql).reverse()) sql.exec(`DELETE FROM ${quote(t.name)}`);
}

/** Insert chunks with bound values. The caller wraps this in a transaction. Unknown tables or columns are refused. */
export function importChunks(sql: SqlStorage, chunks: DumpChunk[]) {
  const known = new Map(dataTables(sql).map((t) => [t.name, t]));
  for (const c of chunks) {
    if (!known.has(c.table)) throw new Error(`import: unknown table ${c.table}`);
    const have = new Set(sql.exec(`SELECT name FROM pragma_table_info(?)`, c.table).toArray().map((r) => r.name as string));
    for (const col of c.columns) if (!have.has(col)) throw new Error(`import: table ${c.table} has no column ${col}`);
    const stmt = `INSERT INTO ${quote(c.table)} (${c.columns.map(quote).join(",")}) VALUES (${c.columns.map(() => "?").join(",")})`;
    for (const row of c.rows) sql.exec(stmt, ...row.map(decode));
  }
}
