/**
 * What a trip database does for its operator (roadmap 1.7), inside the Durable Object: a consistent export,
 * an all-or-nothing import into an empty database, read-only ad-hoc queries and point-in-time recovery.
 * Plain code over `ctx.storage` (no Durable Object import), so the Node stand-in runs the same thing.
 *
 * CONSISTENCY OF AN EXPORT. A Durable Object runs one thing at a time but lets another call in whenever the current
 * one awaits, and an export larger than one RPC message is several calls. So `exportBegin` takes a write hold: while
 * it lasts, a statement that could change data waits (reads go on). `exportEnd` releases it; if the exporter dies,
 * the hold lapses on its own after HOLD_MS, and the next export call then fails ("expired") instead of returning a
 * file that mixes two moments. So an export that completes is a snapshot of one moment. The price: a write made
 * during an export waits for it (a few seconds at most for a normal trip).
 */
import { dataTables, clearData } from "./dump";
import { MIGRATIONS_TABLE } from "./migrate";
import { checkReadOnlySql, FORMAT, headerText, insertFor, oneLine, type ParsedRow, quoteIdent, SECTION_DATA, SECTION_INDEXES, SECTION_TABLES } from "./sql-dump";
import type { StorageLike } from "./local-d1";

/** How long a write hold may last without the exporter finishing. */
export const HOLD_MS = 60_000;
/** Rows read per SQL call while exporting. */
const PAGE_ROWS = 200;
/** Default size of one export page, and the most a caller may ask for (the RPC limit is 32 MiB). */
export const PAGE_BYTES = 1_000_000;
export const MAX_PAGE_BYTES = 8_000_000;
export const IMPORT_TABLE = "_trip_import";
/** Tables the 5-minute tick writes into a trip that holds nothing else (weather, exchange rates, marks): an import replaces them. */
export const TICK_TABLES: readonly string[] = ["meta", "fx_days", "fx_rates", "weather_forecasts", "request_days", "proposal_outcomes"]; // proposal_outcomes: the tick of an earlier release noted the sample plan's proposals in a trip with no plan of its own (an answer to a proposal is in `approvals`); fx_rates: until migration 0085; request_days: the usage count of requests (roadmap U.5d), written by any visit
export const QUERY_MAX_ROWS = 500;
export const QUERY_MAX_BYTES = 200_000;

export interface Pitr {
  getCurrentBookmark(): Promise<string>;
  getBookmarkForTime(ms: number): Promise<string>;
  /** Schedule the restore and restart the object; resolves with the bookmark that undoes it. */
  restore(bookmark: string): Promise<string>;
}

export interface ExportCursor2 {
  t: number;
  after: number | null;
}
export interface ExportRowsPage {
  text: string;
  next: ExportCursor2 | null;
  rows: number;
}
export type ImportCell = null | string | { i: string } | { r: string } | { x: string };
export interface ImportRow {
  table: string;
  columns: string[];
  cells: ImportCell[];
}
export interface QueryResult {
  columns: string[];
  rows: unknown[][];
  truncated: boolean;
}
export type BookmarkResult = { available: true; bookmark: string } | { available: false; reason: string };

const LOCAL_REASON = "point-in-time recovery is not available here (it exists only on a deployed Durable Object)";
class Rollback extends Error {}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

interface Hold {
  token: string;
  until: number;
  rows: number;
  released: Promise<void>;
  release: () => void;
}

export class AdminOps {
  /** True while an import is half done (or was interrupted): the database serves nothing until it is finished or aborted. */
  importing = false;
  #hold: Hold | null = null;

  constructor(
    private readonly storage: StorageLike,
    private readonly name: () => string | undefined,
    private readonly migrationNames: () => string[],
    private readonly pitr?: Pitr,
  ) {}

  get #sql() {
    return this.storage.sql;
  }

  /** After the migrations ran: is an import marker left over from an interrupted import? */
  detectImporting() {
    this.importing = this.#sql.exec(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='${IMPORT_TABLE}'`).one().n === 1;
  }

  /** Statements that might write wait here while an export holds the database. */
  async writeGate(mayWrite: boolean) {
    while (mayWrite && this.#hold) {
      const h = this.#hold;
      const ms = h.until - Date.now();
      if (ms <= 0) {
        this.#drop(h);
        break;
      }
      await Promise.race([h.released, sleep(ms)]);
    }
  }
  #drop(h: Hold) {
    if (this.#hold === h) this.#hold = null;
    h.release();
  }

  // ---------- export ----------
  #exportTables() {
    const tables = dataTables(this.#sql);
    for (const t of tables) if (t.withoutRowid) throw new Error(`export: table ${t.name} is WITHOUT ROWID, which the export does not support`);
    return [...tables, { name: MIGRATIONS_TABLE, withoutRowid: false }];
  }
  #columns(table: string): string[] {
    return (this.#sql.exec("SELECT name FROM pragma_table_info(?) ORDER BY cid", table).toArray() as { name: string }[]).map((r) => r.name);
  }

  /** Take the write hold, count every table, and return the start of the file. */
  exportBegin(): { token: string; head: string; tables: Record<string, number> } {
    if (this.importing) throw new Error("an import is unfinished on this trip database; finish or abort it first");
    if (this.#hold && this.#hold.until > Date.now()) throw new Error("another export of this trip database is in progress; try again in a minute");
    if (this.#hold) this.#drop(this.#hold);
    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    const token = crypto.randomUUID();
    this.#hold = { token, until: Date.now() + HOLD_MS, rows: 0, released, release };
    try {
      const tables: Record<string, number> = {};
      for (const t of this.#exportTables()) tables[t.name] = Number(this.#sql.exec(`SELECT COUNT(*) AS n FROM ${quoteIdent(t.name)}`).one().n);
      const creates = (this.#sql.exec(`SELECT sql FROM sqlite_master WHERE type='table' AND sql IS NOT NULL AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name NOT LIKE '\\_\\_miniflare\\_%' ESCAPE '\\' AND name <> '${IMPORT_TABLE}' ORDER BY rowid`).toArray() as { sql: string }[]).map((r) => `${r.sql};\n`);
      const names = this.migrationNames();
      const head =
        headerText({ format: FORMAT, tripId: this.name() ?? "", exportedAt: new Date().toISOString(), migrations: names, tables }, "snapshot; writes to this trip were held while it was exported") +
        `${SECTION_TABLES}\nPRAGMA foreign_keys=OFF;\nBEGIN;\n${creates.join("")}${SECTION_DATA}\n`;
      return { token, head, tables };
    } catch (e) {
      this.#drop(this.#hold);
      throw e;
    }
  }

  #live(token: string): Hold {
    const h = this.#hold;
    if (!h || h.token !== token) throw new Error("export expired or was never started: start again (consistency cannot be promised)");
    if (h.until <= Date.now()) {
      this.#drop(h);
      throw new Error("export expired: it took longer than the write hold allows, so the file would not be one moment's snapshot; start again");
    }
    return h;
  }

  /** The next page of INSERT lines, about `maxBytes` of text, in table order and rowid order. */
  exportRows(token: string, cursor: ExportCursor2 | null, maxBytes = PAGE_BYTES): ExportRowsPage {
    const h = this.#live(token);
    const limit = Math.min(Math.max(maxBytes, 1000), MAX_PAGE_BYTES);
    const tables = this.#exportTables();
    let { t, after } = cursor ?? { t: 0, after: null };
    let text = "";
    let rows = 0;
    while (t < tables.length && text.length < limit) {
      const name = tables[t].name;
      const cols = this.#columns(name);
      const sel = cols.map((c, k) => `quote(${quoteIdent(c)}) AS c${k}`).join(",");
      const prefix = `INSERT INTO ${quoteIdent(name)} (${cols.map(quoteIdent).join(",")}) VALUES (`;
      // Rows are read lazily and the loop stops as soon as the page is full, so a table of large rows never has
      // PAGE_ROWS of them in memory at once, and a page is never much over `limit` (one row over, at worst).
      const cur = this.#sql.exec(`SELECT rowid AS rid, ${sel} FROM ${quoteIdent(name)} WHERE rowid > ? ORDER BY rowid LIMIT ${PAGE_ROWS}`, after ?? -9223372036854775808);
      let got = 0;
      let full = false;
      for (const r of cur.raw() as Iterable<unknown[]>) {
        text += `${prefix}${r.slice(1).map((v) => oneLine(String(v))).join(",")});\n`;
        after = Number(r[0]);
        rows++;
        got++;
        if (text.length >= limit) {
          full = true;
          break;
        }
      }
      if (!full && got < PAGE_ROWS) {
        t++;
        after = null;
      }
    }
    h.rows += rows;
    return { text, next: t < tables.length ? { t, after } : null, rows };
  }

  /** The end of the file (indexes, triggers, views, COMMIT, footer), and release of the write hold. */
  exportEnd(token: string): { tail: string; rows: number } {
    const h = this.#live(token);
    const defs = (this.#sql.exec(`SELECT sql FROM sqlite_master WHERE type IN ('index','trigger','view') AND sql IS NOT NULL AND tbl_name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND tbl_name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND tbl_name NOT LIKE '\\_\\_miniflare\\_%' ESCAPE '\\' ORDER BY rowid`).toArray() as { sql: string }[]).map((r) => `${r.sql};\n`);
    const rows = h.rows;
    this.#drop(h);
    return { tail: `${SECTION_INDEXES}\n${defs.join("")}COMMIT;\n-- end: rows=${rows}\n`, rows };
  }
  /** Give the hold back without finishing (the exporter failed). */
  exportAbort(token: string) {
    if (this.#hold?.token === token) this.#drop(this.#hold);
  }

  // ---------- import ----------
  /** Refuse unless this database holds no data (tick-written tables aside), mark it as importing, and return the migrations it has applied. */
  importBegin(): { applied: string[] } {
    const sql = this.#sql;
    const resuming = this.importing;
    if (!resuming) {
      for (const t of dataTables(sql)) {
        // A proposal someone has dealt with (`applied_at`) is no longer only the timer's note.
        if (t.name === "proposal_outcomes" && Number(sql.exec("SELECT COUNT(*) AS n FROM proposal_outcomes WHERE applied_at IS NOT NULL").one().n) > 0) throw new Error("import refused: this trip database is not empty (proposal_outcomes has proposals already dealt with). Import goes into a new trip, or one that has never held data.");
        if (TICK_TABLES.includes(t.name)) continue;
        const n = Number(sql.exec(`SELECT COUNT(*) AS n FROM ${quoteIdent(t.name)}`).one().n);
        if (n > 0) throw new Error(`import refused: this trip database is not empty (${t.name} has ${n} rows). Import goes into a new trip, or one that has never held data.`);
      }
    }
    this.storage.transactionSync(() => {
      clearData(sql); // only the tick's own rows, or our own half-finished import
      sql.exec(`CREATE TABLE IF NOT EXISTS ${IMPORT_TABLE} (started_at TEXT NOT NULL)`);
      if (!resuming) sql.exec(`INSERT INTO ${IMPORT_TABLE} (started_at) VALUES (?)`, new Date().toISOString());
    });
    this.importing = true;
    return { applied: this.migrationNames() };
  }

  importRows(rows: ImportRow[]): number {
    if (!this.importing) throw new Error("no import is in progress");
    const known = new Map(dataTables(this.#sql).map((t) => [t.name, new Set(this.#columns(t.name))]));
    this.storage.transactionSync(() => {
      for (const r of rows) {
        const cols = known.get(r.table);
        if (!cols) throw new Error(`import: unknown table ${r.table}`);
        for (const c of r.columns) if (!cols.has(c)) throw new Error(`import: table ${r.table} has no column ${c}`);
        const { sql, binds } = insertFor(r as ParsedRow);
        this.#sql.exec(sql, ...binds);
      }
    });
    return rows.length;
  }

  /** Check the counts against the export's header, then open the database for use. A mismatch aborts the import (all or nothing). */
  importCommit(expected: Record<string, number>): { rows: number } {
    if (!this.importing) throw new Error("no import is in progress");
    let total = 0;
    const bad: string[] = [];
    for (const t of dataTables(this.#sql)) {
      const n = Number(this.#sql.exec(`SELECT COUNT(*) AS n FROM ${quoteIdent(t.name)}`).one().n);
      total += n;
      if (n !== (expected[t.name] ?? 0)) bad.push(`${t.name}: ${n} loaded, ${expected[t.name] ?? 0} in the header`);
    }
    if (bad.length) {
      this.importAbort();
      throw new Error(`import aborted, nothing kept: row counts differ from the export header (${bad.join("; ")})`);
    }
    this.#sql.exec(`DROP TABLE IF EXISTS ${IMPORT_TABLE}`);
    this.importing = false;
    return { rows: total };
  }

  /** Throw away what an import loaded so far and open the (empty) database again. */
  importAbort() {
    this.storage.transactionSync(() => {
      clearData(this.#sql);
      this.#sql.exec(`DROP TABLE IF EXISTS ${IMPORT_TABLE}`);
    });
    this.importing = false;
  }

  // ---------- read-only query ----------
  /**
   * Run one SELECT / EXPLAIN / read-only PRAGMA. Two layers: the statement is checked (sql-dump.ts), and it runs inside a
   * transaction that is ALWAYS rolled back, so even a statement the check missed cannot change anything. At most
   * `maxRows` rows and `maxBytes` of result come back, the rest is dropped (`truncated`).
   */
  query(text: string, maxRows = QUERY_MAX_ROWS, maxBytes = QUERY_MAX_BYTES): QueryResult {
    const checked = checkReadOnlySql(text);
    if (!checked.ok) throw new Error(`query refused: ${checked.reason}`);
    let out: QueryResult = { columns: [], rows: [], truncated: false };
    let wrote = false;
    try {
      this.storage.transactionSync(() => {
        const cur = this.#sql.exec(checked.sql);
        const columns = cur.columnNames;
        const rows: unknown[][] = [];
        let bytes = 0;
        let truncated = false;
        for (const r of cur.raw()) {
          const row = (r as unknown[]).map((v) => (v instanceof ArrayBuffer ? `<blob ${v.byteLength} bytes>` : v));
          bytes += JSON.stringify(row).length;
          if (rows.length >= maxRows || bytes > maxBytes) {
            truncated = true;
            break;
          }
          rows.push(row);
        }
        wrote = !truncated && cur.rowsWritten > 0;
        out = { columns, rows, truncated };
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
    if (wrote) throw new Error("query refused: the statement tried to write; it was rolled back");
    return out;
  }

  // ---------- point-in-time recovery ----------
  async bookmark(atMs?: number): Promise<BookmarkResult> {
    if (!this.pitr) return { available: false, reason: LOCAL_REASON };
    try {
      // Local development answers getCurrentBookmark() with a made-up value but refuses getBookmarkForTime() ("does not implement"):
      // asking for the time first makes "not available here" show up for both, as a restore would fail on it.
      const forTime = await this.pitr.getBookmarkForTime(atMs ?? Date.now());
      const bookmark = atMs === undefined ? await this.pitr.getCurrentBookmark() : forTime;
      // Local development answers a placeholder of zeros (the log PITR needs is not kept there): not a bookmark anyone can restore to.
      if (/^[0-]+$/.test(bookmark)) return { available: false, reason: LOCAL_REASON };
      return { available: true, bookmark };
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      if (/does not implement|not (implemented|supported|available)|unsupported|local/i.test(m)) return { available: false, reason: LOCAL_REASON };
      throw e;
    }
  }

  /** Schedule the restore (the object restarts into it). Needs the trip's own id as confirmation. Returns the bookmark that undoes it. */
  async restore(bookmark: string, confirmTripId: string): Promise<{ undoBookmark: string }> {
    const name = this.name();
    if (!name || confirmTripId !== name) throw new Error("restore refused: the confirmation must be this trip's id");
    if (!this.pitr) throw new Error("point-in-time recovery is not available here");
    return { undoBookmark: await this.pitr.restore(bookmark) };
  }
}
