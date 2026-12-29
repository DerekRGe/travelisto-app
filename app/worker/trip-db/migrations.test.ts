/** The trip database opens itself: all of the app's migrations apply in a fresh Durable Object, once, in order. */
import { applyD1Migrations, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { type LogLine, setLogSink, setLogStrict } from "../../src/shared/log-core";
import { applyMigrations } from "./migrate";
import { isSharedOnly, MIGRATIONS } from "./migrations";
import { tripAdmin, tripDb, tripStub } from "./remote-d1";
import { splitSql } from "./split-sql";
import { BROKEN } from "./test-entry";

/** The same files a trip database applies, as wrangler read them for D1. */
const TRIP_D1_MIGRATIONS = env.D1_MIGRATIONS.filter((m) => !isSharedOnly(m.name));
const SCHEMA = "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT IN ('d1_migrations','_trip_migrations','_trip_people','_cf_KV') ORDER BY type, name";

describe("the bundled migrations", () => {
  it("are all of app/migrations, in order", () => {
    expect(MIGRATIONS.length).toBeGreaterThanOrEqual(48);
    expect(MIGRATIONS[0].name).toBe("0001_init.sql");
    // wrangler's own reader of the folder, less the shared-only files a trip database skips
    expect(MIGRATIONS.map((m) => m.name)).toEqual(TRIP_D1_MIGRATIONS.map((m) => m.name));
    expect(env.D1_MIGRATIONS.some((m) => isSharedOnly(m.name))).toBe(true);
    expect(MIGRATIONS.some((m) => isSharedOnly(m.name))).toBe(false);
    expect(MIGRATIONS.every((m) => m.sql.trim().length > 0)).toBe(true);
  });
});

describe("a fresh trip database", () => {
  it("applies every migration, records each, and has the same schema as the same files applied to D1", async () => {
    const version = await tripAdmin(env, "mig-fresh").schemaVersion();
    expect(version.applied.map((a) => a.name)).toEqual(MIGRATIONS.map((m) => m.name));
    expect(version.pending).toEqual([]);
    expect(version.latest).toBe(MIGRATIONS.at(-1)?.name);

    await applyD1Migrations(env.REFERENCE_DB, TRIP_D1_MIGRATIONS);
    const d1 = (await env.REFERENCE_DB.prepare(SCHEMA).all()).results;
    const doRows = (await tripDb(env, "mig-fresh").prepare(SCHEMA).all()).results;
    expect(d1.length).toBeGreaterThan(60);
    expect(doRows).toEqual(d1); // type, name, table and the full CREATE text identical
  });

  it("does not run anything again when opened a second time (object evicted, then re-created)", async () => {
    const before = await tripDb(env, "mig-fresh").prepare("SELECT name, applied_at FROM _trip_migrations ORDER BY name").all();
    await evictDurableObject(tripStub(env, "mig-fresh"));
    const after = await tripDb(env, "mig-fresh").prepare("SELECT name, applied_at FROM _trip_migrations ORDER BY name").all();
    expect(after.results).toEqual(before.results); // same applied_at: no file was re-applied
  });

  it("applies only the missing file when a later migration ships", async () => {
    const db = tripDb(env, "mig-late");
    await db.prepare("SELECT 1").all();
    const last = "0048_booking_due_on.sql"; // an old file that only adds a column: undone here, and the runner applies it again (a missing file is applied whenever it is found)
    await db.prepare("DELETE FROM _trip_migrations WHERE name=?").bind(last).run();
    await db.prepare("ALTER TABLE booking_reports DROP COLUMN due_on").run();
    await evictDurableObject(tripStub(env, "mig-late"));
    const version = await tripAdmin(env, "mig-late").schemaVersion();
    expect(version.pending).toEqual([]);
    expect(version.applied.map((a) => a.name)).toContain(last);
    expect(await db.prepare("SELECT due_on FROM booking_reports").all()).toMatchObject({ success: true }); // the column is back
  });
});

describe("a migration that fails", () => {
  const toggleEnv = { TRIP_DB: env.TRIP_DB_TOGGLE };
  const toggle = (id: string) => env.TRIP_DB_TOGGLE.get(env.TRIP_DB_TOGGLE.idFromName(id));

  it("leaves the database at the last good file, says which file and why, and does not hang", async () => {
    const lines: LogLine[] = [];
    setLogSink((l) => lines.push(l));
    setLogStrict(true); // the registry's own check: the event and its fields must be declared
    const stub = toggle("mig-broken");
    // Every call rejects with the error (a clear message, promptly), not a timeout or a generic reset.
    await expect(tripAdmin(toggleEnv, "mig-broken").schemaVersion()).rejects.toThrow(/migration 0999_broken\.sql failed.*no such table: no_such_table/);
    await expect(tripDb(toggleEnv, "mig-broken").prepare("SELECT 1").all()).rejects.toThrow(/trip database is not usable/);

    // State: every earlier file applied and recorded; the broken one left no table and no record.
    const state = await runInDurableObject(stub, (_inst, ctx) => ({
      recorded: ctx.storage.sql.exec("SELECT COUNT(*) AS n FROM _trip_migrations").one().n,
      broken: ctx.storage.sql.exec("SELECT COUNT(*) AS n FROM _trip_migrations WHERE name=?", BROKEN.name).one().n,
      halfDone: ctx.storage.sql.exec("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='half_done'").one().n,
    }));
    expect(state).toEqual({ recorded: MIGRATIONS.length, broken: 0, halfDone: 0 });

    // Logged once, through the log module, with the registered event and counts only (no SQL, no names).
    setLogSink(null);
    const failed = lines.filter((l) => l.event === "db.migration_failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ level: "error", fields: { applied: MIGRATIONS.length, pending: 1 } });
  });

  it("recovers on the next open once the migration is fixed", async () => {
    const stub = toggle("mig-broken");
    await runInDurableObject(stub, (_inst, ctx) => ctx.storage.kv.put("fixed", true));
    await evictDurableObject(stub);
    const version = await tripAdmin(toggleEnv, "mig-broken").schemaVersion();
    expect(version.latest).toBe(BROKEN.name);
    expect(version.pending).toEqual([]);
  });
});

describe("the runner takes its list as an input", () => {
  it("applies a given subset, and later the rest", async () => {
    const stub = env.SCRATCH.get(env.SCRATCH.idFromName("mig-subset"));
    const result = await runInDurableObject(stub, (_inst, ctx) => {
      const first = applyMigrations(ctx.storage, MIGRATIONS.slice(0, 5));
      const again = applyMigrations(ctx.storage, MIGRATIONS.slice(0, 7));
      return { first: first.applied.length, again: again.applied, skipped: again.skipped };
    });
    expect(result.first).toBe(5);
    expect(result.again).toEqual(MIGRATIONS.slice(5, 7).map((m) => m.name));
    expect(result.skipped).toBe(5);
  });
});

describe("statement splitting (why the runner does not hand a file to sql.exec whole)", () => {
  it("handles quotes, comments and trigger bodies", () => {
    expect(splitSql("CREATE TABLE a (x TEXT DEFAULT 'a;b'); -- tail\nINSERT INTO a VALUES ('it''s'); /* c; */ ")).toEqual(["CREATE TABLE a (x TEXT DEFAULT 'a;b')", "-- tail\nINSERT INTO a VALUES ('it''s')"]);
    expect(splitSql("CREATE TRIGGER t AFTER INSERT ON a BEGIN UPDATE a SET x=1; DELETE FROM a; END; SELECT 1;")).toEqual(["CREATE TRIGGER t AFTER INSERT ON a BEGIN UPDATE a SET x=1; DELETE FROM a; END", "SELECT 1"]);
    expect(splitSql("-- only a comment\n")).toEqual([]);
  });

  it("is still needed: workerd rejects some of our files whole (text ending in a comment)", async () => {
    const stub = env.SCRATCH.get(env.SCRATCH.idFromName("mig-whole"));
    const rejected = await runInDurableObject(stub, (_inst, ctx) => {
      const bad: string[] = [];
      for (const m of MIGRATIONS) {
        try {
          ctx.storage.transactionSync(() => {
            ctx.storage.sql.exec(m.sql);
            throw new Error("rollback-probe");
          });
        } catch (e) {
          if ((e as Error).message !== "rollback-probe") bad.push(m.name);
        }
        for (const s of splitSql(m.sql)) ctx.storage.sql.exec(s); // advance the schema for the next file
      }
      return bad;
    });
    expect(rejected.length).toBeGreaterThan(0); // if workerd stops rejecting these, the splitter can go
  });
});
