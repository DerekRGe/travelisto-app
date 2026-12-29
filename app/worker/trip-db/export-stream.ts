/**
 * The export of one trip database as a byte stream (format: sql-dump.ts), and the reverse, an import from one.
 * Both work over `tripAdmin(env, tripId)` and keep memory to about one page, however big the database: the export is
 * pulled page by page (each page one RPC, `PAGE_BYTES` of text), the import pushes batches of rows.
 */
import { type ExportCursor2, PAGE_BYTES } from "./admin-ops";
import { MIGRATIONS_TABLE } from "./migrate";
import type { TripAdmin } from "./remote-d1";
import { type DumpHeader, parseHeader, parseInsert, type RosterLine, rosterText, SECTION_DATA, SECTION_INDEXES, SECTION_TABLES } from "./sql-dump";

export interface ExportSummary {
  rows: number;
  bytes: number;
  pages: number;
}

/**
 * A stream of the whole export. `onDone` runs once when the last byte was produced, `onFail` once if a page failed (the
 * stream then errors: the consumer sees a cut-off file with no `-- end:` footer, which import refuses).
 */
export function exportSqlStream(admin: TripAdmin, opts: { pageBytes?: number; onDone?: (s: ExportSummary) => void; onFail?: (e: unknown) => void; /** The trip's people (from the shared database): written into the header, so the file says who the ids in it are. */ roster?: readonly RosterLine[] } = {}): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  let token: string | null = null;
  let cursor: ExportCursor2 | null = null;
  const sum: ExportSummary = { rows: 0, bytes: 0, pages: 0 };
  let finished = false;
  const out = (c: ReadableStreamDefaultController<Uint8Array>, text: string) => {
    const b = enc.encode(text);
    sum.bytes += b.byteLength;
    c.enqueue(b);
  };
  const fail = async (c: ReadableStreamDefaultController<Uint8Array>, e: unknown) => {
    finished = true;
    if (token) await admin.exportAbort(token).catch(() => {});
    opts.onFail?.(e);
    c.error(e);
  };
  return new ReadableStream<Uint8Array>(
    {
      async pull(c) {
        try {
          if (finished) return;
          if (!token) {
            const begun = await admin.exportBegin();
            token = begun.token;
            out(c, opts.roster?.length ? begun.head.replace(`${SECTION_TABLES}\n`, `${rosterText(opts.roster)}${SECTION_TABLES}\n`) : begun.head);
            return;
          }
          if (cursor !== null || sum.pages === 0) {
            const page = await admin.exportRows(token, cursor, opts.pageBytes ?? PAGE_BYTES);
            sum.pages++;
            sum.rows += page.rows;
            if (page.text) out(c, page.text);
            cursor = page.next;
            if (cursor !== null) return;
          }
          const end = await admin.exportEnd(token);
          token = null;
          out(c, end.tail);
          finished = true;
          opts.onDone?.(sum);
          c.close();
        } catch (e) {
          await fail(c, e);
        }
      },
      async cancel() {
        finished = true;
        if (token) await admin.exportAbort(token).catch(() => {});
      },
    },
    { highWaterMark: 0 },
  );
}

export class ImportRefused extends Error {
  constructor(
    readonly status: 400 | 409,
    message: string,
  ) {
    super(message);
  }
}

export interface ImportSummary {
  rows: number;
  tables: number;
  header: DumpHeader;
}

const MAX_LINE = 64 * 1024 * 1024;
const BATCH_BYTES = 1_000_000;
const BATCH_ROWS = 500;

async function* lines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const dec = new TextDecoder();
  let buf = "";
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) !== -1) {
        yield buf.slice(0, nl).replace(/\r$/, "");
        buf = buf.slice(nl + 1);
      }
      if (buf.length > MAX_LINE) throw new ImportRefused(400, "a line of the file is longer than 64 MB: not a trip export");
    }
    buf += dec.decode();
    if (buf) yield buf;
  } finally {
    reader.releaseLock();
  }
}

/**
 * Load an export into an EMPTY trip database, all or nothing. Refuses (409) when the database holds data or the schema
 * versions disagree, and (400) when the file is not one export, is cut short, or has a bad line. Whatever goes wrong after
 * loading started, everything loaded is thrown away.
 */
export async function importSqlStream(admin: TripAdmin, body: ReadableStream<Uint8Array>): Promise<ImportSummary> {
  const head: string[] = [];
  let header: DumpHeader | null = null;
  let begun = false;
  let phase: "header" | "tables" | "data" | "indexes" = "header";
  let batch: Parameters<TripAdmin["importRows"]>[0] = [];
  let batchBytes = 0;
  let parsed = 0;
  let footer: number | null = null;
  const flush = async () => {
    if (batch.length) await admin.importRows(batch);
    batch = [];
    batchBytes = 0;
  };
  try {
    for await (const line of lines(body)) {
      if (phase === "header") {
        if (line === SECTION_TABLES) {
          try {
            header = parseHeader(head);
          } catch (e) {
            throw new ImportRefused(400, e instanceof Error ? e.message : String(e));
          }
          const { applied } = await admin.importBegin();
          begun = true;
          const same = header.migrations.length <= applied.length && header.migrations.every((m, i) => applied[i] === m);
          if (!same) throw new ImportRefused(409, `schema version differs: the export has ${header.migrations.at(-1)} (${header.migrations.length} migrations), this database has ${applied.at(-1)} (${applied.length}). An export loads only into the same or a newer schema, never an unrelated one`);
          phase = "tables";
        } else head.push(line);
        continue;
      }
      if (line === SECTION_DATA) phase = "data";
      else if (line === SECTION_INDEXES) phase = "indexes";
      else if (phase === "data" && line.startsWith("INSERT INTO ")) {
        let row: ReturnType<typeof parseInsert>;
        try {
          row = parseInsert(line);
        } catch (e) {
          throw new ImportRefused(400, `bad line ${parsed + 1} of the data section: ${e instanceof Error ? e.message : String(e)}`);
        }
        parsed++;
        if (row.table === MIGRATIONS_TABLE) continue; // bookkeeping: this database recorded its own migrations
        batch.push(row);
        batchBytes += line.length;
        if (batchBytes >= BATCH_BYTES || batch.length >= BATCH_ROWS) await flush();
      } else if (line.startsWith("-- end: rows=")) footer = Number(line.slice("-- end: rows=".length));
    }
    if (!header || !begun) throw new ImportRefused(400, "not a trip database export: no header and sections found");
    if (footer === null) throw new ImportRefused(400, "the file is cut short: it has no `-- end:` footer");
    if (footer !== parsed) throw new ImportRefused(400, `the footer says ${footer} rows but the file has ${parsed}`);
    await flush();
    const expected = { ...header.tables };
    delete expected[MIGRATIONS_TABLE];
    const done = await admin.importCommit(expected);
    return { rows: done.rows, tables: Object.keys(expected).length, header };
  } catch (e) {
    if (begun) await admin.importAbort().catch(() => {});
    throw e;
  }
}
