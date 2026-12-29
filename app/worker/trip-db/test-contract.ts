/**
 * The contract of a trip database, as assertions. ONE body, run twice (so the two cannot drift apart):
 *
 *   worker/trip-db/contract.test.ts          against the real Durable Object, inside workerd (project `trip-db`), and,
 *                                             beside it, against D1 itself for the number-binding parity checks
 *   worker/trip-db-stand-in.contract.test.ts  against the Node harness's stand-in (node:sqlite), project `worker`
 *
 * Imports nothing from `cloudflare:*`, so both runners can load it.
 */
import { describe, expect, it } from "vitest";
import { MIGRATIONS } from "./migrations";
import { tripAdmin, tripDb } from "./remote-d1";

type TripDbEnv = Parameters<typeof tripDb>[0];

/** The probe table: one column of each affinity D1 users meet (TEXT, INTEGER, REAL, none). */
const PROBE = "CREATE TABLE IF NOT EXISTS probe (t TEXT, i INTEGER, r REAL, n)";

export function describeTripDbContract(label: string, env: TripDbEnv, reference?: D1Database) {
  const db = (id: string) => tripDb(env, id);

  describe(`trip database contract: ${label}`, () => {
    it("opens migrated, and answers all/first/first(column)/run/raw/exec like D1", async () => {
      const d = db("c-shapes");
      const v = await tripAdmin(env, "c-shapes").schemaVersion();
      expect(v.latest).toBe(MIGRATIONS.at(-1)?.name);
      expect(v.pending).toEqual([]);

      await d.exec("INSERT INTO meta (key,value,updated_at) VALUES ('e1','a','t'); INSERT INTO meta (key,value,updated_at) VALUES ('e2','b','t');");
      expect((await d.prepare("SELECT key,value FROM meta ORDER BY key").all()).results).toEqual([{ key: "e1", value: "a" }, { key: "e2", value: "b" }]);
      expect(await d.prepare("SELECT key,value FROM meta ORDER BY key").raw()).toEqual([["e1", "a"], ["e2", "b"]]);
      expect(await d.prepare("SELECT value FROM meta WHERE key=?").bind("e2").first("value")).toBe("b");
      expect(await d.prepare("SELECT * FROM meta WHERE key=?").bind("e2").first()).toEqual({ key: "e2", value: "b", updated_at: "t" });
      expect(await d.prepare("SELECT 1 FROM meta WHERE key=?").bind("nope").first()).toBeNull();
      const w = await d.prepare("INSERT INTO usage_events (at,user_id,role,kind,name) VALUES (?,?,?,?,?)").bind("t", "u", "traveler", "view", "v").run();
      expect(w.success).toBe(true);
      expect(w.meta.changes).toBe(1);
      expect(w.meta.last_row_id).toBe(1);
      expect(w.meta.changed_db).toBe(true);
      expect((await d.prepare("SELECT key FROM meta WHERE key='e1'").run()).results).toEqual([{ key: "e1" }]); // run() on a SELECT still carries rows
    });

    it("rejects with SQLite's own message, and refuses undefined binds at bind() time", async () => {
      const d = db("c-errors");
      await expect(d.prepare("SELECT * FROM no_such_table").all()).rejects.toThrow(/no such table: no_such_table/);
      await d.prepare("INSERT INTO family_members (id,invitee_email,invitee_name,status,added_by_id,created_at,updated_at) VALUES ('1','a@example.invalid','A','active','D','t','t')").run();
      await expect(d.prepare("INSERT INTO family_members (id,invitee_email,invitee_name,status,added_by_id,created_at,updated_at) VALUES ('2','a@example.invalid','A','active','D','t','t')").run()).rejects.toThrow(/UNIQUE constraint failed: family_members\.invitee_email/);
      expect(() => d.prepare("SELECT ?").bind(undefined)).toThrow(/D1_TYPE_ERROR/);
    });

    it("a batch is all or nothing: a failing statement rolls the earlier ones back", async () => {
      const d = db("c-batch");
      const ins = (k: string) => d.prepare("INSERT INTO meta (key,value,updated_at) VALUES (?,?,?)").bind(k, "v", "t");
      await expect(d.batch([ins("b1"), ins("b2"), ins("b1")])).rejects.toThrow(/UNIQUE constraint failed: meta\.key/);
      expect((await d.prepare("SELECT COUNT(*) AS n FROM meta").first<{ n: number }>())?.n).toBe(0);
      const ok = await d.batch([ins("b1"), d.prepare("SELECT COUNT(*) AS n FROM meta")]);
      expect(ok).toHaveLength(2);
      expect(ok[1].results).toEqual([{ n: 1 }]);
    });

    it("two trips are two databases", async () => {
      await db("c-iso-a").prepare("INSERT INTO meta (key,value,updated_at) VALUES ('who','a','t')").run();
      expect(await db("c-iso-b").prepare("SELECT value FROM meta WHERE key='who'").first()).toBeNull();
      expect(await db("c-iso-a").prepare("SELECT value FROM meta WHERE key='who'").first("value")).toBe("a");
    });

    // A JS number is bound as a REAL, in the Durable Object AND in D1 (the local D1 the trip-db project runs against, miniflare; the
    // Node tests' shared database is a stand-in held to it by worker/test-d1-contract.ts): `1` written to a TEXT column reads back as '1.0'. These tests pin that down on both sides, so
    // the stand-in, the real object and D1 are shown to agree. The app never relies on it: no call site writes an integral
    // number into a TEXT column (the Worker harness fails a test that does, see test-harness.ts).
    // Not verified here: Cloudflare's hosted D1 (no network in the tests); check `SELECT typeof(?)` bound to 1 there.
    describe("numbers bind as REAL, as they do in D1", () => {
      /** Run the same statements against this trip database and, when there is one, against D1 itself. */
      async function both(id: string, statements: { sql: string; binds?: unknown[] }[]) {
        const run = async (d: D1Database) => {
          await d.exec(PROBE);
          let last: unknown;
          for (const s of statements) last = (await d.prepare(s.sql).bind(...(s.binds ?? [])).all()).results;
          return last;
        };
        const mine = await run(db(id));
        if (reference) {
          await reference.exec("DROP TABLE IF EXISTS probe");
          expect(mine, `${id}: same answer as D1`).toEqual(await run(reference));
        }
        return mine;
      }
      const insert = "INSERT INTO probe (t,i,r,n) VALUES (?1,?1,?1,?1)";
      const read = "SELECT t, typeof(t) AS tt, i, typeof(i) AS ti, r, typeof(r) AS tr, n, typeof(n) AS tn FROM probe";

      it("an integer lands as '1.0' in TEXT, 1 (integer) in INTEGER, 1.0 in REAL, and stays a real where there is no affinity", async () => {
        expect(await both("n-int", [{ sql: insert, binds: [1] }, { sql: read }])).toEqual([{ t: "1.0", tt: "text", i: 1, ti: "integer", r: 1, tr: "real", n: 1, tn: "real" }]);
      });

      it("zero, a negative number, 2^40 and a boolean (0 or 1) all take the same path", async () => {
        const rows = await both("n-edge", [{ sql: insert, binds: [0] }, { sql: insert, binds: [-3] }, { sql: insert, binds: [2 ** 40] }, { sql: insert, binds: [true] }, { sql: `${read} ORDER BY rowid` }]);
        expect(rows).toEqual([
          { t: "0.0", tt: "text", i: 0, ti: "integer", r: 0, tr: "real", n: 0, tn: "real" },
          { t: "-3.0", tt: "text", i: -3, ti: "integer", r: -3, tr: "real", n: -3, tn: "real" },
          { t: "1099511627776.0", tt: "text", i: 2 ** 40, ti: "integer", r: 2 ** 40, tr: "real", n: 2 ** 40, tn: "real" },
          { t: "1.0", tt: "text", i: 1, ti: "integer", r: 1, tr: "real", n: 1, tn: "real" },
        ]);
      });

      it("a fractional number is a REAL everywhere (text '1.5', INTEGER column keeps 1.5)", async () => {
        expect(await both("n-frac", [{ sql: insert, binds: [1.5] }, { sql: read }])).toEqual([{ t: "1.5", tt: "text", i: 1.5, ti: "real", r: 1.5, tr: "real", n: 1.5, tn: "real" }]);
      });

      it("a string and null are left alone", async () => {
        expect(await both("n-str", [{ sql: insert, binds: ["7"] }, { sql: "INSERT INTO probe (t,i,r,n) VALUES (?1,?2,?2,?2)", binds: ["x", null] }, { sql: `${read} ORDER BY rowid` }])).toEqual([
          { t: "7", tt: "text", i: 7, ti: "integer", r: 7, tr: "real", n: "7", tn: "text" },
          { t: "x", tt: "text", i: null, ti: "null", r: null, tr: "null", n: null, tn: "null" },
        ]);
      });

      it("a bound whole number in an expression: typeof, concatenation, JSON, LIKE, LIMIT, arithmetic", async () => {
        expect(await both("n-expr", [{ sql: "SELECT typeof(?1) AS ty, ?1 || 'x' AS cat, json_array(?1) AS js, 'v1' LIKE 'v' || ?1 AS lk, ?1 + 1 AS plus, ?2 * 2 AS dbl", binds: [1, 2.5] }])).toEqual([{ ty: "real", cat: "1.0x", js: "[1.0]", lk: 0, plus: 2, dbl: 5 }]);
        await both("n-limit", [{ sql: "INSERT INTO probe (t) VALUES ('a'),('b'),('c')" }]);
        expect(((await db("n-limit").prepare("SELECT t FROM probe ORDER BY t LIMIT ? OFFSET ?").bind(2, 1).all()).results as { t: string }[]).map((r) => r.t)).toEqual(["b", "c"]);
      });

      it("compares to an INTEGER column as a number, and finds no match in a TEXT column holding '1'", async () => {
        const rows = await both("n-cmp", [
          { sql: "INSERT INTO probe (t,i) VALUES ('1',1),('01',1),('2',2)" },
          { sql: "SELECT t FROM probe WHERE t=? ORDER BY t", binds: [1] },
        ]);
        expect(rows).toEqual([]); // a bound 1 is the real 1.0, which is not the text '1' (nor '01')
        expect(await both("n-cmp2", [{ sql: "INSERT INTO probe (t,i) VALUES ('1',1),('01',1),('2',2)" }, { sql: "SELECT COUNT(*) AS n FROM probe WHERE i=?", binds: [1] }])).toEqual([{ n: 2 }]);
      });

      it("a placeholder inside a string or a comment is not touched, and ?N may repeat", async () => {
        expect(await both("n-scan", [{ sql: "SELECT '?' AS q, ? AS a /* ? */, ? AS b -- ?\n, ? AS c", binds: [3, 4, 5] }])).toEqual([{ q: "?", a: 3, b: 4, c: 5 }]);
        expect(await both("n-repeat", [{ sql: "SELECT ?2 AS b, ?1 AS a, ?2 AS c", binds: [1, 2] }])).toEqual([{ b: 2, a: 1, c: 2 }]);
      });
    });
  });
}
