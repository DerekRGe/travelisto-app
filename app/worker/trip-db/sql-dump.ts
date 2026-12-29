/**
 * The export format of a trip database, and the checks around it (roadmap 1.7). One plain `.sql` file that
 * `sqlite3 trip.db < export.sql` loads, so an operator can inspect a backup with stock tools:
 *
 *   -- header comments: format, trip, exported-at, schema-version, one `-- migration:` per applied file, one
 *   -- `-- table: <name> <rows>` per table, and the consistency statement
 *   -- section: tables      CREATE TABLE statements (multi-line, as stored)
 *   -- section: data        one INSERT per row, each on ONE physical line (a newline inside text is written
 *                           'a'||char(10)||'b'), values written by SQLite's own quote(), so INTEGER, REAL, TEXT, BLOB
 *                           and NULL keep their storage class exactly
 *   -- section: indexes     CREATE INDEX / TRIGGER / VIEW (after the data, so no trigger fires while loading)
 *   COMMIT;
 *   -- end: rows=<n>        the footer: a file without it was cut short and is refused by import
 *
 * Import (the Worker reads the data section line by line, `parseInsert`) never runs the file's text as SQL: a
 * statement is limited to 100 KB, so a long value could not be a literal, and executing an uploaded file is a risk
 * for nothing. Each line is parsed with a strict grammar into typed cells that the Durable Object binds.
 *
 * Known limits: text containing a NUL byte is cut at the NUL by SQLite's quote(); a table's AUTOINCREMENT counter
 * (sqlite_sequence) is not carried, so after a restore a new row takes max(id)+1, not the old counter.
 */
export const FORMAT = "trip-db-sql/1";
export const SECTION_TABLES = "-- section: tables";
export const SECTION_DATA = "-- section: data";
export const SECTION_INDEXES = "-- section: indexes";

/** One person of the trip as the export names them: trip data holds account ids, which only mean something with the roster (trip_members, in the shared database). No address. */
export interface RosterLine {
  id: string;
  name: string;
  role: "owner" | "traveler" | "follower";
  left: boolean;
}
export interface DumpHeader {
  format: string;
  tripId: string;
  exportedAt: string;
  migrations: string[];
  tables: Record<string, number>;
  /** The trip's people when the file was made (`-- roster:` lines); absent from a file made by the Durable Object alone. */
  roster: RosterLine[];
}

/** The header lines that make an export self-describing: one JSON object per person. Placed before the first section. */
export const rosterText = (roster: readonly RosterLine[]) => roster.map((p) => `-- roster: ${JSON.stringify({ id: p.id, name: p.name, role: p.role, left: p.left })}\n`).join("");

export const quoteIdent = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** A value as quote() wrote it, on one line. */
export const oneLine = (literal: string) => literal.replaceAll("\n", "'||char(10)||'").replaceAll("\r", "'||char(13)||'");

export function headerText(h: Omit<DumpHeader, "roster">, consistency: string): string {
  const lines = [
    "-- trip-engine database export",
    `-- format: ${h.format}`,
    `-- trip: ${h.tripId}`,
    `-- exported-at: ${h.exportedAt}`,
    `-- schema-version: ${h.migrations.at(-1) ?? "none"}`,
    ...h.migrations.map((m) => `-- migration: ${m}`),
    ...Object.entries(h.tables).map(([t, n]) => `-- table: ${t} ${n}`),
    `-- consistency: ${consistency}`,
  ];
  return `${lines.join("\n")}\n`;
}

/** Read the header comments (the lines before the first section marker). Throws with the reason on anything wrong. */
export function parseHeader(lines: string[]): DumpHeader {
  const h: DumpHeader = { format: "", tripId: "", exportedAt: "", migrations: [], tables: {}, roster: [] };
  for (const l of lines) {
    let m: RegExpMatchArray | null;
    if ((m = l.match(/^-- format: (.+)$/))) h.format = m[1];
    else if ((m = l.match(/^-- trip: (.+)$/))) h.tripId = m[1];
    else if ((m = l.match(/^-- exported-at: (.+)$/))) h.exportedAt = m[1];
    else if ((m = l.match(/^-- migration: (.+)$/))) h.migrations.push(m[1]);
    else if ((m = l.match(/^-- table: (\S+) (\d+)$/))) h.tables[m[1]] = Number(m[2]);
    else if ((m = l.match(/^-- roster: (\{.*\})$/))) {
      try {
        const p = JSON.parse(m[1]) as RosterLine;
        if (typeof p.id === "string" && typeof p.name === "string") h.roster.push({ id: p.id, name: p.name, role: p.role, left: Boolean(p.left) });
      } catch {
        /* a roster line that does not parse is skipped: the data does not depend on it */
      }
    }
  }
  if (h.format !== FORMAT) throw new Error(`not a trip database export: expected format ${FORMAT}, found ${h.format || "none"}`);
  if (!h.tripId || !h.exportedAt || h.migrations.length === 0) throw new Error("the export header is incomplete (trip, exported-at and migrations are required)");
  return h;
}

/** One cell as it crosses to the Durable Object: text and null as themselves, the rest tagged so their storage class survives. */
export type Cell = null | string | { i: string } | { r: string } | { x: string };
export interface ParsedRow {
  table: string;
  columns: string[];
  cells: Cell[];
}

const HEAD = /^INSERT INTO "((?:[^"]|"")+)" \(((?:"(?:[^"]|"")+")(?:,"(?:[^"]|"")+")*)\) VALUES \(/;
const INT = /^-?\d+$/;
const REAL = /^-?(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?$/;
const HEX = /^[0-9a-fA-F]*$/;

/** Parse one INSERT line of the data section, strictly. Throws with the reason; never evaluates anything. */
export function parseInsert(line: string): ParsedRow {
  const head = HEAD.exec(line);
  if (!head) throw new Error("not an INSERT line of this export");
  const unq = (s: string) => s.slice(1, -1).replaceAll('""', '"');
  const columns = [...head[2].matchAll(/"((?:[^"]|"")+)"/g)].map((m) => m[1].replaceAll('""', '"'));
  const cells: Cell[] = [];
  let i = head[0].length;
  const end = line.length;
  const readString = (): string => {
    // at an opening quote
    let out = "";
    for (;;) {
      i++; // past the opening quote
      for (;;) {
        const q = line.indexOf("'", i);
        if (q === -1) throw new Error("unterminated string");
        out += line.slice(i, q);
        if (line[q + 1] === "'") {
          out += "'";
          i = q + 2;
        } else {
          i = q + 1;
          break;
        }
      }
      const nl = /^\|\|char\((10|13)\)\|\|'/.exec(line.slice(i, i + 16));
      if (!nl) return out;
      out += nl[1] === "10" ? "\n" : "\r";
      i += nl[0].length - 1; // leave i on the opening quote of the next piece
    }
  };
  for (;;) {
    const c = line[i];
    if (c === "'") cells.push(readString());
    else if ((c === "X" || c === "x") && line[i + 1] === "'") {
      const q = line.indexOf("'", i + 2);
      const hex = q === -1 ? "" : line.slice(i + 2, q);
      if (q === -1 || !HEX.test(hex) || hex.length % 2) throw new Error("bad blob literal");
      cells.push({ x: hex });
      i = q + 1;
    } else {
      let j = i;
      while (j < end && line[j] !== "," && line[j] !== ")") j++;
      const tok = line.slice(i, j);
      if (tok === "NULL") cells.push(null);
      else if (INT.test(tok)) cells.push({ i: tok });
      else if (REAL.test(tok)) cells.push({ r: tok });
      else throw new Error(`unexpected value ${tok.slice(0, 20)}`);
      i = j;
    }
    if (line[i] === ",") {
      i++;
      continue;
    }
    if (line[i] === ")" && line.slice(i) === ");") break;
    throw new Error("malformed values list");
  }
  if (cells.length !== columns.length) throw new Error("the number of values does not match the columns");
  return { table: head[1].replaceAll('""', '"'), columns, cells };
}

/** The statement and bind values for one parsed row: integers and reals go through CAST of their text, so int64 and REAL survive exactly. */
export function insertFor(row: ParsedRow): { sql: string; binds: unknown[] } {
  const binds: unknown[] = [];
  const marks = row.cells.map((c) => {
    if (c === null) return "NULL";
    if (typeof c === "string") {
      binds.push(c);
      return "?";
    }
    if ("i" in c) {
      binds.push(c.i);
      return "CAST(? AS INTEGER)";
    }
    if ("r" in c) {
      binds.push(c.r);
      return "CAST(? AS REAL)";
    }
    const bytes = new Uint8Array(c.x.length / 2);
    for (let k = 0; k < bytes.length; k++) bytes[k] = Number.parseInt(c.x.slice(k * 2, k * 2 + 2), 16);
    binds.push(bytes.buffer);
    return "?";
  });
  return { sql: `INSERT INTO ${quoteIdent(row.table)} (${row.columns.map(quoteIdent).join(",")}) VALUES (${marks.join(",")})`, binds };
}

// ---------- read-only ad-hoc SQL ----------

/** The statement with strings, quoted names and comments blanked, so keywords can be looked for in what is left. */
function blank(sql: string): string {
  let out = "";
  for (let i = 0; i < sql.length; ) {
    const c = sql[i];
    const two = sql.slice(i, i + 2);
    if (two === "--") {
      const e = sql.indexOf("\n", i);
      i = e === -1 ? sql.length : e;
      out += " ";
    } else if (two === "/*") {
      const e = sql.indexOf("*/", i + 2);
      if (e === -1) return `${out} \u0000unterminated`;
      i = e + 2;
      out += " ";
    } else if (c === "'" || c === '"' || c === "`" || c === "[") {
      const close = c === "[" ? "]" : c;
      let j = i + 1;
      for (;;) {
        const q = sql.indexOf(close, j);
        if (q === -1) return `${out} \u0000unterminated`;
        if (close !== "]" && sql[q + 1] === close) j = q + 2;
        else {
          j = q + 1;
          break;
        }
      }
      out += c === "'" ? " '' " : " x ";
      i = j;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

const PRAGMAS_NO_ARG = new Set(["table_list", "database_list", "page_count", "page_size", "freelist_count", "schema_version", "user_version", "integrity_check", "quick_check", "foreign_key_check", "compile_options", "collation_list", "function_list", "module_list", "pragma_list", "data_version", "encoding"]);
const PRAGMAS_ONE_ARG = new Set(["table_info", "table_xinfo", "index_list", "index_info", "index_xinfo", "foreign_key_list"]);
const FORBIDDEN = /\b(insert|update|delete|create|drop|alter|attach|detach|vacuum|reindex|analyze|savepoint|release|begin|commit|rollback)\b/i;
const REPLACE_STMT = /\breplace\b(?!\s*\()/i;

/** Is this one read-only statement? A first line of defence only: the Durable Object also runs it in a transaction it always rolls back. */
export function checkReadOnlySql(sql: string): { ok: true; sql: string } | { ok: false; reason: string } {
  const text = sql.trim();
  if (!text) return { ok: false, reason: "empty statement" };
  const b = blank(text);
  if (b.includes("\u0000unterminated")) return { ok: false, reason: "unterminated string or comment" };
  const trimmed = b.trim().replace(/;\s*$/, "");
  if (trimmed.includes(";")) return { ok: false, reason: "one statement only" };
  const first = /^\s*([a-z]+)/i.exec(trimmed)?.[1]?.toLowerCase();
  if (first === "pragma") {
    const m = /^\s*pragma\s+(?:main\.)?([a-z_]+)\s*(\(([^)]*)\))?\s*$/i.exec(trimmed);
    if (!m) return { ok: false, reason: "only a bare read-only PRAGMA is allowed (no assignment)" };
    const name = m[1].toLowerCase();
    if (!(PRAGMAS_NO_ARG.has(name) && !m[2]) && !(PRAGMAS_ONE_ARG.has(name) && m[2])) return { ok: false, reason: `PRAGMA ${name} is not on the read-only list` };
    return { ok: true, sql: text };
  }
  if (first === "explain") return { ok: true, sql: text };
  if (first === "select" || first === "with" || first === "values") {
    if (FORBIDDEN.test(trimmed) || REPLACE_STMT.test(trimmed)) return { ok: false, reason: "only SELECT, EXPLAIN and read-only PRAGMA are allowed" };
    return { ok: true, sql: text };
  }
  return { ok: false, reason: "only SELECT, EXPLAIN and read-only PRAGMA are allowed" };
}
