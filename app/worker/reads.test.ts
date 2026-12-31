/** Parts read together: one call when all is well, and one part's fault stays its own (worker/reads.ts). */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Read, readTogether } from "./reads";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
beforeAll(async () => void (h = await createHarness()), 60_000);
afterAll(() => h.dispose());
beforeEach(() => h.reset());

const ALEX = { as: "alex@example.com" };
const one = (n: string): Read<unknown> => ({ stmts: [h.tripDb.prepare(`SELECT ${n} AS n`)], out: ([[r]]) => r.n });
const broken = (failed?: Read<unknown>["failed"]): Read<unknown> => ({ stmts: [h.tripDb.prepare("SELECT 1 AS n FROM no_such_table")], out: () => "read", failed });
/** The trip's database, counting the calls that reach it. */
const counted = () => {
  const calls: number[] = [];
  return { calls, db: { batch: (s: D1PreparedStatement[]) => (calls.push(s.length), h.tripDb.batch(s)) } as unknown as D1Database };
};

describe("readTogether", () => {
  it("sends every part in one call and gives each part its own rows, however many statements it has", async () => {
    const { calls, db } = counted();
    const two: Read<unknown> = { stmts: [h.tripDb.prepare("SELECT 2 AS n"), h.tripDb.prepare("SELECT 3 AS n UNION SELECT 4 ORDER BY n")], out: ([a, b]) => [a, b].map((rows) => rows.map((r) => r.n)) };
    const none: Read<unknown> = { stmts: [], out: (rows) => rows };
    expect(await readTogether(db, { a: one("1"), two, none, z: one("5") })).toEqual({ a: 1, two: [[2], [3, 4]], none: [], z: 5 });
    expect(calls).toEqual([4]);
  });

  it("a part that cannot be read stands in for itself only; the others are read", async () => {
    const none: Read<unknown> = { stmts: [], out: (rows) => rows };
    expect(await readTogether(h.tripDb, { a: one("1"), bad: broken(() => "empty"), none, z: one("5") })).toEqual({ a: 1, bad: "empty", none: [], z: 5 });
  });

  it("a part with nothing to stand in for it fails the whole answer", async () => {
    await expect(readTogether(h.tripDb, { a: one("1"), bad: broken() })).rejects.toThrow(/no_such_table/);
  });

  it("rows a part cannot make sense of are that part's fault too", async () => {
    const odd: Read<unknown> = { ...one("1"), out: () => JSON.parse("{"), failed: () => "empty" };
    expect(await readTogether(h.tripDb, { odd, z: one("5") })).toEqual({ odd: "empty", z: 5 });
  });
});

describe("the routes that read together", () => {
  const without = async (table: string, run: () => Promise<void>) => {
    await h.tripDb.prepare(`ALTER TABLE ${table} RENAME TO ${table}_away`).run();
    try {
      await run();
    } finally {
      await h.tripDb.prepare(`ALTER TABLE ${table}_away RENAME TO ${table}`).run();
    }
  };

  it("/api/state empties one part whose table cannot be read, says so in the log, and serves the rest", async () => {
    expect((await h.call("PUT", "/api/votes/h-1", { value: 1 }, ALEX)).status).toBe(200);
    await without("item_owners", async () => {
      const r = await h.call("GET", "/api/state", undefined, ALEX);
      expect(r.status, r.text).toBe(200);
      expect(r.json.item_owners).toEqual([]);
      expect(r.json.votes).toHaveLength(1);
    });
    const lines = await h.db.prepare("SELECT fields FROM log_lines WHERE event='db.read_degraded'").all<{ fields: string }>();
    expect(lines.results.map((l) => JSON.parse(l.fields).part)).toEqual(["item_owners"]);
  });

  it("/api/state fails when a list it must not guess at cannot be read", async () => {
    await without("expenses", async () => expect((await h.call("GET", "/api/state", undefined, ALEX)).status).toBe(500));
  });

  it("/api/me still says who is signed in when their language cannot be read", async () => {
    await without("user_prefs", async () => {
      const r = await h.call("GET", "/api/me", undefined, ALEX);
      expect(r.json).toMatchObject({ name: "Alex", lang: null });
      expect(r.json.group_rules).toBeDefined();
    });
  });
});
