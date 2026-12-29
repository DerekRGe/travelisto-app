/**
 * What the Worker relies on from the shared database (D1), as assertions. ONE body, run twice, so the two cannot
 * drift apart (roadmap T.15):
 *
 *   worker/trip-db/d1.contract.test.ts          against a real D1, inside workerd (project `trip-db`)
 *   worker/shared-d1-stand-in.contract.test.ts  against the Node harness's stand-in (worker/test-shared-d1.ts), project `worker`
 *
 * It covers what a stand-in could get wrong: the shape of each answer, the counts in `meta` the Worker reads
 * (`changes`, `last_row_id`, `changed_db`), how values are bound and read back, a batch being all or nothing, foreign
 * keys, and the words of the errors the Worker matches on. Add a case here when the Worker starts to rely on
 * something new.
 *
 * Known to differ, and left out: a whole number of sixteen digits bound into a TEXT column reads back as
 * '9007199254740991.0' from D1 and as '9.00719925474099e+15' from node:sqlite. No code may bind a whole number into a
 * TEXT column at all (the harness fails a test whose code does: `integralRealsInText`).
 *
 * Imports nothing from `cloudflare:*`, so both runners can load it. Its tables are its own (`d1c_…`).
 */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

const TABLES = [
  "CREATE TABLE IF NOT EXISTS d1c_parent (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE)",
  "CREATE TABLE IF NOT EXISTS d1c_child (id INTEGER PRIMARY KEY AUTOINCREMENT, parent_id TEXT NOT NULL REFERENCES d1c_parent(id) ON DELETE CASCADE, note TEXT)",
  "CREATE TABLE IF NOT EXISTS d1c_probe (k TEXT PRIMARY KEY, t TEXT, i INTEGER, r REAL, n)",
];

export function describeD1Contract(label: string, db: D1Database) {
  describe(`shared database contract: ${label}`, () => {
    beforeAll(async () => {
      await db.batch(TABLES.map((sql) => db.prepare(sql)));
    });
    beforeEach(async () => {
      await db.batch(["DELETE FROM d1c_child", "DELETE FROM d1c_parent", "DELETE FROM d1c_probe", "DELETE FROM sqlite_sequence WHERE name='d1c_child'"].map((sql) => db.prepare(sql)));
    });
    const parent = (id: string, name = id) => db.prepare("INSERT INTO d1c_parent (id,name) VALUES (?,?)").bind(id, name);

    it("answers all, first, first(column), run and raw in D1's shapes", async () => {
      await db.batch([parent("a", "Ana"), parent("b", "Bo")]);
      const all = await db.prepare("SELECT id,name FROM d1c_parent ORDER BY id").all();
      expect(all.success).toBe(true);
      expect(all.results).toEqual([{ id: "a", name: "Ana" }, { id: "b", name: "Bo" }]);
      expect(await db.prepare("SELECT id,name FROM d1c_parent ORDER BY id").raw()).toEqual([["a", "Ana"], ["b", "Bo"]]);
      expect(await db.prepare("SELECT * FROM d1c_parent WHERE id=?").bind("b").first()).toEqual({ id: "b", name: "Bo" });
      expect(await db.prepare("SELECT name FROM d1c_parent WHERE id=?").bind("b").first("name")).toBe("Bo");
      expect(await db.prepare("SELECT 1 FROM d1c_parent WHERE id=?").bind("nobody").first()).toBeNull();
      expect((await db.prepare("SELECT id FROM d1c_parent WHERE id='a'").run()).results).toEqual([{ id: "a" }]); // run() on a SELECT still carries rows
      expect((await db.prepare("SELECT id FROM d1c_parent WHERE id='nobody'").all()).results).toEqual([]);
    });

    it("counts what a write changed, and gives the new row's id", async () => {
      await parent("a").run();
      const first = await db.prepare("INSERT INTO d1c_child (parent_id,note) VALUES ('a','one')").run();
      expect(first.success).toBe(true);
      expect(first.meta.changes).toBe(1);
      expect(first.meta.last_row_id).toBe(1);
      expect(first.meta.changed_db).toBe(true);
      const second = await db.prepare("INSERT INTO d1c_child (parent_id,note) VALUES ('a','two')").run();
      expect(second.meta.last_row_id).toBe(2);
      expect((await db.prepare("UPDATE d1c_child SET note='same' WHERE parent_id='a'").run()).meta.changes).toBe(2);
      expect((await db.prepare("UPDATE d1c_child SET note='x' WHERE parent_id='nobody'").run()).meta.changes).toBe(0);
      expect((await db.prepare("DELETE FROM d1c_child WHERE id=1").run()).meta.changes).toBe(1);
      // INSERT OR IGNORE of a row that exists changes nothing: how the Worker learns a claim was already taken.
      expect((await db.prepare("INSERT OR IGNORE INTO d1c_parent (id,name) VALUES ('a','again')").run()).meta.changes).toBe(0);
      // An upsert that lands on the existing row counts as one change.
      expect((await db.prepare("INSERT INTO d1c_parent (id,name) VALUES ('a','renamed') ON CONFLICT(id) DO UPDATE SET name=excluded.name").run()).meta.changes).toBe(1);
      // RETURNING gives the rows written.
      expect((await db.prepare("UPDATE d1c_parent SET name='final' WHERE id='a' RETURNING id,name").all()).results).toEqual([{ id: "a", name: "final" }]);
    });

    it("binds and reads back each kind of value the same way", async () => {
      const put = db.prepare("INSERT INTO d1c_probe (k,t,i,r,n) VALUES (?,?,?,?,?)");
      await db.batch([put.bind("whole", 1, 1, 1, 1), put.bind("part", 1.5, 1.5, 1.5, 1.5), put.bind("text", "7", "7", "7", "7"), put.bind("null", null, null, null, null), put.bind("bool", true, false, true, false), put.bind("big", "big", 9007199254740991, 9007199254740991, 9007199254740991)]);
      const rows = (await db.prepare("SELECT k, t, typeof(t) AS tt, i, typeof(i) AS ti, r, typeof(r) AS tr, n, typeof(n) AS tn FROM d1c_probe ORDER BY k").all()).results;
      expect(rows).toEqual([
        { k: "big", t: "big", tt: "text", i: 9007199254740991, ti: "integer", r: 9007199254740991, tr: "real", n: 9007199254740991, tn: "real" },
        { k: "bool", t: "1.0", tt: "text", i: 0, ti: "integer", r: 1, tr: "real", n: 0, tn: "real" },
        { k: "null", t: null, tt: "null", i: null, ti: "null", r: null, tr: "null", n: null, tn: "null" },
        // A JS number is bound as a REAL: a whole one written to a TEXT column reads back as '1.0' (the harness fails a test whose code does that).
        { k: "part", t: "1.5", tt: "text", i: 1.5, ti: "real", r: 1.5, tr: "real", n: 1.5, tn: "real" },
        { k: "text", t: "7", tt: "text", i: 7, ti: "integer", r: 7, tr: "real", n: "7", tn: "text" },
        { k: "whole", t: "1.0", tt: "text", i: 1, ti: "integer", r: 1, tr: "real", n: 1, tn: "real" },
      ]);
      expect(await db.prepare("SELECT typeof(?) AS a, typeof(?) AS b, typeof(?) AS c").bind(1, "1", null).first()).toEqual({ a: "real", b: "text", c: "null" });
      expect(await db.prepare("SELECT COUNT(*) AS n, SUM(i) AS s, MAX(k) AS m FROM d1c_probe WHERE k IN ('whole','text')").first()).toEqual({ n: 2, s: 8, m: "whole" });
    });

    it("refuses undefined when it is bound, before anything runs", async () => {
      expect(() => db.prepare("SELECT ?").bind(undefined)).toThrow(/D1_TYPE_ERROR/);
    });

    it("rejects with SQLite's own words", async () => {
      await expect(db.prepare("SELECT * FROM d1c_no_such_table").all()).rejects.toThrow(/no such table: d1c_no_such_table/);
      await parent("a", "Ana").run();
      await expect(parent("a", "Other").run()).rejects.toThrow(/UNIQUE constraint failed: d1c_parent\.id/);
      await expect(parent("b", "Ana").run()).rejects.toThrow(/UNIQUE constraint failed: d1c_parent\.name/);
      await expect(db.prepare("INSERT INTO d1c_parent (id,name) VALUES ('c',NULL)").run()).rejects.toThrow(/NOT NULL constraint failed: d1c_parent\.name/);
      await expect(db.prepare("SELEC 1").all()).rejects.toThrow(/syntax error/);
    });

    it("enforces foreign keys, and deletes a parent's rows with it", async () => {
      await expect(db.prepare("INSERT INTO d1c_child (parent_id) VALUES ('nobody')").run()).rejects.toThrow(/FOREIGN KEY constraint failed/);
      await parent("a").run();
      await db.batch([db.prepare("INSERT INTO d1c_child (parent_id) VALUES ('a')"), db.prepare("INSERT INTO d1c_child (parent_id) VALUES ('a')")]);
      await db.prepare("DELETE FROM d1c_parent WHERE id='a'").run();
      expect(await db.prepare("SELECT COUNT(*) AS n FROM d1c_child").first("n")).toBe(0);
    });

    it("a batch answers in order, and is all or nothing", async () => {
      const ok = await db.batch([parent("a"), parent("b"), db.prepare("SELECT COUNT(*) AS n FROM d1c_parent"), db.prepare("DELETE FROM d1c_parent WHERE id='b'")]);
      expect(ok).toHaveLength(4);
      expect(ok[0].meta.changes).toBe(1);
      expect(ok[2].results).toEqual([{ n: 2 }]);
      expect(ok[3].meta.changes).toBe(1);
      await expect(db.batch([parent("c"), parent("d"), parent("a", "another name")])).rejects.toThrow(/UNIQUE constraint failed: d1c_parent\.id/);
      expect((await db.prepare("SELECT id FROM d1c_parent ORDER BY id").all()).results).toEqual([{ id: "a" }]);
      // An empty batch is an error on D1, not an empty answer: code that builds a list of statements must not send none.
      await expect(db.batch([])).rejects.toThrow(/No SQL statements detected/);
    });

    it("exec runs several statements and counts them", async () => {
      const done = await db.exec("INSERT INTO d1c_parent (id,name) VALUES ('x','X');\nINSERT INTO d1c_parent (id,name) VALUES ('y','Y');");
      expect(done.count).toBe(2);
      expect(await db.prepare("SELECT COUNT(*) AS n FROM d1c_parent").first("n")).toBe(2);
    });

    it("a statement can be bound again and again, each on its own", async () => {
      const put = db.prepare("INSERT INTO d1c_parent (id,name) VALUES (?,?)");
      const a = put.bind("a", "A");
      const b = put.bind("b", "B");
      await b.run();
      await a.run();
      expect((await db.prepare("SELECT id FROM d1c_parent ORDER BY id").all()).results).toEqual([{ id: "a" }, { id: "b" }]);
    });

    it("what a caller does to an answer does not reach the database", async () => {
      await parent("a", "Ana").run();
      const read = db.prepare("SELECT id,name FROM d1c_parent");
      const once = (await read.all<{ id: string; name: string }>()).results;
      once[0].name = "changed by the caller";
      once.push({ id: "z", name: "added by the caller" });
      expect((await read.all()).results).toEqual([{ id: "a", name: "Ana" }]);
    });

    it("two requests in flight take turns between their statements", async () => {
      await parent("a", "0").run();
      // Each reads, then writes what it read plus one: side by side, both read 0 (a lost update the Worker's own code must guard against).
      const bump = async () => {
        const n = Number(await db.prepare("SELECT name FROM d1c_parent WHERE id='a'").first("name"));
        await db.prepare("UPDATE d1c_parent SET name=? WHERE id='a'").bind(String(n + 1)).run();
      };
      await Promise.all([bump(), bump()]);
      expect(await db.prepare("SELECT name FROM d1c_parent WHERE id='a'").first("name")).toBe("1");
    });
  });
}
