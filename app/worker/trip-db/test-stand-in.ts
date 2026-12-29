/**
 * A stand-in `TRIP_DB` namespace for the Node test harness (worker/test-harness.ts), which cannot host a Durable
 * Object. Each trip id gets its own in-memory SQLite database (node:sqlite), so two trips in one test are really
 * isolated, and each stub answers the same RPC contract as the real object because it runs the SAME code: the
 * `TripDbCore` of core.ts over a storage adapter that behaves like a Durable Object's (`sql.exec` binds every JS
 * number as a REAL, `transactionSync`, `deleteAll`). core.contract.test.ts runs one set of assertions against both.
 *
 * Not imported by the Worker. Arguments and results pass through `structuredClone`, as they do across RPC, so a
 * value that could not cross the real boundary fails here too.
 */
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { TripDbCore } from "./core";
import type { StorageLike } from "./local-d1";
import { applyMigrations } from "./migrate";
import { MIGRATIONS, type Migration } from "./migrations";

class Cursor {
  rowsRead = 0;
  rowsWritten = 0;
  constructor(private readonly rows: Record<string, unknown>[], private readonly cols: string[], changes: number) {
    this.rowsRead = rows.length;
    this.rowsWritten = changes;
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

/** The part of a Durable Object's `ctx.storage` the database layer uses, over node:sqlite. */
export class NodeStorage {
  readonly db = new DatabaseSync(":memory:");
  #depth = 0;

  readonly sql = {
    exec: (query: string, ...rawBinds: unknown[]) => {
      const binds = rawBinds.map((b) => (b instanceof ArrayBuffer ? new Uint8Array(b) : b)); // a Durable Object takes an ArrayBuffer; node:sqlite wants a view
      const st = this.db.prepare(query);
      const cols = st.columns().map((c) => c.name);
      if (cols.length === 0) {
        const r = st.run(...(binds as SQLInputValue[]));
        return new Cursor([], [], Number(r.changes));
      }
      const rows = st.all(...(binds as SQLInputValue[])).map((r) => ({ ...r }));
      return new Cursor(rows, cols, 0);
    },
    get databaseSize() {
      return 0;
    },
  } as unknown as StorageLike["sql"];

  transactionSync<T>(fn: () => T): T {
    if (this.#depth > 0) return fn();
    this.db.exec("BEGIN");
    this.#depth++;
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    } finally {
      this.#depth--;
    }
  }

  async deleteAll() {
    for (const r of this.db.prepare("SELECT name, type FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").all() as { name: string; type: string }[]) {
      if (r.type === "table") this.db.exec(`DROP TABLE IF EXISTS "${r.name}"`);
    }
  }
}

/**
 * A migrated database to copy: what `sqlite_schema` holds after every migration of one list, and the rows the
 * migrations left behind. A Worker test gives every trip a new database before each test (the harness's `reset()`),
 * and applying 97 migrations to each was a third of a test file's time (roadmap T.14). The list is applied once per
 * test process; every later database of the same list starts as a copy, and `TripDbCore.open()` then finds every
 * file recorded and applies nothing. test-stand-in.test.ts holds a copy to a database migrated from nothing.
 */
interface Migrated {
  /** Every `CREATE TABLE`, in the order they were made. */
  tables: string;
  /** Every other `CREATE` (indexes, triggers, views), run after the rows are in: a trigger must not fire for a row the migrations already answered. */
  rest: string;
  rows: { insert: string; values: SQLInputValue[][] }[];
}
const migrated = new WeakMap<readonly Migration[], Migrated | null>();
const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** The migrated copy of `list`, made on first use. null: the list does not apply cleanly, so its database is migrated the ordinary way and fails the ordinary way. Anything else that goes wrong here throws: a copy quietly not made would only show as a slow suite. */
export function migratedCopy(list: readonly Migration[]): Migrated | null {
  const known = migrated.get(list);
  if (known !== undefined) return known;
  let made: Migrated | null = null;
  const from = new NodeStorage();
  try {
    let applied = true;
    try {
      applyMigrations(from as unknown as StorageLike, list);
    } catch {
      applied = false; // each database of this list is migrated file by file, and reports the failure itself
    }
    const objects = from.db.prepare("SELECT type, name, sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all() as { type: string; name: string; sql: string }[];
    // A virtual table makes tables of its own that a copy would make twice: such a list is migrated the ordinary way too.
    if (applied && !objects.some((o) => /^CREATE\s+VIRTUAL\b/i.test(o.sql))) {
      // The counters of AUTOINCREMENT columns are rows too (the table itself is made by SQLite).
      const counters = from.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='sqlite_sequence'").get() ? ["sqlite_sequence"] : [];
      const rows = [...objects.filter((o) => o.type === "table").map((o) => o.name), ...counters].flatMap((table) => {
        const cols = (from.db.prepare("SELECT name FROM pragma_table_info(?)").all(table) as { name: string }[]).map((c) => c.name);
        const read = from.db.prepare(`SELECT ${cols.map(quoted).join(",")} FROM ${quoted(table)}`);
        // Whole numbers are read as BigInt and go back in as integers: read as JS numbers they would be bound as REAL.
        read.setReadBigInts(true);
        const values = (read.all() as Record<string, SQLInputValue>[]).map((r) => cols.map((c) => r[c]));
        return values.length ? [{ insert: `INSERT INTO ${quoted(table)} (${cols.map(quoted).join(",")}) VALUES (${cols.map(() => "?").join(",")})`, values }] : [];
      });
      const text = (kept: typeof objects) => kept.map((o) => `${o.sql};`).join("\n");
      made = { tables: text(objects.filter((o) => o.type === "table")), rest: text(objects.filter((o) => o.type !== "table")), rows };
    }
  } finally {
    from.db.close();
  }
  migrated.set(list, made);
  return made;
}

/** Make an empty database the copy of `list`'s migrated one. false: the list has no copy, and the database is left empty. */
export function startMigrated(storage: NodeStorage, list: readonly Migration[]): boolean {
  const copy = migratedCopy(list);
  if (!copy) return false;
  // Rows go in before any foreign key is looked at, in whatever order the tables were made.
  storage.db.exec("PRAGMA foreign_keys=OFF");
  try {
    storage.transactionSync(() => {
      storage.db.exec(copy.tables);
      for (const t of copy.rows) {
        // Copying a table's rows already made its counter: the migrated one replaces it.
        if (t.insert.startsWith('INSERT INTO "sqlite_sequence"')) storage.db.exec("DELETE FROM sqlite_sequence");
        const insert = storage.db.prepare(t.insert);
        for (const v of t.values) insert.run(...v);
      }
      storage.db.exec(copy.rest);
    });
  } finally {
    storage.db.exec("PRAGMA foreign_keys=ON");
  }
  return true;
}

/** The RPC surface of TripDatabase, answered in-process. */
export class StandInStub {
  readonly storage = new NodeStorage();
  readonly core: TripDbCore;
  constructor(name: string, migrations: () => readonly Migration[]) {
    // Only the app's own list is copied: a test that passes its own migrations is about migrating, and gets it from nothing.
    if (migrations() === MIGRATIONS) startMigrated(this.storage, MIGRATIONS);
    this.core = new TripDbCore(this.storage as unknown as StorageLike, () => name, migrations);
    this.core.open();
  }
  stmtAll = this.#rpc("stmtAll");
  stmtFirst = this.#rpc("stmtFirst");
  stmtRaw = this.#rpc("stmtRaw");
  stmtBatch = this.#rpc("stmtBatch");
  stmtExec = this.#rpc("stmtExec");
  peopleStatus = this.#rpc("peopleStatus");
  peopleBackfill = this.#rpc("peopleBackfill");
  reassignPerson = this.#rpc("reassignPerson");
  placeholders = this.#rpc("placeholders");
  schemaVersion = this.#rpc("schemaVersion");
  stats = this.#rpc("stats");
  exportPage = this.#rpc("exportPage");
  importData = this.#rpc("importData");
  destroy = this.#rpc("destroy");
  exportBegin = this.#rpc("exportBegin");
  exportRows = this.#rpc("exportRows");
  exportEnd = this.#rpc("exportEnd");
  exportAbort = this.#rpc("exportAbort");
  importBegin = this.#rpc("importBegin");
  importRows = this.#rpc("importRows");
  importCommit = this.#rpc("importCommit");
  importAbort = this.#rpc("importAbort");
  query = this.#rpc("query");
  bookmark = this.#rpc("bookmark");
  restore = this.#rpc("restore");

  #rpc<K extends keyof TripDbCore & string>(method: K): TripDbCore[K] {
    // One macrotask hop per call, like the network hop of a real RPC: two requests in flight take turns between their
    // statements, as they do against the real object (tests of a race depend on it).
    return (async (...args: unknown[]) => {
      const sent = structuredClone(args);
      await new Promise((r) => setImmediate(r));
      return structuredClone(await (this.core[method] as (...a: unknown[]) => unknown)(...sent));
    }) as unknown as TripDbCore[K];
  }
}

/** Whole numbers that were bound as numbers into TEXT columns of one database (see `StandInNamespace.integralRealsInText`). `where` names it in the message. */
export function integralRealsInText(db: DatabaseSync, where: string): string[] {
  const hits: string[] = [];
  for (const t of db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_%' ESCAPE '\\'").all() as { name: string }[]) {
    for (const c of db.prepare(`SELECT name, type FROM pragma_table_info('${t.name}')`).all() as { name: string; type: string }[]) {
      if (!/CHAR|CLOB|TEXT/i.test(c.type)) continue;
      const hit = db.prepare(`SELECT "${c.name}" AS v FROM "${t.name}" WHERE typeof("${c.name}")='text' AND "${c.name}" GLOB '*[0-9].0' AND "${c.name}" NOT GLOB '*[^0-9.-]*' LIMIT 1`).get() as { v: string } | undefined;
      if (hit) hits.push(`${t.name}.${c.name} of ${where} holds '${hit.v}': a whole number was bound into a TEXT column (bind String(n))`);
    }
  }
  return hits;
}

/**
 * A `TRIP_DB` namespace: `idFromName(id)` then `get()` gives the stub of that trip's own database, created on first
 * use. `hooks.beforeStatement` lets the harness inject failures and holds into trip-database statements.
 */
export class StandInNamespace {
  readonly stubs = new Map<string, StandInStub>();
  /** Ids that were addressed, in order (so a test can show an unknown hostname touched no database). */
  readonly touched: string[] = [];
  constructor(private readonly migrations: () => readonly Migration[] = () => MIGRATIONS) {}

  /**
   * Whole numbers that were bound as numbers into TEXT columns: they are stored as '1.0' (a Durable Object, and D1,
   * bind every JS number as a REAL), which no reader of that column expects. Code must write `String(n)` there.
   * The harness checks this after every test, so a new call site that does it fails the test that reaches it.
   */
  integralRealsInText(): string[] {
    return [...this.stubs].flatMap(([id, stub]) => integralRealsInText(stub.storage.db, `trip ${id}`));
  }

  idFromName(name: string) {
    return { name, toString: () => `standin:${name}` };
  }
  get(id: { name: string }) {
    this.touched.push(id.name);
    let s = this.stubs.get(id.name);
    if (!s) this.stubs.set(id.name, (s = new StandInStub(id.name, this.migrations)));
    return s;
  }
}
