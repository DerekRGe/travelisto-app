/**
 * The self-upgrading migration runner of a trip's Durable Object. It takes the migration list as an input, so a
 * later task can give a trip database only the files that belong to it (the shared tables stay in D1).
 *
 * Each file and its record in `_trip_migrations` commit together in one `transactionSync`, so a file that fails
 * leaves the database exactly at the last good file and nothing half applied. Statements are split here
 * (split-sql.ts) because workerd's `sql.exec` rejects text that ends in a comment, which four files do.
 * Idempotent: a file recorded as applied is never run again.
 */
import type { Migration } from "./migrations";
import { splitSql } from "./split-sql";

export const MIGRATIONS_TABLE = "_trip_migrations";

export interface MigrationReport {
  /** Files this call applied, in order. */
  applied: string[];
  /** Files already recorded before this call. */
  skipped: number;
}

/** A migration file failed. `appliedBefore` is what this run applied first: the database is at the last of those or earlier. */
export class MigrationError extends Error {
  constructor(
    readonly file: string,
    readonly reason: unknown,
    readonly appliedBefore: string[],
  ) {
    super(`migration ${file} failed (every earlier file stays applied, this one left no trace): ${reason instanceof Error ? reason.message : String(reason)}`);
    this.name = "MigrationError";
  }
}

export function applyMigrations(storage: Pick<DurableObjectStorage, "sql" | "transactionSync">, migrations: readonly Migration[]): MigrationReport {
  const sql = storage.sql;
  sql.exec(`CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)`);
  const done = new Set(sql.exec(`SELECT name FROM ${MIGRATIONS_TABLE}`).toArray().map((r) => r.name as string));
  const applied: string[] = [];
  for (const m of migrations) {
    if (done.has(m.name)) continue;
    try {
      storage.transactionSync(() => {
        for (const stmt of splitSql(m.sql)) sql.exec(stmt);
        sql.exec(`INSERT INTO ${MIGRATIONS_TABLE} (name, applied_at) VALUES (?, ?)`, m.name, new Date().toISOString());
      });
    } catch (e) {
      throw new MigrationError(m.name, e, applied);
    }
    applied.push(m.name);
  }
  return { applied, skipped: done.size };
}
