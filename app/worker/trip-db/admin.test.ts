/**
 * The operator tools (roadmap 1.7) on the REAL path, in workerd: the real Worker's admin routes, the real TripDatabase
 * Durable Object and a real (local) R2 bucket. What the Node harness cannot show: that `quote()`, transactions that
 * roll back on a throw, lazy row cursors and RPC message sizes behave in the real engine as the stand-in does.
 * (Loading a dump into stock `sqlite3` is proved in worker/admin-trip-db.test.ts, with node:sqlite: workerd has none.)
 */
import { applyD1Migrations, runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import fixtureTrip from "../../../fixtures/trips/lisbon-porto/trip.json";
import { seedPeopleStatements } from "../../src/test/seed-people";
import { backupKey, backupTick, listBackups, pruneBackups } from "../backup";
import { upsertTrip } from "../trips";
import { tripAdmin, tripDb } from "./remote-d1";

const ADMIN = { "x-dev-user": "alex@example.com" }; // seeded below: the owner of every test trip and a platform admin (src/test/seed-people.ts)
const TRIPS = ["adm-a", "adm-b", "adm-c", "adm-d"] as const;
const [A, B, C, D] = TRIPS;
const host = (id: string) => `${id}.test`;
const call = (id: string, method: string, path: string, body?: BodyInit | null, headers: Record<string, string> = ADMIN) => SELF.fetch(`http://${host(A)}/api/admin/trips/${id}${path}`, { method, headers, body });
const json = async (res: Response) => (await res.json()) as any;
const db = (id: string) => tripDb(env, id);
const first = async <T>(id: string, sql: string, ...binds: unknown[]) => db(id).prepare(sql).bind(...binds).first<T>();
const bkEnv = env as never;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.D1_MIGRATIONS);
  for (const id of TRIPS) await upsertTrip(env, { id, hostname: host(id), settings: { ...fixtureTrip, name: `Trip ${id}`, shortName: id } }, "2026-01-01T00:00:00.000Z");
  await env.DB.batch(seedPeopleStatements(TRIPS).map((sql) => env.DB.prepare(sql)));
}, 60_000);

const expenseSql = (id: string, amount: string) => `INSERT INTO expenses (id,kind,paid_by_id,amount,currency,description,category,date,split_ids,created_by_id,created_at) VALUES ('${id}','expense','seed-alex',${amount},'XXX','d','food','2026-12-25','[]','seed-alex','t')`;

async function seedAwkward(id: string) {
  const d = db(id);
  await d.exec("INSERT INTO meta (key,value,updated_at) VALUES ('quote','it''s; a \"quote\" -- x','t')");
  await d.exec("INSERT INTO meta (key,value,updated_at) VALUES ('lines','a'||char(10)||'b'||char(13)||char(10)||'tail','t')");
  await d.exec("INSERT INTO meta (key,value,updated_at) VALUES ('uni','café 日本語 🙂','t')");
  await d.exec("INSERT INTO meta (key,value,updated_at) VALUES ('blob',X'00FF10','t')");
  await d.exec("INSERT INTO meta (key,value,updated_at) VALUES ('empty','','t')");
  await d.exec(expenseSql("e-int", "10"));
  await d.exec(expenseSql("e-real", "0.1+0.2"));
  await d.exec(expenseSql("e-big", "1.7976931348623157e308"));
  await d.exec("INSERT INTO usage_events (id,at,user_id,role,kind,name) VALUES (9007199254740993,'t','u','traveler','view','n')"); // 2^53 + 1: not representable as a JS number
  await d.prepare("INSERT INTO journal_posts (id,author,author_id,trip_date,body,created_at) VALUES (?,?,?,?,?,?)").bind("p-big", "Alex", "alex@example.test", "2026-12-26", "é".repeat(500_000), "t").run(); // 1 MB of text bound as a value
  await d.prepare("INSERT INTO journal_posts (id,author,author_id,trip_date,body,created_at) VALUES (?,?,?,?,?,?)").bind("p-null", "Alex", "alex@example.test", "2026-12-26", "b", "t").run();
}

const fingerprint = (id: string) =>
  db(id)
    .prepare(
      `SELECT 'meta.'||key AS k, typeof(value)||':'||hex(CAST(value AS BLOB)) AS v FROM meta WHERE key IN ('quote','lines','uni','blob','empty')
       UNION ALL SELECT 'exp.'||id, typeof(amount)||':'||CAST(amount AS TEXT) FROM expenses
       UNION ALL SELECT 'ue.'||CAST(id AS TEXT), typeof(id)||':'||CAST(id AS TEXT) FROM usage_events
       UNION ALL SELECT 'post.'||id, typeof(body)||':'||length(body) FROM journal_posts ORDER BY 1`,
    )
    .all();

describe("export and import in the real engine", () => {
  it("round-trips awkward values with their storage classes, and the data lines are exactly what sqlite3 will read", async () => {
    await seedAwkward(A);
    const res = await call(A, "GET", "/db/export");
    expect(res.status).toBe(200);
    const dump = await res.text();
    const lines = dump.split("\n");
    expect(lines).toContain(`INSERT INTO "meta" ("key","value","updated_at") VALUES ('lines','a'||char(10)||'b'||char(13)||''||char(10)||'tail','t');`);
    expect(lines).toContain(`INSERT INTO "meta" ("key","value","updated_at") VALUES ('blob',X'00FF10','t');`);
    expect(lines).toContain(`INSERT INTO "meta" ("key","value","updated_at") VALUES ('quote','it''s; a "quote" -- x','t');`);
    expect(lines.find((l) => l.startsWith('INSERT INTO "expenses"') && l.includes("'e-int'"))).toMatch(/,10\.0,/); // REAL stays REAL
    expect(lines.find((l) => l.startsWith('INSERT INTO "usage_events"'))).toContain("9007199254740993"); // int64 exact
    expect(lines.filter((l) => l.startsWith("INSERT INTO")).every((l) => !l.includes("\n"))).toBe(true);
    expect(dump).toMatch(/^-- end: rows=\d+$/m);

    const imp = await call(B, "POST", "/db/import", dump);
    expect(imp.status, JSON.stringify(await imp.clone().text())).toBe(200);
    expect((await tripAdmin(env, B).stats()).tables).toEqual((await tripAdmin(env, A).stats()).tables);
    expect((await fingerprint(B)).results).toEqual((await fingerprint(A)).results);
    expect((await fingerprint(B)).results).toContainEqual({ k: "exp.e-int", v: "real:10.0" });
    expect((await fingerprint(B)).results).toContainEqual({ k: "ue.9007199254740993", v: "integer:9007199254740993" });
    const again = await (await call(B, "GET", "/db/export")).text();
    const data = (t: string) => t.split("\n").filter((l) => l.startsWith("INSERT INTO") && !l.startsWith('INSERT INTO "_trip_migrations"'));
    expect(data(again)).toEqual(data(dump));
  });

  it("refuses to import over data, and a cut-off file leaves nothing behind", async () => {
    const dump = await (await call(A, "GET", "/db/export")).text();
    expect((await call(A, "POST", "/db/import", dump)).status).toBe(409);
    // The local simulator keeps a table of its own in every object (`__miniflare_do_name`): not data, so C still counts as empty.
    const inC = <T>(f: (sql: SqlStorage) => T) => runInDurableObject(env.TRIP_DB.get(env.TRIP_DB.idFromName(C)), (_, state) => f(state.storage.sql));
    await inC((sql) => {
      sql.exec("CREATE TABLE IF NOT EXISTS __miniflare_do_name (id INTEGER PRIMARY KEY, name TEXT)");
      sql.exec("INSERT OR REPLACE INTO __miniflare_do_name (id,name) VALUES (1,'x')");
    });
    const cut = await call(C, "POST", "/db/import", dump.slice(0, Math.floor(dump.length / 2)));
    expect(cut.status).toBe(400);
    expect((await tripAdmin(env, C).stats()).rows).toBe(0);
    expect((await call(C, "POST", "/db/import", dump)).status).toBe(200); // and a whole one still goes in
    expect(await inC((sql) => sql.exec("SELECT COUNT(*) AS n FROM __miniflare_do_name").one().n)).toBe(1); // left alone
    expect(await (await call(C, "GET", "/db/export")).text()).not.toContain("__miniflare");
  });

  it("exports and imports a database of about 20 MB: many pages, each bounded, all rows back", async () => {
    const d = db(D);
    const row = "x".repeat(500_000);
    for (let i = 0; i < 40; i++) await d.prepare("INSERT INTO journal_posts (id,author,author_id,trip_date,body,created_at) VALUES (?,?,?,?,?,?)").bind(`big-${i}`, "Alex", "alex@example.test", "2026-12-26", `${i}:${row}`, "t").run();
    await d.batch(Array.from({ length: 3000 }, (_, i) => d.prepare("INSERT INTO usage_events (at,user_id,role,kind,name,path) VALUES ('t','u','traveler','view',?,?)").bind(`n${i}`, i % 5 ? `/p/${i}` : null)));
    const size = (await tripAdmin(env, D).stats()).databaseSizeBytes;
    expect(size).toBeGreaterThan(19_000_000);

    // pages, straight from the object: every one bounded (one row over the limit at worst), and together they are the whole table
    const admin = tripAdmin(env, D);
    const begun = await admin.exportBegin();
    let cursor: { t: number; after: number | null } | null = null;
    let pages = 0;
    let largest = 0;
    let rows = 0;
    do {
      const p: Awaited<ReturnType<typeof admin.exportRows>> = await admin.exportRows(begun.token, cursor, 1_000_000);
      pages++;
      largest = Math.max(largest, p.text.length);
      rows += p.rows;
      cursor = p.next;
    } while (cursor);
    await admin.exportEnd(begun.token);
    expect(pages).toBeGreaterThan(18);
    expect(largest).toBeLessThan(1_000_000 + 600_000);
    expect(rows).toBe(Object.values(begun.tables).reduce((a, b) => a + b, 0));

    const res = await call(D, "GET", "/db/export");
    const dump = await res.text();
    expect(dump.length).toBeGreaterThan(20_000_000);
    const imp = await call("adm-e", "POST", "/db/import", dump);
    expect(imp.status).toBe(404); // not in the index: no object is created for it
    await upsertTrip(env, { id: "adm-e", hostname: host("adm-e"), settings: { ...fixtureTrip, name: "Trip e", shortName: "e" } }, "2026-01-03T00:00:00.000Z");
    const ok = await call("adm-e", "POST", "/db/import", dump);
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect((await tripAdmin(env, "adm-e").stats()).tables).toEqual((await tripAdmin(env, D).stats()).tables);
    const sum = (id: string) => first<{ n: number }>(id, "SELECT SUM(length(body)) AS n FROM journal_posts");
    expect(await sum("adm-e")).toEqual(await sum(D));
  }, 180_000);
});

describe("the write hold, in the real object", () => {
  it("makes a write wait for the export and keeps it out of the file", async () => {
    const admin = tripAdmin(env, B);
    const begun = await admin.exportBegin();
    let done = false;
    const write = db(B).prepare("INSERT INTO meta (key,value,updated_at) VALUES ('during-export','v','t')").run().then(() => (done = true));
    await new Promise((r) => setTimeout(r, 50));
    expect(done).toBe(false);
    let cursor: { t: number; after: number | null } | null = null;
    let text = "";
    do {
      const p: Awaited<ReturnType<typeof admin.exportRows>> = await admin.exportRows(begun.token, cursor);
      text += p.text;
      cursor = p.next;
    } while (cursor);
    await admin.exportEnd(begun.token);
    await write;
    expect(done).toBe(true);
    expect(text).not.toContain("during-export");
    expect(await first(B, "SELECT 1 AS x FROM meta WHERE key='during-export'")).toEqual({ x: 1 });
  });
});

describe("read-only against the real engine", () => {
  const q = (sql: string) => call(A, "POST", "/db/query", JSON.stringify({ sql }), { ...ADMIN, "content-type": "application/json" });
  it("answers reads and refuses every kind of write, leaving the data as it was", async () => {
    const before = (await tripAdmin(env, A).stats()).tables;
    const ok = await q("SELECT key, value FROM meta WHERE key='quote'");
    expect(ok.status).toBe(200);
    expect((await json(ok)).rows).toEqual([["quote", `it's; a "quote" -- x`]]);
    expect((await q("PRAGMA table_info(meta)")).status).toBe(200);
    expect((await q("EXPLAIN QUERY PLAN SELECT * FROM meta")).status).toBe(200);
    expect((await q("SELECT key, value FROM meta WHERE key='blob'")).status).toBe(200);
    for (const sql of ["INSERT INTO meta (key,value,updated_at) VALUES ('x','y','z')", "DELETE FROM meta", "UPDATE meta SET value='x'", "PRAGMA writable_schema=1", "SELECT 1; DELETE FROM meta", "ATTACH DATABASE ':memory:' AS x", "WITH k AS (SELECT 1) DELETE FROM meta", "DROP TABLE meta", "PRAGMA journal_mode=DELETE"]) {
      expect((await q(sql)).status, sql).toBe(400);
    }
    expect((await tripAdmin(env, A).stats()).tables).toEqual(before);
  });

  it("the transaction the query runs in really rolls back on a throw (the layer behind the statement check)", async () => {
    const stub = env.TRIP_DB.get(env.TRIP_DB.idFromName(A));
    const outcome = await runInDurableObject(stub, async (_instance, state) => {
      const sql = state.storage.sql;
      const n = () => Number(sql.exec("SELECT COUNT(*) AS n FROM meta").one().n);
      const before = n();
      let threw = false;
      try {
        state.storage.transactionSync(() => {
          sql.exec("DELETE FROM meta");
          sql.exec("INSERT INTO meta (key,value,updated_at) VALUES ('tmp','v','t')");
          throw new Error("rollback");
        });
      } catch {
        threw = true;
      }
      return { threw, before, after: n() };
    });
    expect(outcome).toEqual({ threw: true, before: expect.any(Number), after: outcome.before });
    expect(outcome.before).toBeGreaterThan(0);
  });
});

describe("point-in-time recovery in local development", () => {
  it("is not available here, and says so rather than failing", async () => {
    const r = await call(A, "GET", "/db/bookmark");
    const body = await json(r);
    // Documented as unsupported locally; miniflare answers a placeholder of zeros, which the route must not pass off as a bookmark.
    expect(r.status).toBe(501);
    expect(body).toMatchObject({ available: false, reason: expect.stringMatching(/not available here/) });
    const restore = await call(A, "POST", "/db/restore-to-bookmark", JSON.stringify({ confirm: A, bookmark: "nope" }), { ...ADMIN, "content-type": "application/json" });
    expect(restore.status, await restore.clone().text()).toBe(501);
  });
});

describe("the daily backup in real R2", () => {
  const today = new Date().toISOString().slice(0, 10);
  it("writes a gzip of the export for one trip per tick, lists it, serves it, and prunes by age", async () => {
    const written: number[] = [];
    for (let i = 0; i < TRIPS.length + 2; i++) written.push(await backupTick(bkEnv));
    expect(written.reduce((a, b) => a + b, 0)).toBe(5); // adm-a..e, one per tick, then nothing
    expect(written.slice(-1)).toEqual([0]);
    const mine = await listBackups(bkEnv, A);
    expect(mine.map((b) => b.date)).toEqual([today]);
    const res = await call(A, "GET", `/backups/${today}`);
    expect(res.status).toBe(200);
    const text = await new Response(res.body!.pipeThrough(new DecompressionStream("gzip"))).text();
    expect(text).toMatch(/^-- trip-engine database export/);
    expect(text).toContain(`-- trip: ${A}`);
    expect(text).toMatch(/^-- end: rows=\d+$/m);
    expect(text).toContain("'it''s; a \"quote\" -- x'");
    // retention
    const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
    for (const n of [5, 31, 90]) await env.FILES.put(backupKey(A, day(n)), "old");
    expect(await pruneBackups(bkEnv, A)).toBe(2);
    expect((await listBackups(bkEnv, A)).map((b) => b.date)).toEqual([today, day(5)]);
  });

  it("keeps backups out of the file routes: no trip's or the shared file store can read them", async () => {
    // A request to the app's own file routes with a key that climbs out of the trip's folder finds nothing.
    for (const path of ["/api/img/..%2F..%2Fbackups%2Fadm-a%2F" + today + ".sql.gz", "/api/attachments/..%2F..%2Fbackups%2Fadm-a%2F" + today + ".sql.gz", "/api/journal/photos/..%2F..%2Fbackups"]) {
      const r = await SELF.fetch(`http://${host(A)}${path}`, { headers: ADMIN });
      expect(r.status, path).toBe(404);
      expect(await r.clone().text(), path).not.toMatch(/trip-engine database export/);
    }
  });
});
