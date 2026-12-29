/**
 * The statement-execution contract of a trip database, with no dependency on the Durable Object runtime, so ONE
 * implementation runs in both places: inside the real `TripDatabase` object (workerd), and behind the Node test
 * harness's stand-in (test-stand-in.ts, over node:sqlite). A contract test (core.contract.test.ts) runs the same
 * assertions against both, so they cannot drift apart.
 *
 * Every method returns a `Result` (result.ts): errors are values across the boundary, not exceptions. The
 * Durable Object that wraps this is trip-database.ts; the Worker-side handles are remote-d1.ts.
 */
import { log } from "../log";
import { AdminOps, type BookmarkResult, type ExportCursor2, type ExportRowsPage, type ImportRow, type Pitr, type QueryResult } from "./admin-ops";
import { clearData, type DumpChunk, dataTables, type ExportCursor, type ExportPage, exportPage, importChunks } from "./dump";
import { type D1ResultShape, LocalD1, type StorageLike } from "./local-d1";
import { applyMigrations, MIGRATIONS_TABLE, type MigrationReport } from "./migrate";
import type { Migration } from "./migrations";
import { type ConvertReport, isGhost, PEOPLE_PENDING, type PeopleGroup, peopleBackfill, peopleIn, type RosterEntry, reassignPerson, settleEmptyGroups, pendingGroups } from "./people";
import { guard, type Result } from "./result";

export type Wire = { sql: string; binds: unknown[] };

export interface SchemaVersion {
  applied: { name: string; applied_at: string }[];
  latest: string | null;
  /** In this database's migration list but not applied. Empty when it is up to date. */
  pending: string[];
}
export interface TripStats {
  tables: Record<string, number>;
  rows: number;
  databaseSizeBytes: number;
}

type State = { kind: "new" } | { kind: "ready"; report: MigrationReport } | { kind: "failed"; error: Error };

export class TripDbCore {
  readonly #db: LocalD1;
  #state: State = { kind: "new" };
  /** Groups of person columns whose rows still hold names: nothing is read or written until the Worker converted them (people.ts). */
  #peopleWaiting: PeopleGroup[] = [];

  constructor(
    private readonly storage: StorageLike,
    /** The trip id the object was addressed with (`ctx.id.name`); `destroy` refuses any other. */
    private readonly name: () => string | undefined,
    /** The migrations this database applies, read each time so a subclass can change them. */
    private readonly migrations: () => readonly Migration[],
    /** Point-in-time recovery, when the platform has it (the Durable Object passes it; the Node stand-in and local dev do not). */
    pitr?: Pitr,
  ) {
    this.#db = new LocalD1(storage.sql, storage);
    this.#admin = new AdminOps(storage, name, () => this.#appliedNames(), pitr);
  }
  readonly #admin: AdminOps;
  #appliedNames(): string[] {
    return (this.storage.sql.exec(`SELECT name FROM ${MIGRATIONS_TABLE} ORDER BY name`).toArray() as { name: string }[]).map((r) => r.name);
  }

  /** Apply pending migrations. A failure is logged and kept: every later call answers with it. */
  open() {
    const list = this.migrations();
    try {
      this.#state = { kind: "ready", report: applyMigrations(this.storage, list) };
      this.#admin.detectImporting();
      this.#peopleWaiting = settleEmptyGroups(this.storage, new Set(this.#appliedNames()));
    } catch (e) {
      const applied = this.#appliedCount();
      log.error("db.migration_failed", e, { applied, pending: Math.max(0, list.length - applied) });
      this.#state = { kind: "failed", error: e instanceof Error ? e : new Error(String(e)) };
    }
  }
  #appliedCount(): number {
    try {
      return Number(this.storage.sql.exec(`SELECT COUNT(*) AS n FROM ${MIGRATIONS_TABLE}`).one().n);
    } catch {
      return 0;
    }
  }
  /** Every public method starts here: a database whose migration failed answers with that error. */
  #ready(duringImport = false, duringPeople = false): LocalD1 {
    if (this.#state.kind === "new") this.open();
    if (this.#state.kind === "failed") throw new Error(`trip database is not usable: ${this.#state.error.message}`);
    if (this.#peopleWaiting.length && !duringPeople) throw new Error(`${PEOPLE_PENDING}: ${this.#peopleWaiting.map((g) => g.name).join(",")}`);
    if (this.#admin.importing && !duringImport) throw new Error("trip database is being restored from an export (or one was interrupted): finish it with import, or abort it (docs/hosting/trip-database.md)");
    return this.#db;
  }
  /** Does this statement possibly change data? (Only used to decide whether to wait for an export's write hold.) */
  static mayWrite = (sql: string) => !/^\s*select\b/i.test(sql);

  // ---- what the D1-shaped handle calls ----
  stmtAll(w: Wire): Promise<Result<D1ResultShape>> {
    return guard(async () => {
      await this.#admin.writeGate(TripDbCore.mayWrite(w.sql));
      return this.#ready().prepare(w.sql).bind(...w.binds).all();
    });
  }
  stmtFirst(w: Wire, column?: string): Promise<Result<unknown>> {
    return guard(async () => {
      await this.#admin.writeGate(TripDbCore.mayWrite(w.sql));
      return this.#ready().prepare(w.sql).bind(...w.binds).first(column);
    });
  }
  stmtRaw(w: Wire): Promise<Result<unknown[][]>> {
    return guard(async () => {
      await this.#admin.writeGate(TripDbCore.mayWrite(w.sql));
      return this.#ready().prepare(w.sql).bind(...w.binds).raw();
    });
  }
  /** One call, one transaction: all statements or none. */
  stmtBatch(ws: Wire[]): Promise<Result<D1ResultShape[]>> {
    return guard(async () => {
      await this.#admin.writeGate(ws.some((w) => TripDbCore.mayWrite(w.sql)));
      const db = this.#ready();
      return db.batch(ws.map((w) => db.prepare(w.sql).bind(...w.binds)));
    });
  }
  stmtExec(sql: string): Promise<Result<{ count: number; duration: number }>> {
    return guard(async () => {
      await this.#admin.writeGate(true);
      return this.#ready().exec(sql);
    });
  }

  // ---- people (worker/trip-db/people.ts) ----
  /** The groups still waiting for the roster. Empty: nothing is pending and every statement runs. */
  peopleStatus(): Promise<Result<{ pending: string[]; done: string[] }>> {
    return guard(() => {
      this.#ready(false, true);
      const done = (this.storage.sql.exec("SELECT name FROM _trip_people ORDER BY name").toArray() as { name: string }[]).map((r) => r.name);
      return { pending: this.#peopleWaiting.map((g) => g.name), done };
    });
  }
  /**
   * Convert the person columns of every pending group from names (and emails) to ids with `roster`, all in one transaction; a no-op
   * when nothing is pending. `all: true` converts every group again: for the importer of a name-based trip. Idempotent.
   */
  peopleBackfill(roster: RosterEntry[], opts: { all?: boolean } = {}): Promise<Result<ConvertReport>> {
    return guard(() => {
      this.#ready(false, true);
      const applied = new Set(this.#appliedNames());
      const report = peopleBackfill(this.storage, roster, applied, opts);
      this.#peopleWaiting = pendingGroups(this.storage.sql, applied);
      return report;
    });
  }
  /** The placeholder people (`ghost:<name>`) that trip data still names: someone the conversion could not match to a member. An owner folds each into a real member. */
  placeholders(): Promise<Result<string[]>> {
    return guard(() => {
      this.#ready();
      return [...peopleIn(this.storage.sql)].filter(isGhost).sort();
    });
  }
  /** Fold one person id (usually a `ghost:` placeholder) into another everywhere trip data names a person. */
  reassignPerson(from: string, to: string): Promise<Result<ConvertReport>> {
    return guard(() => {
      this.#ready();
      return reassignPerson(this.storage, from, to);
    });
  }

  // ---- housekeeping ----
  schemaVersion(): Promise<Result<SchemaVersion>> {
    return guard(() => {
      this.#ready();
      const applied = this.storage.sql.exec(`SELECT name, applied_at FROM ${MIGRATIONS_TABLE} ORDER BY name`).toArray() as { name: string; applied_at: string }[];
      const have = new Set(applied.map((a) => a.name));
      return { applied, latest: applied.at(-1)?.name ?? null, pending: this.migrations().map((m) => m.name).filter((n) => !have.has(n)) };
    });
  }

  stats(): Promise<Result<TripStats>> {
    return guard(() => {
      this.#ready();
      const sql = this.storage.sql;
      const tables: Record<string, number> = {};
      let rows = 0;
      for (const t of dataTables(sql)) {
        const n = Number(sql.exec(`SELECT COUNT(*) AS n FROM "${t.name.replaceAll('"', '""')}"`).one().n);
        tables[t.name] = n;
        rows += n;
      }
      return { tables, rows, databaseSizeBytes: sql.databaseSize };
    });
  }

  exportPage(cursor: ExportCursor | null = null, maxBytes?: number): Promise<Result<ExportPage>> {
    return guard(() => {
      this.#ready();
      const names = (this.storage.sql.exec(`SELECT name FROM ${MIGRATIONS_TABLE} ORDER BY name`).toArray() as { name: string }[]).map((r) => r.name);
      return exportPage(this.storage.sql, cursor, names, maxBytes);
    });
  }

  importData(chunks: DumpChunk[], opts: { reset?: boolean } = {}): Promise<Result<{ rows: number }>> {
    return guard(() => {
      this.#ready();
      this.storage.transactionSync(() => {
        if (opts.reset) clearData(this.storage.sql);
        importChunks(this.storage.sql, chunks);
      });
      return { rows: chunks.reduce((n, c) => n + c.rows.length, 0) };
    });
  }

  // ---- operator tools (roadmap 1.7; admin-ops.ts) ----
  /** Start a consistent export: holds writes until `exportEnd` (or a minute). Returns the start of the file. */
  exportBegin() {
    return guard(() => {
      this.#ready();
      return this.#admin.exportBegin();
    });
  }
  exportRows(token: string, cursor: ExportCursor2 | null, maxBytes?: number): Promise<Result<ExportRowsPage>> {
    return guard(() => this.#admin.exportRows(token, cursor, maxBytes));
  }
  exportEnd(token: string) {
    return guard(() => this.#admin.exportEnd(token));
  }
  exportAbort(token: string) {
    return guard(() => this.#admin.exportAbort(token));
  }
  importBegin() {
    return guard(() => {
      this.#ready(true);
      return this.#admin.importBegin();
    });
  }
  importRows(rows: ImportRow[]) {
    return guard(() => this.#admin.importRows(rows));
  }
  importCommit(expected: Record<string, number>) {
    return guard(() => this.#admin.importCommit(expected));
  }
  importAbort() {
    return guard(() => {
      this.#ready(true);
      this.#admin.importAbort();
      return { aborted: true as const };
    });
  }
  query(sql: string, maxRows?: number, maxBytes?: number): Promise<Result<QueryResult>> {
    return guard(() => {
      this.#ready();
      return this.#admin.query(sql, maxRows, maxBytes);
    });
  }
  bookmark(atMs?: number): Promise<Result<BookmarkResult>> {
    return guard(() => {
      this.#ready();
      return this.#admin.bookmark(atMs);
    });
  }
  restore(bookmark: string, confirmTripId: string) {
    return guard(() => this.#admin.restore(bookmark, confirmTripId));
  }

  destroy(confirmTripId: string): Promise<Result<{ destroyed: true }>> {
    return guard(async () => {
      const name = this.name();
      if (!name || confirmTripId !== name) throw new Error("destroy refused: the confirmation must be this trip's id");
      await this.storage.deleteAll();
      this.#state = { kind: "new" };
      return { destroyed: true as const };
    });
  }
}
