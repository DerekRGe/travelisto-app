/// <reference types="vite/client" />
/**
 * A stand-in for the shared database (`env.DB`, D1) in the Node test harness (worker/test-harness.ts): an in-memory
 * SQLite database (node:sqlite) behind the same D1-shaped adapter a trip's database uses (trip-db/local-d1.ts), with
 * every migration applied.
 *
 * Why not the real thing (roadmap T.15): the harness used wrangler's `getPlatformProxy`, which starts a workerd per
 * test file and makes `prepare` and `bind` blocking calls across to it. That was a fifth to a quarter of every Worker
 * test file's time, and in the pull-request gate six test workers and six workerd processes shared eight cores.
 *
 * What keeps it honest: worker/test-d1-contract.ts is one set of assertions run against this stand-in (project
 * `worker`) and against a real D1 inside workerd (project `trip-db`). The smoke tests and the browser journeys run
 * the whole app on a real D1.
 *
 * Each call takes one macrotask hop before it runs, like the network hop to D1: two requests in flight take turns
 * between their statements, which the tests of a race depend on. Results pass through `structuredClone`, so nothing
 * a caller changes reaches the database's own rows.
 *
 * Not imported by the Worker.
 */
import { type D1ResultShape, LocalD1, type LocalStatement, type StorageLike } from "./trip-db/local-d1";
import { MIGRATIONS_TABLE } from "./trip-db/migrate";
import type { Migration } from "./trip-db/migrations";
import { integralRealsInText, NodeStorage, startMigrated } from "./trip-db/test-stand-in";

const files = import.meta.glob("../migrations/*.sql", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
/** Every migration file, in order: the shared database applies them all (a trip's database skips `*.shared.sql`). */
export const SHARED_MIGRATIONS: readonly Migration[] = Object.entries(files)
  .map(([path, sql]) => ({ name: path.split("/").pop() as string, sql }))
  .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

const hop = async <T>(run: () => Promise<T>): Promise<T> => {
  await new Promise((r) => setImmediate(r));
  return structuredClone(await run());
};

class SharedStatement {
  constructor(
    readonly inner: LocalStatement,
    readonly of: SharedD1,
  ) {}
  bind(...values: unknown[]) {
    return new SharedStatement(this.inner.bind(...values), this.of);
  }
  all<T = Record<string, unknown>>() {
    return hop(() => this.inner.all<T>());
  }
  run() {
    return hop(() => this.inner.run());
  }
  first<T = Record<string, unknown>>(column?: string) {
    return hop(() => this.inner.first<T>(column));
  }
  raw<T = unknown[]>() {
    return hop(() => this.inner.raw<T>());
  }
}

class SharedD1 {
  constructor(private readonly local: LocalD1) {}
  prepare(query: string) {
    return new SharedStatement(this.local.prepare(query), this);
  }
  batch(statements: SharedStatement[]): Promise<D1ResultShape[]> {
    return hop(() => {
      if (statements.length === 0) return Promise.reject(new Error("D1_ERROR: No SQL statements detected."));
      // Anything but a statement of this database (a test's stand-in for a failing one, or another database's statement,
      // which would run outside this batch's transaction) fails the batch before anything runs.
      const inner = statements.map((s) => (s instanceof SharedStatement && s.of === this ? s.inner : null));
      if (inner.includes(null)) return Promise.reject(new Error("D1_ERROR: a batch takes statements prepared on this database"));
      return this.local.batch(inner as LocalStatement[]);
    });
  }
  exec(query: string) {
    return hop(() => this.local.exec(query));
  }
}

/**
 * A shared database with every migration applied, or with `migrations` (for a test of the stand-in itself).
 * `close()` frees it.
 */
export function sharedD1StandIn(migrations: readonly Migration[] = SHARED_MIGRATIONS): { db: D1Database; close: () => void; integralRealsInText: () => string[] } {
  const storage = new NodeStorage();
  if (!startMigrated(storage, migrations)) throw new Error("the shared database's migrations did not apply: run `npx vitest run --project trip-db worker/trip-db/migrations.test.ts` for the file that fails");
  // The record of applied files is a trip database's own table: D1 keeps its record elsewhere, and the harness never had one.
  storage.db.exec(`DROP TABLE IF EXISTS ${MIGRATIONS_TABLE}`);
  const local = new LocalD1(storage.sql, storage as unknown as StorageLike);
  return { db: new SharedD1(local) as unknown as D1Database, close: () => storage.db.close(), integralRealsInText: () => integralRealsInText(storage.db, "the shared database") };
}
