/**
 * A stand-in for `wrangler d1 execute` in the tests of the admin commands (scripts/trip-admin.test.ts, scripts/account-admin.test.ts):
 * the same `runSql` signature as scripts/trip-admin.ts, over an in-memory `node:sqlite` database that has the shared database's
 * migrations. D1 is SQLite, and the commands write plain SQL, so what they print and the rows they leave are the same; each
 * test file keeps one case on the real local D1 (wrangler) that proves the two agree. Not a test itself.
 */
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { APP_DIR } from "./content-root";

/** A new database with every migration of `app/migrations/` applied, in file order. */
export function migratedDatabase(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  const dir = join(APP_DIR, "migrations");
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) db.exec(readFileSync(join(dir, name), "utf8"));
  return db;
}

type RunSql = (sql: string, opts: { remote: boolean; persistTo?: string; json?: boolean }) => { status: number; stdout: string };

/**
 * An admin command's `main` run in this process against `db`, as its command line runs it: what it prints on stdout and
 * stderr, and its exit code (2 when it throws, as the command line's own handler does).
 */
export function runAdmin(main: (argv: string[], deps: { runSql: RunSql }) => number, argv: string[], db: DatabaseSync): { status: number; stdout: string; stderr: string } {
  const out: string[] = [];
  const err: string[] = [];
  const was = { log: console.log, error: console.error };
  console.log = (...a: unknown[]) => void out.push(a.join(" "));
  console.error = (...a: unknown[]) => void err.push(a.join(" "));
  try {
    return { status: main(argv, { runSql: standInRunSql(db) }), stdout: out.map((l) => `${l}\n`).join(""), stderr: err.map((l) => `${l}\n`).join("") };
  } catch (e) {
    err.push(e instanceof Error ? e.message : String(e));
    return { status: 2, stdout: out.map((l) => `${l}\n`).join(""), stderr: err.map((l) => `${l}\n`).join("") };
  } finally {
    console.log = was.log;
    console.error = was.error;
  }
}

/**
 * `runSql` over `db`: a read (`json`) answers like `wrangler d1 execute --json` (one result set with its rows), a write runs the
 * statements and answers nothing. A statement the database refuses is a non-zero status, as wrangler's is.
 */
export function standInRunSql(db: DatabaseSync): RunSql {
  return (sql, opts) => {
    if (opts.remote) throw new Error("the stand-in has no deployed database");
    try {
      if (opts.json) return { status: 0, stdout: `${JSON.stringify([{ results: db.prepare(sql).all(), success: true }])}\n` };
      db.exec(sql);
      return { status: 0, stdout: "" };
    } catch {
      return { status: 1, stdout: "" };
    }
  };
}
