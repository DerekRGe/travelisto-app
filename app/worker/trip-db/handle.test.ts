/**
 * The D1-shaped handle, `tripDb(env, tripId)`, against queries copied from app/worker/*.ts (the file is named
 * beside each), and the app's own helpers in worker/db.ts run unmodified on it.
 */
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { all, getMeta, markDirty, metaStmt, now, setMeta } from "../db";
import { localDb } from "./local-d1";
import { tripDb, tripStub } from "./remote-d1";

const db = (id: string) => tripDb(env, id);

describe("worker/db.ts helpers, unmodified", () => {
  it("setMeta / getMeta / metaStmt (the meta upsert) insert, then update", async () => {
    const d = db("h-meta");
    expect(await getMeta(d, "k1")).toBeNull();
    await setMeta(d, "k1", "v1");
    expect(await getMeta(d, "k1")).toBe("v1");
    await setMeta(d, "k1", "v2");
    expect(await getMeta(d, "k1")).toBe("v2");
    await d.batch([metaStmt(d, "k2", "a"), metaStmt(d, "k3", "b")]);
    expect(await all<{ key: string }>(d, "SELECT key FROM meta WHERE key IN (?,?,?) ORDER BY key", "k1", "k2", "k3")).toEqual([{ key: "k1" }, { key: "k2" }, { key: "k3" }]);
  });

  it("markDirty writes the triage mark and never throws", async () => {
    const d = db("h-dirty");
    await markDirty(d);
    expect(await getMeta(d, "triage_dirty_at")).toMatch(/^\d{4}-\d\d-\d\dT/);
    const broken = { prepare: () => { throw new Error("db down"); } } as unknown as D1Database;
    await expect(markDirty(broken)).resolves.toBeUndefined();
  });
});

describe("queries copied from the worker", () => {
  it("GROUP BY / COUNT(DISTINCT) via all() (events.ts)", async () => {
    const d = db("h-agg");
    const ins = "INSERT INTO usage_events (at,user_id,role,kind,name,path) VALUES (?,?,?,?,?,?)";
    await d.batch([
      d.prepare(ins).bind("2027-02-08T01:00:00Z", "traveler-a", "traveler", "view", "view", "/itinerary/:date"),
      d.prepare(ins).bind("2027-02-08T02:00:00Z", "traveler-b", "traveler", "view", "view", "/itinerary/:date"),
      d.prepare(ins).bind("2027-02-08T03:00:00Z", "traveler-a", "traveler", "action", "vote.set", null),
    ]);
    const lo = "2027-02-08T00:00:00Z";
    const hi = "2027-02-09T00:00:00Z";
    const byPath = await all<Record<string, unknown>>(d, "SELECT substr(at,1,10) day, path, COUNT(*) n, COUNT(DISTINCT user_id) users FROM usage_events WHERE kind='view' AND path IS NOT NULL AND at>=? AND at<=? GROUP BY day,path ORDER BY day,n DESC", lo, hi);
    expect(byPath).toEqual([{ day: "2027-02-08", path: "/itinerary/:date", n: 2, users: 2 }]);
  });

  it("JOIN with first(), first(column) and first() = null when no row (journal.ts)", async () => {
    const d = db("h-join");
    await d.batch([
      d.prepare("INSERT INTO journal_posts (id,author,author_id,trip_date,body,created_at) VALUES (?,?,?,?,?,?)").bind("p-1", "traveler-a", "a@example.invalid", "2027-02-09", "hello", now()),
      d.prepare("INSERT INTO journal_photos (id,post_id,r2_key,content_type,size,created_at) VALUES (?,?,?,?,?,?)").bind("ph-1", "p-1", "k/1", "image/jpeg", 10, now()),
    ]);
    const row = await d.prepare("SELECT p.r2_key,p.content_type,j.travelers_only FROM journal_photos p JOIN journal_posts j ON j.id=p.post_id WHERE p.id=? AND p.status='ready'").bind("ph-1").first<{ r2_key: string; content_type: string; travelers_only: number }>();
    expect(row).toEqual({ r2_key: "k/1", content_type: "image/jpeg", travelers_only: 0 });
    expect(await d.prepare("SELECT r2_key FROM journal_photos WHERE id=?").bind("ph-1").first("r2_key")).toBe("k/1");
    expect(await d.prepare("SELECT 1 FROM journal_posts WHERE id=?").bind("nope").first()).toBeNull();
    expect((await d.prepare("SELECT COUNT(*) AS n FROM journal_photos WHERE post_id=?").bind("p-1").first<{ n: number }>())?.n).toBe(1);
  });

  it("run() meta.changes: the conditional upsert claim (notify.ts) is 1, then 0, then 1 again", async () => {
    const d = db("h-claim");
    const claim = () =>
      d
        .prepare(
          `INSERT INTO notify_log (dedupe,user_id,kind,title,url,status,created_at) VALUES (?,?,?,?,?,'sending',?)
     ON CONFLICT(dedupe,user_id) DO UPDATE SET status='sending', attempts=attempts+1 WHERE notify_log.status='failed' AND notify_log.attempts < 3`,
        )
        .bind("d-1", "a@example.invalid", "x", "t", "/u", now())
        .run();
    const first = await claim();
    expect(first.success).toBe(true);
    expect(first.meta.changes).toBe(1);
    expect(first.meta.last_row_id).toBeGreaterThan(0);
    expect((await claim()).meta.changes).toBe(0);
    await d.prepare("UPDATE notify_log SET status='failed' WHERE dedupe='d-1'").run();
    expect((await claim()).meta.changes).toBe(1);
  });

  it("JSON functions and RETURNING: the triage lease (triage.ts)", async () => {
    const d = db("h-json");
    const acquire = (run: string, at: string, staleBefore: string) =>
      d
        .prepare(
          `INSERT INTO meta (key,value,updated_at) VALUES ('triage_lock',?,?)
         ON CONFLICT(key) DO UPDATE SET
           value=CASE WHEN json_extract(meta.value,'$.run')=? THEN meta.value ELSE excluded.value END,
           updated_at=excluded.updated_at
         WHERE json_valid(meta.value)=0
            OR json_extract(meta.value,'$.run')=?
            OR COALESCE(json_extract(meta.value,'$.at'),'')<=?
         RETURNING value`,
        )
        .bind(JSON.stringify({ run, at }), at, run, run, staleBefore)
        .first<{ value: string }>();
    const t0 = "2027-02-08T10:00:00.000Z";
    const stale = "2027-02-08T09:00:00.000Z";
    expect(await acquire("run-1", t0, stale)).toEqual({ value: JSON.stringify({ run: "run-1", at: t0 }) });
    expect(await acquire("run-2", "2027-02-08T10:05:00.000Z", stale)).toBeNull();
    expect(await acquire("run-2", "2027-02-08T12:00:00.000Z", "2027-02-08T11:00:00.000Z")).not.toBeNull();
  });

  it("a UNIQUE violation reaches the caller with the text the app matches on (family.ts: /UNIQUE/i.test(String(e)))", async () => {
    const d = db("h-unique");
    const add = (id: string) =>
      d.batch([d.prepare("INSERT INTO family_members (id,invitee_email,invitee_name,status,added_by_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?)").bind(id, "mum@example.invalid", "Mum", "active", "traveler-a", now(), now())]);
    await add("f-1");
    const e = await add("f-2").then(
      () => null,
      (err: unknown) => err,
    );
    expect(e).toBeInstanceOf(Error);
    expect(String(e)).toMatch(/UNIQUE constraint failed: family_members\.invitee_email/i);
    expect(/UNIQUE/i.test(String(e))).toBe(true);
  });

  it("batch() is all-or-nothing: a failing statement rolls back the earlier ones, and the error surfaces", async () => {
    const d = db("h-batch");
    await setMeta(d, "rb-existing", "keep");
    await expect(
      d.batch([
        metaStmt(d, "rb-new", "should-vanish"),
        d.prepare("UPDATE meta SET value=? WHERE key=?").bind("changed", "rb-existing"),
        d.prepare("INSERT INTO meta (key,value,updated_at) VALUES (?,NULL,?)").bind("rb-bad", now()), // NOT NULL violation
      ]),
    ).rejects.toThrow(/NOT NULL constraint failed: meta\.value/);
    expect(await getMeta(d, "rb-new")).toBeNull();
    expect(await getMeta(d, "rb-existing")).toBe("keep");
  });

  it("batch() returns one result per statement with its own meta.changes (triage.ts, stop-edits.ts read results[i].meta.changes)", async () => {
    const d = db("h-batch2");
    await setMeta(d, "b1", "x");
    const res = await d.batch([d.prepare("UPDATE meta SET value='y' WHERE key='b1'"), d.prepare("UPDATE meta SET value='y' WHERE key='nope'"), metaStmt(d, "b2", "z")]);
    expect(res.map((r) => r.meta.changes)).toEqual([1, 0, 1]);
    expect(res.every((r) => r.success)).toBe(true);
  });
});

describe("D1 behaviours the handle keeps", () => {
  it("an undefined bind throws at bind() time, like D1; a boolean is stored as 0/1", async () => {
    const d = db("h-binds");
    expect(() => d.prepare("SELECT ?").bind(undefined)).toThrow(/D1_TYPE_ERROR/);
    await d.prepare("INSERT INTO journal_posts (id,author,author_id,trip_date,body,travelers_only,created_at) VALUES (?,?,?,?,?,?,?)").bind("p-b", "a", "a@example.invalid", "2027-02-09", "x", true, now()).run();
    expect(await d.prepare("SELECT travelers_only FROM journal_posts WHERE id='p-b'").first("travelers_only")).toBe(1);
  });

  it("a JS number is bound as a REAL, in D1 too: an integral number written to a TEXT column reads back as '1.0' (test-contract.ts compares both)", async () => {
    const d = db("h-real");
    await d.prepare("INSERT INTO meta (key,value,updated_at) VALUES (?,?,?)").bind("n", 1, now()).run(); // meta.value is TEXT
    expect(await d.prepare("SELECT value FROM meta WHERE key='n'").first("value")).toBe("1.0");
    await d.prepare("INSERT INTO usage_events (at,user_id,role,kind,name) VALUES (?,?,?,?,?)").bind("t", "u", "traveler", "view", "view").run();
    expect(await d.prepare("SELECT typeof(id) AS t FROM usage_events").first("t")).toBe("integer"); // INTEGER columns are unaffected
  });

  it("raw() returns rows as arrays; exec() runs several statements; run() on a SELECT still carries rows", async () => {
    const d = db("h-misc");
    await d.exec("INSERT INTO meta (key,value,updated_at) VALUES ('e1','a','t'); INSERT INTO meta (key,value,updated_at) VALUES ('e2','b','t');");
    expect(await d.prepare("SELECT key,value FROM meta WHERE key IN ('e1','e2') ORDER BY key").raw()).toEqual([["e1", "a"], ["e2", "b"]]);
    expect((await d.prepare("SELECT key FROM meta WHERE key='e1'").run()).results).toEqual([{ key: "e1" }]);
  });

  it("a bad statement rejects (it does not hang) with SQLite's message", async () => {
    await expect(db("h-err").prepare("SELECT * FROM no_such_table").all()).rejects.toThrow(/no such table: no_such_table/);
  });
});

describe("the in-Durable-Object variant (localDb)", () => {
  it("answers the same helpers with no RPC", async () => {
    await runInDurableObject(tripStub(env, "h-local"), async (_inst, ctx) => {
      const d = localDb(ctx);
      await setMeta(d, "k", "v");
      expect(await getMeta(d, "k")).toBe("v");
      const res = await d.batch([d.prepare("UPDATE meta SET value='w' WHERE key='k'")]);
      expect(res[0].meta.changes).toBe(1);
    });
    expect(await getMeta(db("h-local"), "k")).toBe("w"); // the same data through the RPC handle
  });
});

describe("two trips are isolated", () => {
  it("a row written in trip A is absent in trip B", async () => {
    expect(env.TRIP_DB.idFromName("iso-a").toString()).not.toBe(env.TRIP_DB.idFromName("iso-b").toString());
    const [a, b] = [db("iso-a"), db("iso-b")];
    await setMeta(a, "who", "a");
    expect(await getMeta(a, "who")).toBe("a");
    expect(await getMeta(b, "who")).toBeNull();
    await setMeta(b, "who", "b");
    expect(await getMeta(a, "who")).toBe("a");
  });
});

describe("round-trip cost (local workerd only: no network, one machine; read as relative, not as production latency)", () => {
  it("prints per-statement and per-batch RPC time", async () => {
    const d = db("h-perf");
    const N = 200;
    const q = (i: number) => d.prepare("SELECT value FROM meta WHERE key=?").bind(`k${i}`).first();
    const time = async (f: () => Promise<unknown>) => {
      const s = performance.now();
      await f();
      return performance.now() - s;
    };
    await q(0); // opens the object (runs the migrations): not timed
    const single = await time(async () => {
      for (let i = 0; i < N; i++) await q(i);
    });
    const batch = await time(() => d.batch(Array.from({ length: N }, (_, i) => d.prepare("SELECT value FROM meta WHERE key=?").bind(`k${i}`))));
    const write = await time(async () => {
      for (let i = 0; i < 50; i++) await d.prepare("INSERT INTO meta (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(`w${i}`, "x", "t").run();
    });
    console.log(`TRIP-DB TIMING (local workerd, not production): ${N} sequential selects ${(single / N).toFixed(3)} ms each (${single.toFixed(1)} ms); one ${N}-statement batch RPC ${batch.toFixed(1)} ms total; 50 sequential upserts ${(write / 50).toFixed(3)} ms each`);
    expect(single).toBeGreaterThan(0);
  });
});
