/**
 * The stand-in gives each trip a copy of one migrated database instead of applying every migration again (roadmap T.14).
 * A copy must be the database the migrations make: the same objects in `sqlite_schema`, the same rows with the same
 * storage classes, the same AUTOINCREMENT counters.
 */
import type { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { TripDbCore } from "./trip-db/core";
import type { StorageLike } from "./trip-db/local-d1";
import { MIGRATIONS } from "./trip-db/migrations";
import { migratedCopy, NodeStorage, StandInStub, startMigrated } from "./trip-db/test-stand-in";
import { applyMigrations } from "./trip-db/migrate";

/** Everything a database holds: its objects, and each table's rows with the storage class of every value. */
function contents(db: DatabaseSync) {
  const objects = db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name").all() as { type: string; name: string; sql: string | null }[];
  const rows: Record<string, unknown[]> = {};
  for (const t of objects.filter((o) => o.type === "table")) {
    const cols = (db.prepare(`SELECT name FROM pragma_table_info('${t.name}')`).all() as { name: string }[]).map((c) => c.name);
    const list = cols.map((c) => `"${c}", typeof("${c}") AS "typeof ${c}"`).join(", ");
    // When a file was applied, and when a group of person columns was settled, are all that differ between two databases opened in turn.
    const when = t.name === "_trip_migrations" ? { applied_at: "" } : t.name === "_trip_people" ? { done_at: "" } : {};
    rows[t.name] = (db.prepare(`SELECT ${list} FROM "${t.name}" ORDER BY 1`).all() as Record<string, unknown>[]).map((r) => ({ ...r, ...when }));
  }
  return { objects: objects.map((o) => ({ ...o })), rows };
}

it("a trip's database copied from the migrated one is the database the migrations make", async () => {
  // What a trip's database is without the copy: an empty one, opened.
  const fromNothing = new NodeStorage();
  new TripDbCore(fromNothing as unknown as StorageLike, () => "nothing", () => MIGRATIONS).open();
  new StandInStub("first", () => MIGRATIONS); // the first use of a list makes the copy
  const copied = new StandInStub("second", () => MIGRATIONS);

  expect(migratedCopy(MIGRATIONS), "the full list has a copy").not.toBeNull();
  const want = contents(fromNothing.db);
  expect(want.objects.length).toBeGreaterThan(20);
  expect(contents(copied.storage.db)).toEqual(want);
  // Opening it applied nothing more, and it answers.
  expect(await copied.schemaVersion()).toMatchObject({ ok: true, value: { pending: [], latest: MIGRATIONS.at(-1)?.name } });
});

it("a list that fails is still applied file by file, and leaves the database at the last good file", async () => {
  const list = [{ name: "0001_ok.sql", sql: "CREATE TABLE kept (id TEXT PRIMARY KEY);" }, { name: "0002_bad.sql", sql: "CREATE TABLE broken (;" }];
  const stub = new StandInStub("failing", () => list);
  expect(migratedCopy(list)).toBeNull();
  expect(startMigrated(new NodeStorage(), list)).toBe(false);
  expect((stub.storage.db.prepare("SELECT name FROM _trip_migrations").all() as { name: string }[]).map((r) => r.name)).toEqual(["0001_ok.sql"]);
  expect(await stub.stmtAll({ sql: "SELECT 1", binds: [] })).toMatchObject({ ok: false });
});

it("a copy is not made twice over by its own triggers, and rows go in whatever order the tables were made", () => {
  // A trigger that writes a row for every insert, a row the migration itself inserted, and a child table made before its parent has rows.
  const list = [
    { name: "0001.sql", sql: "CREATE TABLE child (id INTEGER PRIMARY KEY AUTOINCREMENT, parent_id TEXT NOT NULL REFERENCES parent(id)); CREATE TABLE parent (id TEXT PRIMARY KEY); CREATE TABLE audit (what TEXT);" },
    { name: "0002.sql", sql: "CREATE TRIGGER parent_audit AFTER INSERT ON parent BEGIN INSERT INTO audit (what) VALUES (new.id); END; INSERT INTO parent (id) VALUES ('p'); INSERT INTO child (parent_id) VALUES ('p'); DELETE FROM child; INSERT INTO child (parent_id) VALUES ('p');" },
  ];
  const fromNothing = new NodeStorage();
  applyMigrations(fromNothing as unknown as StorageLike, list);
  const copied = new NodeStorage();
  expect(startMigrated(copied, list)).toBe(true);
  expect(contents(copied.db)).toEqual(contents(fromNothing.db));
  expect(copied.db.prepare("SELECT COUNT(*) AS n FROM audit").get()).toEqual({ n: 1 });
  // The copy still enforces its foreign keys afterwards.
  expect(() => copied.db.exec("INSERT INTO child (parent_id) VALUES ('nobody')")).toThrow(/FOREIGN KEY/);
});

it("a trip database with its own migration list is migrated from nothing", async () => {
  const list = [{ name: "0001.sql", sql: "CREATE TABLE only_here (id TEXT PRIMARY KEY);" }];
  const stub = new StandInStub("own-list", () => list);
  expect(await stub.schemaVersion()).toMatchObject({ ok: true, value: { latest: "0001.sql", pending: [] } });
  expect((stub.storage.db.prepare("SELECT applied_at FROM _trip_migrations").get() as { applied_at: string }).applied_at).not.toBe("");
});
