/** Parts read together: one call when all is well, and one part's fault stays its own (worker/reads.ts). */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Read, readTogether } from "./reads";
import { fixtureSettings } from "../src/test/trip-settings";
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

  it("the parts that must be there stay in one batch when another part breaks the first: lists that belong together are from one moment", async () => {
    const { calls, db } = counted();
    const soft: Read<unknown> = { ...one("7"), failed: () => "empty" };
    expect(await readTogether(db, { active: one("1"), bad: broken(() => "empty"), soft, closed: one("2"), refunds: one("3") })).toEqual({ active: 1, bad: "empty", soft: 7, closed: 2, refunds: 3 });
    expect(calls).toEqual([5, 3, 1, 1]);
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
  /** The parts the log says were served empty. */
  const degraded = async () => (await h.db.prepare("SELECT fields FROM log_lines WHERE event='db.read_degraded'").all<{ fields: string }>()).results.map((l) => JSON.parse(l.fields).part as string);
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
    expect(await degraded()).toEqual(["item_owners"]);
  });

  /** The SQL of every call one /api/state sends to the trip's database, with a table away, and its answer. `before` runs ahead of each call. */
  const stateWithout = async (table: string, before: (sql: string[]) => Promise<unknown> = async () => {}) => {
    const batches: string[][] = [];
    const ns = h.env.TRIP_DB;
    h.env.TRIP_DB = {
      idFromName: (n: string) => ns.idFromName(n),
      get: (id: never) =>
        new Proxy(ns.get(id) as unknown as Record<string, (...a: unknown[]) => unknown>, {
          get: (t, p) => {
            const v = Reflect.get(t, p);
            if (typeof v !== "function") return v;
            if (p !== "stmtBatch") return (...a: unknown[]) => v.apply(t, a);
            return async (...a: unknown[]) => {
              const sql = (a[0] as { sql: string }[]).map((s) => s.sql);
              batches.push(sql);
              await before(sql);
              return v.apply(t, a);
            };
          },
        }),
    } as never;
    let state: Record<string, unknown> = {};
    try {
      await without(table, async () => {
        const r = await h.call("GET", "/api/state", undefined, ALEX);
        expect(r.status, r.text).toBe(200);
        state = r.json;
      });
    } finally {
      h.env.TRIP_DB = ns;
    }
    return { batches, state };
  };

  it("/api/state reads bookings, closed bookings, refunds and the assistant's status in one batch even when another table breaks the first", async () => {
    const together = (await stateWithout("item_owners")).batches.filter((b) => b.some((sql) => sql.includes("FROM booking_reports WHERE status='active'")));
    expect(together).toHaveLength(2); // the whole answer, then the parts that must be there
    for (const b of together) for (const part of ["status<>'active'", "FROM booking_refunds", "FROM expenses", "FROM meta WHERE key IN"]) expect(b.some((sql) => sql.includes(part)), part).toBe(true);
    expect(together[1].some((sql) => sql.includes("item_owners"))).toBe(false);
  });

  it("/api/state reads the hand-added options with the publish time beside them, even when another table breaks the first batch", async () => {
    const lists = (await stateWithout("item_owners")).batches.filter((b) => b.some((sql) => sql.includes("AS details_unpublished")));
    expect(lists).toHaveLength(2); // the whole answer, then this part by itself
    expect(lists[1]).toHaveLength(2);
    expect(lists[1][1]).toContain("FROM plan_versions");
  });

  it("/api/state gives the publish time read with the hand-added options, when a publish lands between the two tries", async () => {
    const publish = (version: number, at: string) => h.tripDb.prepare("INSERT INTO plan_versions (version,published_at,published_by_id,files) VALUES (?,?,'seed-alex','{}')").bind(version, at).run();
    await publish(1, "2027-01-01T00:00:00.000Z");
    let published = 0;
    const { state } = await stateWithout("item_owners", async (sql) => {
      // The options by themselves: the lists that must be there have been read already, with the time before this publish.
      if (sql.length === 2 && sql[0].includes("AS details_unpublished")) published++, await publish(2, "2027-01-02T00:00:00.000Z");
    });
    expect(published).toBe(1);
    expect(state.plan_published_at).toBe("2027-01-02T00:00:00.000Z");
  });

  it.each([
    // Both parts read the change log: an option or a photo added by hand is one of its lines.
    ["plan_changes", "explore_added", ["explore_added", "photo_uploads"]],
    ["proposal_outcomes", "proposals", ["proposals"]],
  ])("/api/state without %s empties %s, says so in the log, and still gives the publish time", async (table, field, parts) => {
    const publishedAt = "2027-01-01T00:00:00.000Z";
    await h.tripDb.prepare("INSERT INTO plan_versions (version,published_at,published_by_id,files) VALUES (1,?,'seed-alex','{}')").bind(publishedAt).run();
    await without(table, async () => {
      const r = await h.call("GET", "/api/state", undefined, ALEX);
      expect(r.status, r.text).toBe(200);
      expect(r.json[field]).toEqual([]);
      expect(r.json.plan_published_at).toBe(publishedAt);
    });
    expect((await degraded()).sort()).toEqual(parts);
  });

  it("/api/state fails when the assistant's status cannot be read: never 'no run, never synced'", async () => {
    for (let tries = 0; tries < 2; tries++) h.failD1(/FROM meta WHERE key IN/);
    expect((await h.call("GET", "/api/state", undefined, ALEX)).status).toBe(500);
  });

  it("/api/state never carries the text of a forwarded email", async () => {
    await h.tripDb.prepare("INSERT INTO inbound_emails (id,user_id,subject,body,attachments,received_at) VALUES ('em-1','seed-alex','Your booking','only-triage-reads-this','[]','2027-01-01T00:00:00.000Z')").run();
    const r = await h.call("GET", "/api/state", undefined, ALEX);
    expect(r.json.emails.map((e: { subject: string }) => e.subject)).toEqual(["Your booking"]);
    expect(r.text).not.toContain("only-triage-reads-this");
  });

  it("/api/state gets over a fault that has passed by the second try, and says it took more calls", async () => {
    h.failD1(/FROM expenses ORDER BY/);
    expect((await h.call("GET", "/api/state", undefined, ALEX)).status).toBe(200);
    const lines = await h.db.prepare("SELECT event FROM log_lines WHERE event LIKE 'db.%'").all<{ event: string }>();
    expect(lines.results.map((l) => l.event)).toEqual(["db.batch_split"]);
  });

  it("/api/state gives the newest rates kept for the trip's own currency, not newer ones for a currency it had before", async () => {
    const base = fixtureSettings().money.localCurrency;
    const add = (date: string, of: string) => h.tripDb.prepare("INSERT OR REPLACE INTO fx_days (date,rate_date,rates,source,fetched_at) VALUES (?,?,?,'test','2027-01-01T00:00:00.000Z')").bind(date, date, JSON.stringify({ _base: of, EUR: 0.5 })).run();
    await add("2099-01-01", base);
    await add("2099-01-02", base);
    await add("2099-01-03", "XXX");
    expect((await h.call("GET", "/api/state", undefined, ALEX)).json.fx_latest.date).toBe("2099-01-02");
  });

  it("/api/state fails when a list it must not guess at cannot be read", async () => {
    await without("expenses", async () => expect((await h.call("GET", "/api/state", undefined, ALEX)).status).toBe(500));
  });

  describe("/api/me, for someone with a language here, another on their account, and the welcome seen", () => {
    beforeEach(async () => {
      const id = h.id("Alex");
      await h.tripDb.prepare("INSERT INTO user_prefs (user_id,lang,updated_at) VALUES (?,'es-MX','t')").bind(id).run();
      await h.tripDb.prepare("INSERT INTO user_seen (user_id,what,seen_at) VALUES (?,'family-welcome','t')").bind(id).run();
      await h.db.prepare("INSERT OR REPLACE INTO account_prefs (user_id,lang,updated_at) VALUES (?,'en','t')").bind(id).run();
    });
    const me = async () => {
      const r = await h.call("GET", "/api/me", undefined, ALEX);
      expect(r.status, r.text).toBe(200);
      expect(r.json.group_rules).toBeDefined();
      return { name: r.json.name, lang: r.json.lang, welcome: r.json.welcome_seen };
    };

    it("says all of it when everything can be read", async () => {
      expect(await me()).toEqual({ name: "Alex", lang: "es-MX", welcome: true });
      expect(await degraded()).toEqual([]);
    });

    it.each([
      ["user_prefs", { name: "Alex", lang: "en", welcome: true }],
      ["user_seen", { name: "Alex", lang: "es-MX", welcome: undefined }],
    ])("loses only what %s holds when it cannot be read, and says so in the log", async (table, left) => {
      await without(table, async () => expect(await me()).toEqual(left));
      expect(await degraded()).toEqual([table]);
    });

    it("keeps the choice made here when the one on the account cannot be read, and says so in the log", async () => {
      h.failD1(/SELECT lang FROM account_prefs/);
      expect(await me()).toEqual({ name: "Alex", lang: "es-MX", welcome: true });
      expect(await degraded()).toEqual(["account_prefs"]);
    });

    it("answers with no language, not an error, for someone who chose one only on their account when that cannot be read", async () => {
      await h.tripDb.prepare("DELETE FROM user_prefs").run();
      h.failD1(/SELECT lang FROM account_prefs/);
      expect(await me()).toEqual({ name: "Alex", lang: null, welcome: true });
      expect(await degraded()).toEqual(["account_prefs"]);
    });
  });
});
