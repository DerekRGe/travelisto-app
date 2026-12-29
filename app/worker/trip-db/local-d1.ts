/**
 * A D1-shaped adapter over a Durable Object's SQLite (`ctx.storage.sql`). It runs INSIDE the Durable Object,
 * where `sql.exec` is synchronous, so code that later moves into the DO can use it with no hop
 * (`localDb(ctx)`); the Promises are only there because D1's shape is async. Outside the DO use `tripDb()`
 * (remote-d1.ts), which forwards each statement, or a whole batch, by RPC to the DO that runs this.
 *
 * Covered: prepare, bind, all, first (with and without a column), run, raw, batch, exec.
 * Not covered: withSession, dump, `meta.duration` and `size_after` (reported as 0).
 */
import { splitSql } from "./split-sql";

/** What the database layer needs of a Durable Object's storage; the Node stand-in (test-stand-in.ts) provides the same over node:sqlite. */
export type StorageLike = Pick<DurableObjectStorage, "sql" | "transactionSync" | "deleteAll">;

export type Binds = unknown[];

export interface D1Meta {
  duration: number;
  changes: number;
  last_row_id: number;
  changed_db: boolean;
  size_after: number;
  rows_read: number;
  rows_written: number;
}
export interface D1ResultShape<T = Record<string, unknown>> {
  success: true;
  results: T[];
  meta: D1Meta;
}

const DML = /^\s*(?:insert|update|delete|replace|with)\b/i;

/** D1's bind rules: `undefined` is an error (a bug that would otherwise write NULL), booleans are stored as 0/1. */
export function checkBinds(binds: Binds): Binds {
  return binds.map((b) => {
    if (b === undefined) throw new Error("D1_TYPE_ERROR: Type 'undefined' not supported for value 'undefined'");
    if (typeof b === "boolean") return b ? 1 : 0;
    return b;
  });
}

export class LocalStatement {
  constructor(
    readonly db: LocalD1,
    readonly query: string,
    readonly params: Binds = [],
  ) {}

  bind(...values: unknown[]): LocalStatement {
    return new LocalStatement(this.db, this.query, checkBinds(values));
  }
  /** The synchronous core: a batch runs these inside one transactionSync. */
  execSync(): D1ResultShape {
    return this.db.executeSync(this.query, this.params);
  }
  async all<T = Record<string, unknown>>(): Promise<D1ResultShape<T>> {
    return this.execSync() as unknown as D1ResultShape<T>;
  }
  async run(): Promise<D1ResultShape> {
    return this.execSync();
  }
  async first<T = Record<string, unknown>>(column?: string): Promise<T | unknown | null> {
    const row = this.execSync().results[0];
    if (!row) return null;
    return column === undefined ? row : (row[column] ?? null);
  }
  async raw<T = unknown[]>(): Promise<T[]> {
    return [...this.db.sql.exec(this.query, ...this.params).raw()] as T[];
  }
}

export class LocalD1 {
  constructor(
    readonly sql: SqlStorage,
    private readonly storage: Pick<DurableObjectStorage, "transactionSync">,
  ) {}

  prepare(query: string): LocalStatement {
    return new LocalStatement(this, query);
  }

  executeSync(query: string, params: Binds): D1ResultShape {
    const cur = this.sql.exec(query, ...params);
    const results = cur.toArray() as Record<string, unknown>[]; // consume first: rowsWritten is final after that
    let changes = 0;
    let lastRowId = 0;
    if (DML.test(query)) {
      const m = this.sql.exec("SELECT changes() AS c, last_insert_rowid() AS r").one() as { c: number; r: number };
      changes = m.c;
      lastRowId = m.r;
    }
    return { success: true, results, meta: { duration: 0, changes, last_row_id: lastRowId, changed_db: cur.rowsWritten > 0, size_after: 0, rows_read: cur.rowsRead, rows_written: cur.rowsWritten } };
  }

  /** All-or-nothing: a statement that throws rolls back every earlier one in the batch, as D1 does. */
  async batch(statements: LocalStatement[]): Promise<D1ResultShape[]> {
    return this.storage.transactionSync(() => statements.map((s) => s.execSync()));
  }

  /** D1's exec(): several statements, no binds; one transaction; returns `{count, duration}`, not rows. */
  async exec(query: string): Promise<{ count: number; duration: number }> {
    const statements = splitSql(query);
    this.storage.transactionSync(() => {
      for (const s of statements) this.sql.exec(s).toArray();
    });
    return { count: statements.length, duration: 0 };
  }
}

/** For code that runs inside the Durable Object: `localDb(this.ctx)`. Typed as D1 (the one cast of this kind in this file). */
export function localDb(ctx: Pick<DurableObjectState, "storage">): D1Database {
  return new LocalD1(ctx.storage.sql, ctx.storage) as unknown as D1Database;
}
