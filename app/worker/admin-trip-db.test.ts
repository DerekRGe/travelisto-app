/**
 * The operator routes on a trip's database (roadmap 1.7), through the real Worker in the Node harness (each trip's
 * database is the stand-in Durable Object over node:sqlite; the real object has its own tests in worker/trip-db/).
 * Covers who may call (and from which hostname), unknown trips, export and import round trips, read-only enforcement,
 * the logs, the rate limit, and the daily backup.
 */
import { gunzipSync } from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setLogSink } from "../src/shared/log-core";
import { fixtureSettings } from "../src/test/trip-settings";
import { FIXTURE_ROOT } from "../scripts/content-root";
import { readPlanFolder } from "../scripts/plan-folder";
import { buildPlan } from "../src/shared/plan/build";
import { TICK_TABLES } from "./trip-db/admin-ops";
import { tripAdmin } from "./trip-db/remote-d1";
import { d1Usage, metered } from "./d1-budget";
import { backupKey, backupTick, listBackups, MAX_TRIPS_PER_TICK, pruneBackups, RETENTION_DAYS } from "./backup";
import { ADMIN_EMAIL, ADMIN_TOKEN, createHarness, FIXTURE_TRIP, type Harness, USERS } from "./test-harness";

let h: Harness;
const OTHER = { id: "other", host: "other.test" };
const ADMIN = () => ADMIN_EMAIL;
const emails = Object.entries(USERS).map(([email, v]) => ({ email, family: typeof v !== "string" }));
const TRAVELER = () => emails.find((e) => !e.family && e.email !== ADMIN())!.email;
const FAMILY = () => emails.find((e) => e.family)!.email;
const OUTSIDER = "outsider@example.com";

beforeAll(async () => {
  h = await createHarness();
  await h.addTrip(OTHER.id, OTHER.host, fixtureSettings());
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
});

const api = (method: string, path: string, body?: unknown, opts: Parameters<Harness["call"]>[3] = {}) => h.call(method, `/api/admin${path}`, body, { as: ADMIN(), ...opts });
const T: string = FIXTURE_TRIP.id;
const seed = (sql: string, trip = T) => h.tripDbFor(trip).prepare(sql).run();

/** Every operator route, with a body where it needs one. */
const ROUTES: [string, string, unknown?][] = [
  ["GET", "/trips"],
  ["GET", `/trips/${T}/db/version`],
  ["GET", `/trips/${T}/db/stats`],
  ["GET", `/trips/${T}/db/export`],
  ["POST", `/trips/${T}/db/import`],
  ["POST", `/trips/${T}/db/query`, { sql: "SELECT 1" }],
  ["GET", `/trips/${T}/db/bookmark`],
  ["POST", `/trips/${T}/db/restore-to-bookmark`, { confirm: T, bookmark: "x" }],
  ["GET", `/trips/${T}/backups`],
  ["GET", `/trips/${T}/file-copies`],
  ["GET", `/trips/${T}/backups/2026-01-01`],
  ["POST", `/trips/${T}/backups`],
  ["POST", `/trips/${T}/file-copies/restore`, { since: "2026-01-01" }],
  ["POST", `/trips/${T}/file-copies/release`, { confirm: T }],
  ["PUT", `/trips/${T}/files/uploads/item-1/t.pdf`],
  ["GET", `/trips/${T}/files`],
  ["GET", `/trips/${T}/settings`],
];

describe("who may call", () => {
  const denied = async (opts: NonNullable<Parameters<Harness["call"]>[3]>, status: number, host?: string) => {
    for (const [m, p, b] of ROUTES) {
      const r = await h.call(m, `/api/admin${p}`, b, { ...opts, host: host ?? opts.host });
      expect(r.status, `${m} ${p}`).toBe(status);
      expect(r.text).not.toContain("trip_");
    }
  };

  it("refuses a caller with no identity (401) on every route", async () => {
    const was = h.env.DEV_USER_EMAIL;
    h.env.DEV_USER_EMAIL = undefined;
    try {
      await denied({}, 401);
    } finally {
      h.env.DEV_USER_EMAIL = was;
    }
  });
  it("refuses a traveler, a family member and a stranger (403), from the trip's own hostname and another trip's", async () => {
    for (const email of [TRAVELER(), FAMILY(), OUTSIDER]) {
      await denied({ as: email }, 403);
      await denied({ as: email }, 403, OTHER.host);
    }
  });
  it("lets the administrator signed in through Access reach any trip, from any trip's hostname", async () => {
    for (const host of [FIXTURE_TRIP.hostname, OTHER.host]) {
      for (const id of [T, OTHER.id]) {
        const r = await api("GET", `/trips/${id}/db/version`, undefined, { host });
        expect(r.status, `${host} -> ${id}`).toBe(200);
        expect(r.json.pending).toEqual([]);
      }
    }
  });
  it("takes the bearer ADMIN_TOKEN: right works, wrong or empty is 401, and an unset secret closes that way in even for the right-looking text", async () => {
    const bearer = (t: string) => ({ as: undefined, headers: { authorization: `Bearer ${t}` } });
    expect((await api("GET", `/trips/${T}/db/version`, undefined, bearer(ADMIN_TOKEN))).status).toBe(200);
    expect((await api("GET", `/trips/${T}/db/version`, undefined, bearer("wrong"))).status).toBe(401);
    expect((await api("GET", `/trips/${T}/db/version`, undefined, bearer(""))).status).toBe(401);
    // a wrong bearer is not rescued by an administrator's Access identity beside it
    expect((await api("GET", `/trips/${T}/db/version`, undefined, { as: ADMIN(), headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    const was = h.env.ADMIN_TOKEN;
    h.env.ADMIN_TOKEN = undefined;
    try {
      expect((await api("GET", `/trips/${T}/db/version`, undefined, bearer(ADMIN_TOKEN))).status).toBe(401);
      expect((await api("GET", `/trips/${T}/db/version`, undefined, bearer("undefined"))).status).toBe(401);
      expect((await api("GET", `/trips/${T}/db/version`, undefined, bearer(""))).status).toBe(401);
    } finally {
      h.env.ADMIN_TOKEN = was;
    }
  });
  it("answers no-store everywhere", async () => {
    for (const [m, p, b] of ROUTES.filter(([m, p]) => m === "GET" && !p.includes("export") && !p.includes("backups/"))) {
      expect((await api(m, p, b)).headers.get("cache-control"), p).toBe("no-store");
    }
    expect((await api("GET", `/trips/${T}/db/export`)).headers.get("cache-control")).toBe("no-store");
  });
  it("gives a platform admin no way into a trip they are not a member of", async () => {
    expect((await h.call("GET", "/api/state", undefined, { as: ADMIN() })).status).toBe(200);
    await h.db.prepare("DELETE FROM trip_members WHERE trip_id=? AND user_id=?").bind(T, h.id("Alex")).run();
    expect((await api("GET", `/trips/${T}/db/version`)).status).toBe(200); // still an admin
    expect((await h.call("GET", "/api/state", undefined, { as: ADMIN() })).status).toBe(403);
  });
});

describe("unknown trips", () => {
  it("answers 404 for an id not in the index, or not shaped like one, and addresses no Durable Object", async () => {
    const ids = ["nope", "Nope", "a/b", "..", "x".repeat(80)];
    for (const id of ids) {
      for (const [m, p, b] of ROUTES.filter(([, p]) => p.startsWith("/trips/"))) {
        const r = await api(m, p.replace(`/trips/${T}/`, `/trips/${encodeURIComponent(id)}/`), b);
        expect(r.status, `${m} ${id} ${p}`).toBe(404);
      }
    }
    for (const id of ids) expect(h.tripDbsTouched()).not.toContain(id); // (the fixture trip of the hostname is addressed by its own request scope, as always)
  });
  it("lists trips by id, hostname, name, member count, last backup and whether its address is attached, only (nothing of a trip's data or settings beyond its name)", async () => {
    const r = await api("GET", "/trips");
    expect(r.json.trips).toEqual(expect.arrayContaining([expect.objectContaining({ id: T, hostname: FIXTURE_TRIP.hostname }), expect.objectContaining({ id: OTHER.id, hostname: OTHER.host })]));
    for (const t of r.json.trips) expect(Object.keys(t).sort()).toEqual(["address_note", "created_at", "hostname", "id", "last_backup_at", "members", "name", "status"]);
  });
});

describe("version and stats", () => {
  it("reports applied and pending migrations, row counts and a size", async () => {
    await seed("INSERT INTO meta (key,value,updated_at) VALUES ('k','v','t')");
    const v = await api("GET", `/trips/${T}/db/version`);
    expect(v.json.applied.length).toBeGreaterThan(40);
    expect(v.json.latest).toBe(v.json.applied.at(-1).name);
    const s = await api("GET", `/trips/${T}/db/stats`);
    expect(s.json.tables.meta).toBeGreaterThanOrEqual(1);
    expect(s.json.rows).toBeGreaterThanOrEqual(1);
    expect(typeof s.json.databaseSizeBytes).toBe("number");
  });
});

/** Awkward values, in tables of different shapes; written as SQL so the storage classes are exactly what is stated. */
async function seedAwkward(trip: string) {
  await seed("INSERT INTO meta (key,value,updated_at) VALUES ('quote','it''s; a \"quote\" -- not a comment','t')", trip);
  await seed("INSERT INTO meta (key,value,updated_at) VALUES ('lines','a'||char(10)||'b'||char(13)||char(10)||''||char(10)||'tail','t')", trip);
  await seed("INSERT INTO meta (key,value,updated_at) VALUES ('uni','café 日本語 🙂   ✓','t')", trip);
  await seed("INSERT INTO meta (key,value,updated_at) VALUES ('blob',X'00FF10','t')", trip);
  await seed("INSERT INTO meta (key,value,updated_at) VALUES ('empty','','t')", trip);
  await seed("INSERT INTO meta (key,value,updated_at) VALUES ('sql-ish','''); DELETE FROM meta; --','t')", trip);
  const ex = (id: string, amount: string, extra = "NULL") => `INSERT INTO expenses (id,kind,paid_by_id,amount,currency,description,category,date,split_ids,city,created_by_id,created_at,amount_local) VALUES ('${id}','expense','seed-alex',${amount},'XXX','d','food','2026-12-25','[]',NULL,'seed-alex','t',${extra})`;
  await seed(ex("e-int", "10"), trip); // INTEGER literal into a REAL column becomes REAL 10.0
  await seed(ex("e-real", "0.1+0.2"), trip);
  await seed(ex("e-big", "1.7976931348623157e308", "-2.5e-300"), trip);
  await seed(ex("e-null", "1"), trip);
  await seed("INSERT INTO journal_posts (id,author,author_id,trip_date,body,created_at) VALUES ('p-null','Alex','alex@example.test','2026-12-26','b','t')", trip);
  await seed(`INSERT INTO journal_posts (id,author,author_id,trip_date,body,created_at) VALUES ('p-big','Alex','alex@example.test','2026-12-26','${"é".repeat(300_000)}','t')`, trip); // 600 KB: far past the 100 KB statement limit as a literal
}

const typesOf = async (trip: string) => (await h.tripDbFor(trip).prepare("SELECT 'meta.'||key AS k, typeof(value) AS t, length(CAST(value AS BLOB)) AS n FROM meta WHERE key IN ('blob','quote','lines','uni','empty') UNION ALL SELECT 'exp.'||id, typeof(amount)||'/'||typeof(amount_local), length(CAST(amount AS TEXT)) FROM expenses ORDER BY 1").all()).results;
const dataLines = (sql: string) => sql.split("\n").filter((l) => l.startsWith("INSERT INTO"));

describe("export and import", () => {
  it("exports one .sql file with the header, every table's rows, the schema and a footer", async () => {
    await seedAwkward(T);
    const r = await api("GET", `/trips/${T}/db/export`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-disposition")).toMatch(new RegExp(`^attachment; filename="${T}-\\d{8}T\\d{6}\\.sql"$`));
    const head = r.text.split("\n").filter((l) => l.startsWith("-- ")).slice(0, 5);
    expect(head).toEqual(expect.arrayContaining(["-- format: trip-db-sql/1", `-- trip: ${T}`]));
    expect(r.text).toMatch(/^-- schema-version: \d{4}_/m);
    expect(r.text).toMatch(/^-- exported-at: \d{4}-\d\d-\d\dT/m);
    expect(r.text).toMatch(/^-- consistency: snapshot/m);
    expect(r.text).toContain("CREATE TABLE expenses");
    expect(r.text.trimEnd().split("\n").at(-1)).toMatch(/^-- end: rows=\d+$/);
    // every data line is one physical line, even for a value with newlines in it
    expect(dataLines(r.text).some((l) => l.includes("char(10)"))).toBe(true);
  });

  it("loads into stock SQLite (node:sqlite) with the same row counts and the same storage classes", async () => {
    await seedAwkward(T);
    const dump = (await api("GET", `/trips/${T}/db/export`)).text;
    const lite = new DatabaseSync(":memory:");
    lite.exec(dump);
    const stats = (await api("GET", `/trips/${T}/db/stats`)).json.tables as Record<string, number>;
    expect(Object.entries(stats)).not.toHaveLength(0);
    for (const [table, n] of Object.entries(stats)) expect((lite.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as { n: number }).n, table).toBe(n);
    expect(lite.prepare("SELECT typeof(value) AS t FROM meta WHERE key='blob'").get()).toEqual({ t: "blob" });
    expect(lite.prepare("SELECT typeof(amount) AS t FROM expenses WHERE id='e-int'").get()).toEqual({ t: "real" });
    expect(lite.prepare("SELECT value FROM meta WHERE key='sql-ish'").get()).toEqual({ value: "'); DELETE FROM meta; --" });
    expect((lite.prepare("SELECT length(body) AS n FROM journal_posts WHERE id='p-big'").get() as { n: number }).n).toBe(300_000);
    expect((lite.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='index'").get() as { n: number }).n).toBeGreaterThan(5);
  });

  it("imports into a new trip and gives back the same data: counts, awkward values and storage classes, and a second export that matches the first", async () => {
    await seedAwkward(T);
    const dump = (await api("GET", `/trips/${T}/db/export`)).text;
    const r = await api("POST", `/trips/${OTHER.id}/db/import`, undefined, { raw: dump });
    expect(r.status, r.text).toBe(200);
    expect(r.json).toMatchObject({ imported: true, from: { trip: T } });
    const a = (await api("GET", `/trips/${T}/db/stats`)).json.tables;
    const b = (await api("GET", `/trips/${OTHER.id}/db/stats`)).json.tables;
    expect(b).toEqual(a);
    expect(await typesOf(OTHER.id)).toEqual(await typesOf(T));
    const val = async (trip: string, key: string) => (await h.tripDbFor(trip).prepare("SELECT value FROM meta WHERE key=?").bind(key).first<{ value: unknown }>())?.value;
    for (const k of ["quote", "lines", "uni", "empty", "sql-ish"]) expect(await val(OTHER.id, k), k).toBe(await val(T, k));
    expect(await val(OTHER.id, "lines")).toBe("a\nb\r\n\ntail");
    expect((await h.tripDbFor(OTHER.id).prepare("SELECT length(body) AS n FROM journal_posts WHERE id='p-big'").first<{ n: number }>())?.n).toBe(300_000);
    const again = (await api("GET", `/trips/${OTHER.id}/db/export`)).text;
    expect(dataLines(again).filter((l) => !l.startsWith('INSERT INTO "_trip_migrations"'))).toEqual(dataLines(dump).filter((l) => !l.startsWith('INSERT INTO "_trip_migrations"')));
  });

  it("refuses an import into a database that holds data (409) and changes nothing", async () => {
    await seedAwkward(T);
    const dump = (await api("GET", `/trips/${T}/db/export`)).text;
    await seed("INSERT INTO comments (id,target_id,user_id,body,created_at) VALUES ('c1','x','seed-alex','keep me','t')", OTHER.id);
    const before = JSON.stringify((await api("GET", `/trips/${OTHER.id}/db/stats`)).json.tables);
    const r = await api("POST", `/trips/${OTHER.id}/db/import`, undefined, { raw: dump });
    expect(r.status).toBe(409);
    expect(r.json.error).toMatch(/not empty/);
    expect(JSON.stringify((await api("GET", `/trips/${OTHER.id}/db/stats`)).json.tables)).toBe(before);
    expect((await api("POST", `/trips/${T}/db/import`, undefined, { raw: dump })).status).toBe(409); // not over itself either
  });

  it("accepts a trip that only the 5-minute tick has written to (meta, exchange rates, weather), replacing those rows", async () => {
    await seedAwkward(T);
    const dump = (await api("GET", `/trips/${T}/db/export`)).text;
    await seed("INSERT INTO meta (key,value,updated_at) VALUES ('tick-mark','1','t')", OTHER.id);
    const r = await api("POST", `/trips/${OTHER.id}/db/import`, undefined, { raw: dump });
    expect(r.status, r.text).toBe(200);
    expect((await h.tripDbFor(OTHER.id).prepare("SELECT COUNT(*) AS n FROM meta WHERE key='tick-mark'").first<{ n: number }>())?.n).toBe(0);
  });

  it("accepts a new trip after real ticks of the timer, whatever tables they wrote to", async () => {
    // Within the sample trips' dates: long after them the tick archives both, and stores nothing.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-02-10T12:00:00Z") });
    await seedAwkward(T);
    const rate = "INSERT INTO fx_days (date,rate_date,rates,source,fetched_at) VALUES (?,?,?,?,?)";
    await h.tripDbFor(T).prepare(rate).bind("2027-02-10", "2027-02-09", '{"AUD":4.65}', "ecb", "2027-02-10T00:00:00Z").run();
    // A proposal of the old trip's with an id of the sample plan's, still open in the file.
    const sampleId = (JSON.parse(buildPlan(readPlanFolder(FIXTURE_ROOT), { generatedAt: "2027-02-01T12:00:00.000Z" }).files!.content) as { changesets: { id: string }[] }).changesets[0]!.id;
    const open = { changeset_id: sampleId, first_seen_at: "2026-11-01T00:00:00Z", outcome: null, applied_at: null };
    await h.tripDbFor(T).prepare("INSERT INTO proposal_outcomes (changeset_id,first_seen_at,outcome,applied_at) VALUES (?,?,?,?)").bind(...Object.values(open)).run();
    const dump = (await api("GET", `/trips/${T}/db/export`)).text;
    const local = globalThis.fetch;
    const rates = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.hostname !== "api.frankfurter.dev") return local(input, init);
      if (url.pathname.endsWith("/currencies")) return Response.json({ AUD: "AUD", CAD: "CAD", EUR: "EUR", USD: "USD" });
      const asked = (url.searchParams.get("symbols") ?? "").split(",").filter(Boolean);
      return Response.json({ amount: 1, base: url.searchParams.get("base"), date: url.pathname.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? new Date().toISOString().slice(0, 10), rates: Object.fromEntries(asked.map((c) => [c, 1.5])) });
    });
    // A trip that has never published reads the deployment's own sample plan (worker/plan/published.ts), proposals included.
    const assets = h.env.ASSETS;
    const sample = JSON.parse(buildPlan(readPlanFolder(FIXTURE_ROOT), { generatedAt: "2027-02-01T12:00:00.000Z" }).files!.content) as unknown;
    h.env.ASSETS = { fetch: async (req: Request) => (new URL(req.url).pathname === "/content/content.json" ? Response.json(sample) : assets.fetch(req)) } as unknown as Fetcher;
    try {
      // Nine days apart, so the second finds the sample's proposals closed and writes what it writes then.
      vi.setSystemTime(new Date("2027-02-01T12:00:00Z"));
      await h.scheduled();
      vi.setSystemTime(new Date("2027-02-10T12:00:00Z"));
      await h.scheduled();
    } finally {
      h.env.ASSETS = assets;
      rates.mockRestore();
      vi.useRealTimers();
    }
    const written = Object.entries((await api("GET", `/trips/${OTHER.id}/db/stats`)).json.tables as Record<string, number>).filter(([, n]) => n > 0).map(([t]) => t);
    expect(written, "the sample plan's proposals are not this trip's").not.toContain("proposal_outcomes");
    expect(written.filter((t) => !TICK_TABLES.includes(t)), "tables the timer writes to in an empty trip: an import has to be able to replace them (TICK_TABLES)").toEqual([]);
    // What an earlier release's tick left behind in such a trip.
    await seed(`INSERT INTO proposal_outcomes (changeset_id,first_seen_at,outcome,closed_at) VALUES ('${sampleId}','2027-02-01','expired','2027-02-02')`, OTHER.id);
    const rateOf = async () => (await h.tripDbFor(OTHER.id).prepare("SELECT date, rate_date, rates FROM fx_days").all()).results;
    expect(await rateOf(), "the tick stored no rate of its own for the day, so this test shows nothing").toContainEqual(expect.objectContaining({ date: "2027-02-10", rates: expect.stringContaining("0.6667") }));
    const r = await api("POST", `/trips/${OTHER.id}/db/import`, undefined, { raw: dump });
    expect(r.status, r.text).toBe(200);
    expect(await rateOf()).toEqual([{ date: "2027-02-10", rate_date: "2027-02-09", rates: '{"AUD":4.65}' }]);
    expect((await h.tripDbFor(OTHER.id).prepare("SELECT changeset_id, first_seen_at, outcome, applied_at FROM proposal_outcomes").all()).results).toEqual([open]);
  });

  it("refuses a trip where a proposal has been dealt with (409), and keeps it", async () => {
    await seedAwkward(T);
    const dump = (await api("GET", `/trips/${T}/db/export`)).text;
    await seed("INSERT INTO proposal_outcomes (changeset_id,first_seen_at,applied_at) VALUES ('p1','t','t')", OTHER.id);
    const r = await api("POST", `/trips/${OTHER.id}/db/import`, undefined, { raw: dump });
    expect(r.status).toBe(409);
    expect(r.json.error).toMatch(/already dealt with/);
    expect((await h.tripDbFor(OTHER.id).prepare("SELECT changeset_id, applied_at FROM proposal_outcomes").all()).results).toEqual([{ changeset_id: "p1", applied_at: "t" }]);
  });

  const bad = async (mutate: (dump: string) => string, status: number, message: RegExp) => {
    await seedAwkward(T);
    const dump = (await api("GET", `/trips/${T}/db/export`)).text;
    const r = await api("POST", `/trips/${OTHER.id}/db/import`, undefined, { raw: mutate(dump) });
    expect(r.status, r.text).toBe(status);
    expect(r.json.error).toMatch(message);
    // all or nothing: the target holds nothing, and a good file still goes in afterwards
    expect((await api("GET", `/trips/${OTHER.id}/db/stats`)).json.rows).toBe(0);
    expect((await api("POST", `/trips/${OTHER.id}/db/import`, undefined, { raw: dump })).status).toBe(200);
  };
  it("refuses a file that is cut short (no footer), and keeps nothing", async () => {
    await bad((d) => d.slice(0, Math.floor(d.length * 0.6)), 400, /cut short|bad line|unterminated|malformed/);
    await h.reset();
    await bad((d) => d.replace(/-- end: rows=\d+\n$/, ""), 400, /cut short/);
  });
  it("refuses a wrong footer count, a bad line in the middle (after rows were loaded) and a file that is not an export", async () => {
    await bad((d) => d.replace(/-- end: rows=(\d+)/, (_m, n) => `-- end: rows=${Number(n) + 1}`), 400, /footer says/);
    await h.reset();
    await bad((d) => {
      const lines = d.split("\n");
      const at = lines.findLastIndex((l) => l.startsWith("INSERT INTO"));
      lines.splice(at, 0, `INSERT INTO "meta" ("key","value","updated_at") VALUES ('x',(SELECT 1),'t');`);
      return lines.join("\n");
    }, 400, /bad line/);
    await h.reset();
    await bad((d) => d.replace('INSERT INTO "meta"', 'INSERT INTO "no_such_table"'), 400, /unknown table/);
    await h.reset();
    const r = await api("POST", `/trips/${OTHER.id}/db/import`, undefined, { raw: "SELECT 1;\n" });
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/not a trip database export|no header/);
  });
  it("refuses an export from a different schema (409) and counts that disagree with the header (400)", async () => {
    await bad((d) => d.replace(/^-- migration: (.+)$/m, "-- migration: 0000_unrelated.sql"), 409, /schema version differs/);
    await h.reset();
    await bad((d) => d.replace(/^-- table: meta (\d+)$/m, (_m, n) => `-- table: meta ${Number(n) + 5}`), 400, /row counts differ/);
  });
  it("serves nothing from a database whose import was interrupted, until it is imported again", async () => {
    const admin = (await import("./trip-db/remote-d1")).tripAdmin(h.env, OTHER.id);
    await admin.importBegin();
    await expect(h.tripDbFor(OTHER.id).prepare("SELECT 1 FROM meta").all()).rejects.toThrow(/being restored/);
    await admin.importAbort();
    expect((await h.tripDbFor(OTHER.id).prepare("SELECT COUNT(*) AS n FROM meta").first<{ n: number }>())?.n).toBe(0);
  });
});

describe("read-only query", () => {
  const q = (sql: string) => api("POST", `/trips/${T}/db/query`, { sql });
  const rows = async () => (await seed("SELECT 1")) && (await h.tripDbFor(T).prepare("SELECT COUNT(*) AS n FROM meta").first<{ n: number }>())?.n;

  it("answers a SELECT, EXPLAIN, a read-only PRAGMA and a table-valued pragma", async () => {
    await seed("INSERT INTO meta (key,value,updated_at) VALUES ('k','v','t')");
    const sel = await q("SELECT key, value FROM meta WHERE key='k'; ");
    expect(sel.json).toEqual({ columns: ["key", "value"], rows: [["k", "v"]], truncated: false });
    expect((await q("EXPLAIN QUERY PLAN SELECT * FROM meta")).status).toBe(200);
    expect((await q("PRAGMA table_info(meta)")).json.rows.length).toBe(3);
    expect((await q("SELECT name FROM pragma_table_info('meta')")).json.rows).toEqual([["key"], ["value"], ["updated_at"]]);
    expect((await q("WITH x AS (SELECT 1 AS a) SELECT a FROM x")).status).toBe(200);
    expect((await q("SELECT replace('abc','b','')")).json.rows).toEqual([["ac"]]);
    expect((await q("SELECT 'DELETE FROM meta' AS s -- insert")).status).toBe(200); // keywords in strings and comments are not statements
  });

  it("refuses everything that writes, or is not one statement, and the data is untouched", async () => {
    await seed("INSERT INTO meta (key,value,updated_at) VALUES ('k','v','t')");
    const before = await rows();
    const refused = [
      "INSERT INTO meta (key,value,updated_at) VALUES ('x','y','z')",
      "DELETE FROM meta",
      "UPDATE meta SET value='x'",
      "REPLACE INTO meta (key,value,updated_at) VALUES ('k','x','z')",
      "DROP TABLE meta",
      "CREATE TABLE t (a)",
      "ALTER TABLE meta ADD COLUMN z",
      "PRAGMA writable_schema=1",
      "PRAGMA writable_schema",
      "PRAGMA journal_mode=DELETE",
      "PRAGMA user_version=5",
      "PRAGMA foreign_keys=OFF",
      "SELECT 1; DELETE FROM meta",
      "SELECT 1; SELECT 2",
      "ATTACH DATABASE ':memory:' AS x",
      "DETACH DATABASE x",
      "WITH x AS (SELECT 'k' AS k) DELETE FROM meta WHERE key IN (SELECT k FROM x)",
      "WITH x AS (SELECT 1) INSERT INTO meta (key,value,updated_at) SELECT 'a','b','c' FROM x",
      "VACUUM",
      "BEGIN",
      "COMMIT",
      "SAVEPOINT a",
      "SELECT 1 /* unterminated",
      "SELECT 'unterminated",
      "",
      "   ",
    ];
    for (const sql of refused) {
      const r = await q(sql);
      expect([400], `${sql} -> ${r.status} ${r.text}`).toContain(r.status);
    }
    expect(await rows()).toBe(before);
    expect((await h.tripDbFor(T).prepare("SELECT value FROM meta WHERE key='k'").first<{ value: string }>())?.value).toBe("v");
  });

  it("caps rows and bytes", async () => {
    await h.tripDbFor(T).batch(Array.from({ length: 700 }, (_, i) => h.tripDbFor(T).prepare("INSERT INTO meta (key,value,updated_at) VALUES (?,?,'t')").bind(`row-${i}`, "x".repeat(10))));
    const many = await q("SELECT key FROM meta");
    expect(many.json.rows.length).toBe(500);
    expect(many.json.truncated).toBe(true);
    await seed(`INSERT INTO meta (key,value,updated_at) VALUES ('fat','${"y".repeat(250_000)}','t')`);
    const fat = await q("SELECT key, value FROM meta WHERE key IN ('fat','row-1') ORDER BY key");
    expect(fat.json.truncated).toBe(true);
    expect(JSON.stringify(fat.json).length).toBeLessThan(300_000);
  });

  it("rate-limits queries and refuses a body that is not one", async () => {
    expect((await api("POST", `/trips/${T}/db/query`, { nosql: 1 })).status).toBe(400);
    expect((await api("POST", `/trips/${T}/db/query`, { sql: "x".repeat(30_000) })).status).toBe(400);
    let last = 0;
    for (let i = 0; i < 35; i++) last = (await q("SELECT 1")).status;
    expect(last).toBe(429);
  });
});

describe("point-in-time recovery routes", () => {
  it("answer 'not available here' where the platform has none (local development), restore included", async () => {
    const b = await api("GET", `/trips/${T}/db/bookmark`);
    expect(b.status).toBe(501);
    expect(b.json).toMatchObject({ available: false, reason: expect.stringMatching(/not available here/) });
    const r = await api("POST", `/trips/${T}/db/restore-to-bookmark`, { confirm: T, bookmark: "anything" });
    expect(r.status).toBe(501);
    expect((await api("POST", `/trips/${T}/db/restore-to-bookmark`, { bookmark: "anything" })).status).toBe(400); // no confirmation
    expect((await api("POST", `/trips/${T}/db/restore-to-bookmark`, { confirm: "other", bookmark: "x" })).status).toBe(400);
    expect((await api("GET", `/trips/${T}/db/bookmark?at=not-a-time`)).status).toBe(400);
  });
});

describe("logs", () => {
  const lines: string[] = [];
  beforeEach(() => {
    lines.length = 0;
    setLogSink((l) => lines.push(JSON.stringify(l)));
  });
  afterEach(() => setLogSink(null));

  it("record the trip, the action and counts, never the SQL, the rows or the token", async () => {
    await seed("INSERT INTO meta (key,value,updated_at) VALUES ('k','SECRET-ROW-VALUE','t')");
    await api("POST", `/trips/${T}/db/query`, { sql: "SELECT value FROM meta WHERE key='SECRET-SQL-TEXT' OR 1=1" });
    await api("POST", `/trips/${T}/db/query`, { sql: "DELETE FROM meta -- SECRET-SQL-TEXT" });
    const dump = (await api("GET", `/trips/${T}/db/export`)).text;
    await api("POST", `/trips/${OTHER.id}/db/import`, undefined, { raw: dump });
    await api("GET", `/trips/${T}/db/stats`, undefined, { as: undefined, headers: { authorization: `Bearer ${ADMIN_TOKEN}` } });
    await api("GET", `/trips/${T}/db/stats`, undefined, { as: undefined, headers: { authorization: "Bearer SECRET-BAD-TOKEN" } });
    const all = lines.join("\n");
    for (const secret of ["SECRET-ROW-VALUE", "SECRET-SQL-TEXT", ADMIN_TOKEN, "SECRET-BAD-TOKEN", "DELETE FROM meta"]) expect(all, secret).not.toContain(secret);
    const calls = lines.map((l) => JSON.parse(l)).filter((l) => l.event === "admin.db_call");
    const actions = calls.map((l) => l.fields.action);
    expect(actions).toEqual(expect.arrayContaining(["query", "export", "import", "stats"]));
    expect(calls).not.toHaveLength(0);
    for (const c of calls) expect(c.fields.trip).toMatch(/^[a-z0-9-]+$/);
    expect(calls.find((c) => c.fields.action === "export" && c.fields.rows)?.fields.rows).toBeGreaterThan(0);
    expect(calls.find((c) => c.fields.action === "import")?.fields.rows).toBeGreaterThan(0);
  });
});

describe("the daily backup", () => {
  beforeEach(async () => {
    h.env.BACKUPS = undefined; // on
    await h.db.prepare("UPDATE trips SET last_backup_at=NULL, last_backup_mark=NULL, backup_attempt_at=NULL").run();
    const keys = (await h.files.list({ prefix: "backups/" })).objects.map((o) => o.key);
    if (keys.length) await h.files.delete(keys);
  });
  afterEach(() => {
    h.env.BACKUPS = "off";
  });
  const today = () => new Date().toISOString().slice(0, 10);

  it("writes backups/<trip>/<date>.sql.gz that gunzips to a loadable export, one trip per tick, once a day", async () => {
    expect(MAX_TRIPS_PER_TICK).toBe(1);
    await seedAwkward(T);
    expect(await backupTick(h.env)).toBe(1);
    expect(await backupTick(h.env)).toBe(1); // the second trip, next tick
    expect(await backupTick(h.env)).toBe(0); // both done today
    const mine = await listBackups(h.env, T);
    expect(mine.map((b) => b.date)).toEqual([today()]);
    const obj = await h.files.get(backupKey(T, today()));
    const sql = gunzipSync(Buffer.from(await obj!.arrayBuffer())).toString("utf8");
    const lite = new DatabaseSync(":memory:");
    lite.exec(sql);
    expect((lite.prepare("SELECT COUNT(*) AS n FROM expenses").get() as { n: number }).n).toBe(4);
    expect(sql).toMatch(/^-- end: rows=\d+$/m);
    expect((await listBackups(h.env, OTHER.id)).length).toBe(1);
  });

  it("a trip nobody touched is written again when its people changed, and not otherwise", async () => {
    // A bookmark exists only on a deployed Durable Object: this one never moves, as for a trip nobody writes to.
    const ns = h.env.TRIP_DB;
    h.env.TRIP_DB = {
      idFromName: (n: string) => ns.idFromName(n),
      get: (id: never) => new Proxy(ns.get(id) as unknown as Record<string, unknown>, { get: (t, p) => { const v = p === "bookmark" ? async () => ({ ok: true, value: { available: true, bookmark: "b-1" } }) : Reflect.get(t, p); return typeof v === "function" ? v.bind(t) : v; } }),
    } as never;
    const day = (n: number) => new Date(Date.parse("2027-03-01T10:00:00Z") + n * 86_400_000);
    // Both trips each day.
    const ticks = async (n: number) => (await backupTick(h.env, day(n))) + (await backupTick(h.env, day(n)));
    try {
      expect(await ticks(0)).toBe(2);
      expect(await ticks(1)).toBe(0);
      await h.db.prepare("UPDATE trip_members SET role='traveler' WHERE trip_id=? AND role='follower'").bind(T).run();
      expect(await ticks(2)).toBe(1);
      expect((await listBackups(h.env, T)).map((b) => b.date)).toEqual(["2027-03-03", "2027-03-01"]);
      expect(await ticks(3)).toBe(0);
      // Someone promoted for the moment the file is being written: the file and the mark are of the same people, so nothing is missed after.
      const role = (to: string) => h.db.prepare("UPDATE trip_members SET role=? WHERE trip_id=? AND display_name='Mum'").bind(to, T).run();
      await h.db.prepare("UPDATE trips SET last_backup_mark=NULL WHERE id=?").bind(T).run();
      const wait = h.hold(/SELECT life/);
      const writing = ticks(4);
      await wait.reached;
      await role("owner");
      wait.release();
      expect(await writing).toBe(1);
      await role("traveler");
      const sql = gunzipSync(Buffer.from(await (await h.files.get(backupKey(T, "2027-03-05")))!.arrayBuffer())).toString("utf8");
      expect(sql).toMatch(/-- roster: .*"name":"Mum","role":"traveler"/);
      expect(await ticks(5)).toBe(0);
    } finally {
      h.env.TRIP_DB = ns;
    }
  });

  describe("a tick short of D1 queries (A.2)", () => {
    const lines: { event: string; fields: Record<string, unknown> }[] = [];
    beforeEach(() => {
      lines.length = 0;
      setLogSink((l) => lines.push(l as never));
    });
    afterEach(() => {
      setLogSink(null);
      h.env.D1_QUERY_LIMIT = undefined;
    });
    const events = (name: string) => lines.filter((l) => l.event === name);

    it("a backup put off for room logs backup.deferred, and the tick adds it up in one cron.deferred line", async () => {
      h.env.D1_QUERY_LIMIT = "10"; // 10 - the 8 kept back: no room for the backup's 8
      await h.scheduled();
      expect(events("backup.deferred")).toEqual([expect.objectContaining({ fields: expect.objectContaining({ limit: 10 }) })]);
      const sum = events("cron.deferred");
      expect(sum).toHaveLength(1);
      expect(sum[0]!.fields).toMatchObject({ limit: 10 });
      expect(sum[0]!.fields.n).toBeGreaterThanOrEqual(1);
      expect((await listBackups(h.env, T)).length).toBe(0);
    });

    it("a tight budget with every trip already backed up today waits for nothing: no backup.deferred, no deferral counted", async () => {
      await backupTick(h.env);
      await backupTick(h.env); // both trips done today
      lines.length = 0;
      h.env.D1_QUERY_LIMIT = "9"; // room for the one question (which trips are due), not for a backup
      const env = metered(h.env);
      expect(await backupTick(env)).toBe(0);
      expect(events("backup.deferred")).toHaveLength(0);
      expect(d1Usage(env)?.deferred).toBe(0);
    });

    it("a tight budget with a trip due counts one deferral and logs it", async () => {
      h.env.D1_QUERY_LIMIT = "9";
      const env = metered(h.env);
      expect(await backupTick(env)).toBe(0);
      expect(events("backup.deferred")).toHaveLength(1);
      expect(d1Usage(env)?.deferred).toBe(1);
    });

    it("a tick with room puts nothing off and writes neither line", async () => {
      h.env.D1_QUERY_LIMIT = "1000";
      await h.scheduled();
      expect(events("backup.deferred")).toHaveLength(0);
      expect(events("cron.deferred")).toHaveLength(0);
      expect((await listBackups(h.env, T)).length + (await listBackups(h.env, OTHER.id)).length).toBe(1);
    });
  });

  it("is off when BACKUPS=off, and does nothing without the bucket", async () => {
    h.env.BACKUPS = "off";
    expect(await backupTick(h.env)).toBe(0);
    h.env.BACKUPS = undefined;
    expect(await backupTick({ ...h.env, FILES: undefined })).toBe(0);
  });

  it("runs inside the real tick (the platform step), and a quiet tick afterwards stays quiet", async () => {
    await h.scheduled();
    await h.scheduled();
    await h.scheduled();
    expect((await listBackups(h.env, T)).length + (await listBackups(h.env, OTHER.id)).length).toBe(2);
  });

  it("deletes backups older than the retention but never a trip's newest", async () => {
    const put = (d: string) => h.files.put(backupKey(T, d), "x");
    const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
    for (const n of [1, 10, RETENTION_DAYS - 1, RETENTION_DAYS + 1, 90, 400]) await put(day(n));
    expect(await pruneBackups(h.env, T)).toBe(3);
    expect((await listBackups(h.env, T)).map((b) => b.date)).toEqual([day(1), day(10), day(RETENTION_DAYS - 1)]);
    // only old ones left: the newest of them stays
    for (const b of await listBackups(h.env, T)) await h.files.delete(b.key);
    for (const n of [50, 60, 70]) await put(day(n));
    expect(await pruneBackups(h.env, T)).toBe(2);
    expect((await listBackups(h.env, T)).map((b) => b.date)).toEqual([day(50)]);
  });

  it("is listed and downloaded through the admin routes, and 'back up now' writes today's", async () => {
    expect((await api("GET", `/trips/${T}/backups`)).json.backups).toEqual([]);
    const now = await api("POST", `/trips/${T}/backups`);
    expect(now.status, now.text).toBe(200);
    expect(now.json.date).toBe(today());
    const list = (await api("GET", `/trips/${T}/backups`)).json.backups;
    expect(list.map((b: { date: string }) => b.date)).toEqual([today()]);
    const got = await h.call("GET", `/api/admin/trips/${T}/backups/${today()}`, undefined, { as: ADMIN() });
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("application/gzip");
    expect((await api("GET", `/trips/${T}/backups/1999-01-01`)).status).toBe(404);
    expect((await api("GET", `/trips/${T}/backups/..%2F..%2Fother`)).status).toBe(404);
    // another trip's backup is not reachable through this trip's id
    await h.files.put(backupKey(OTHER.id, "2026-02-02"), "other trip's");
    expect((await api("GET", `/trips/${T}/backups/2026-02-02`)).status).toBe(404);
  });

  it("a failed export is logged, not thrown, and the trip is retried later (not on the very next tick)", async () => {
    const real = h.env.FILES;
    h.env.FILES = { ...real, put: async () => Promise.reject(new Error("injected R2 failure")), list: real!.list.bind(real) } as unknown as R2Bucket;
    try {
      expect(await backupTick(h.env)).toBe(0);
      const attempted = await h.db.prepare("SELECT COUNT(*) AS n FROM trips WHERE backup_attempt_at IS NOT NULL AND last_backup_at IS NULL").first<{ n: number }>();
      expect(attempted?.n).toBe(1);
    } finally {
      h.env.FILES = real;
    }
    expect(await backupTick(h.env)).toBe(1); // the other trip is next, not the one that just failed
  });
});

describe("the people in an export (roadmap 2.2)", () => {
  const dumpOf = async () => (await api("GET", `/trips/${T}/db/export`)).text;
  const rosterOf = (dump: string) => dump.split("\n").filter((l) => l.startsWith("-- roster: ")).map((l) => JSON.parse(l.slice("-- roster: ".length)));

  it("names the people the ids are in the header (id, name, role, who left; no address), and import into a NEW trip restores their memberships", async () => {
    await h.call("POST", "/api/comments", { target_id: "h-1", body: "Blair was here" }, { as: "blair@example.com" });
    await h.call("DELETE", `/api/trip/members/${h.id("Casey")}`, undefined, { as: ADMIN() });
    const dump = await dumpOf();
    const roster = rosterOf(dump);
    expect(roster).toEqual(
      expect.arrayContaining([
        { id: h.id("Alex"), name: "Alex", role: "owner", left: false },
        { id: h.id("Blair"), name: "Blair", role: "traveler", left: false },
        { id: h.id("Casey"), name: "Casey", role: "traveler", left: true },
        { id: h.id("Mum"), name: "Mum", role: "follower", left: false },
      ]),
    );
    expect(dump.split("-- section: tables")[0], "the header carries no address").not.toMatch(/@/);

    await h.addTrip("restore-new", "restore.test", fixtureSettings(), undefined, { members: false });
    const r = await api("POST", "/trips/restore-new/db/import", undefined, { raw: dump });
    expect(r.status, r.text).toBe(200);
    expect(r.json.people).toEqual({ restored: 4, already: 0, reinvite: [] });
    // the people can come in at the new trip, and see their own words under their name; the one who had left cannot
    const s = await h.call("GET", "/api/state", undefined, { as: "blair@example.com", host: "restore.test" });
    expect(s.status).toBe(200);
    expect(s.json.comments[0]).toMatchObject({ user: "Blair", body: "Blair was here" });
    expect(s.json.people[h.id("Casey")]).toEqual({ name: "Casey", role: "former", left: true });
    expect((await h.call("GET", "/api/state", undefined, { as: "casey@example.com", host: "restore.test" })).status).toBe(403);
  });

  it("reports who must be invited again: an account that does not exist here (an export from another deployment) is listed, not invented", async () => {
    await h.call("POST", "/api/comments", { target_id: "h-1", body: "Mum was here" }, { as: "blair@example.com" });
    const dump = await dumpOf();
    await h.addTrip("restore-two", "restore2.test", fixtureSettings(), undefined, { members: false });
    await h.db.prepare('DELETE FROM "user" WHERE id=?').bind(h.id("Mum")).run();
    const r = await api("POST", "/trips/restore-two/db/import", undefined, { raw: dump });
    expect(r.status, r.text).toBe(200);
    expect(r.json.people.reinvite).toEqual([{ id: h.id("Mum"), name: "Mum", reason: "no_account" }]);
    expect(r.json.people.restored).toBe(3);
  });

  it("importing back into the same trip changes no one's membership", async () => {
    const dump = await dumpOf();
    await tripAdmin(h.env, T).destroy(T);
    const r = await api("POST", `/trips/${T}/db/import`, undefined, { raw: dump });
    expect(r.status, r.text).toBe(200);
    expect(r.json.people).toEqual({ restored: 0, already: 4, reinvite: [] });
  });
});
