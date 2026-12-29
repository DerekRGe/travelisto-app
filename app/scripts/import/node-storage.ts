/**
 * A Durable Object's storage over a `node:sqlite` database: just enough of `ctx.storage` for worker/trip-db/people.ts (the
 * conversion of names to account ids), which runs unchanged here. The Worker's own Node stand-in (worker/trip-db/test-stand-in.ts)
 * does the same but imports the migration bundle, which only Vite can build, so scripts run by tsx cannot use it.
 */
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { StorageLike } from "../../worker/trip-db/local-d1";

class Cursor {
  readonly rowsRead: number;
  constructor(
    private readonly rows: Record<string, unknown>[],
    private readonly cols: string[],
    readonly rowsWritten: number,
  ) {
    this.rowsRead = rows.length;
  }
  get columnNames() {
    return this.cols;
  }
  toArray() {
    return this.rows;
  }
  one() {
    if (this.rows.length !== 1) throw new Error(`Expected exactly one result from SQL query, but got ${this.rows.length} results.`);
    return this.rows[0];
  }
  *raw() {
    for (const r of this.rows) yield this.cols.map((c) => r[c]);
  }
}

export function nodeStorage(db: DatabaseSync): StorageLike {
  let depth = 0;
  return {
    sql: {
      exec: (query: string, ...binds: unknown[]) => {
        const st = db.prepare(query);
        const cols = st.columns().map((c) => c.name);
        if (cols.length === 0) return new Cursor([], [], Number(st.run(...(binds as SQLInputValue[])).changes));
        return new Cursor(st.all(...(binds as SQLInputValue[])).map((r) => ({ ...r })), cols, 0);
      },
      databaseSize: 0,
    },
    transactionSync<T>(fn: () => T): T {
      if (depth > 0) return fn();
      db.exec("BEGIN");
      depth++;
      try {
        const out = fn();
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      } finally {
        depth--;
      }
    },
    async deleteAll() {
      throw new Error("not used by the importer");
    },
  } as unknown as StorageLike;
}
