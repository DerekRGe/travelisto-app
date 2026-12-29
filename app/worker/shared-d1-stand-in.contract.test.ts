/** The shared-database contract (test-d1-contract.ts) against the Node harness's stand-in, the same body a real D1 runs in workerd. */
import { describe, expect, it } from "vitest";
import { describeD1Contract } from "./test-d1-contract";
import { sharedD1StandIn } from "./test-shared-d1";

describeD1Contract("the Node stand-in (node:sqlite)", sharedD1StandIn([]).db);

describe("the stand-in's own guards", () => {
  const TABLE = [{ name: "0001.sql", sql: "CREATE TABLE notes (id TEXT PRIMARY KEY, v TEXT);" }];

  it("the harness's check sees a whole number bound into a TEXT column of the shared database", async () => {
    const s = sharedD1StandIn(TABLE);
    await s.db.prepare("INSERT INTO notes (id,v) VALUES ('a',?)").bind("3").run();
    expect(s.integralRealsInText()).toEqual([]);
    await s.db.prepare("INSERT INTO notes (id,v) VALUES ('b',?)").bind(3).run();
    expect(s.integralRealsInText()).toEqual([expect.stringContaining("notes.v of the shared database holds '3.0'")]);
    s.close();
  });

  it("a batch refuses another database's statement, and runs none of them", async () => {
    const one = sharedD1StandIn(TABLE);
    const other = sharedD1StandIn(TABLE);
    const put = (d: D1Database, id: string) => d.prepare("INSERT INTO notes (id,v) VALUES (?,'x')").bind(id);
    await expect(one.db.batch([put(one.db, "mine"), put(other.db, "theirs")])).rejects.toThrow(/prepared on this database/);
    expect(await one.db.prepare("SELECT COUNT(*) AS n FROM notes").first("n")).toBe(0);
    expect(await other.db.prepare("SELECT COUNT(*) AS n FROM notes").first("n")).toBe(0);
    one.close();
    other.close();
  });
});
