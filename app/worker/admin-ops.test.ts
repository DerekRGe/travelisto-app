/**
 * The pieces of the operator tools (roadmap 1.7) that a route test cannot reach on its own: the second layer of the
 * read-only guard, the export's write hold, the point-in-time-recovery wiring against a fake, the import grammar, and the
 * rule that the backups prefix of the bucket is reachable from nowhere but the two modules that own it.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sharedFiles, tripFiles } from "./files";
import type { ExportRowsPage, Pitr } from "./trip-db/admin-ops";
import { TripDbCore } from "./trip-db/core";
import { dataTables } from "./trip-db/dump";
import type { StorageLike } from "./trip-db/local-d1";
import { MIGRATIONS } from "./trip-db/migrations";
import { NodeStorage } from "./trip-db/test-stand-in";
import { checkReadOnlySql, insertFor, parseInsert } from "./trip-db/sql-dump";
import { unwrap } from "./trip-db/result";
import { runWithTrip } from "./trip-context";
import { fixtureSettings } from "../src/test/trip-settings";

vi.mock("./trip-db/sql-dump", async (orig) => {
  const real = await orig<typeof import("./trip-db/sql-dump")>();
  return { ...real, checkReadOnlySql: (sql: string) => (globalThis as { __noCheck?: boolean }).__noCheck ? { ok: true as const, sql } : real.checkReadOnlySql(sql) };
});

const core = (name = "t1", pitr?: Pitr) => {
  const storage = new NodeStorage();
  return { storage, core: new TripDbCore(storage as unknown as StorageLike, () => name, () => MIGRATIONS, pitr) };
};
const seedMeta = (c: ReturnType<typeof core>, key: string) => c.storage.db.prepare("INSERT INTO meta (key,value,updated_at) VALUES (?,?,'t')").run(key, "v");
const count = (c: ReturnType<typeof core>) => (c.storage.db.prepare("SELECT COUNT(*) AS n FROM meta").get() as { n: number }).n;

afterEach(() => {
  (globalThis as { __noCheck?: boolean }).__noCheck = false;
  vi.useRealTimers();
});

describe("read-only: the second layer", () => {
  it("rolls a statement back even when the statement check lets it through", async () => {
    const c = core();
    c.core.open();
    seedMeta(c, "keep");
    (globalThis as { __noCheck?: boolean }).__noCheck = true; // the check is blind: only the always-rolled-back transaction is left
    for (const sql of ["DELETE FROM meta", "UPDATE meta SET value='x'", "INSERT INTO meta (key,value,updated_at) VALUES ('new','v','t')", "WITH x AS (SELECT 1) DELETE FROM meta"]) {
      const r = await c.core.query(sql);
      expect(r.ok, sql).toBe(false);
      expect(count(c), sql).toBe(1);
    }
    expect((c.storage.db.prepare("SELECT value FROM meta").get() as { value: string }).value).toBe("v");
  });
  it("and the first layer alone refuses what it should", () => {
    for (const sql of ["delete from meta", "PRAGMA writable_schema=ON", "select 1; select 2", "ATTACH 'x' AS y", "WITH a AS (SELECT 1) UPDATE meta SET value=1"]) expect(checkReadOnlySql(sql).ok, sql).toBe(false);
    for (const sql of ["select 1", "SELECT * FROM meta WHERE value = 'update'", "pragma table_info(meta)", "select 1 -- ; drop table meta"]) expect(checkReadOnlySql(sql).ok, sql).toBe(true);
  });
});

describe("the export's write hold", () => {
  it("makes a write wait until the export ends, so the file is one moment's state", async () => {
    const c = core();
    c.core.open();
    seedMeta(c, "before");
    const begun = unwrap(await c.core.exportBegin());
    let wrote = false;
    const write = c.core.stmtAll({ sql: "INSERT INTO meta (key,value,updated_at) VALUES ('during','v','t')", binds: [] }).then((r) => {
      wrote = true;
      return r;
    });
    const read = await c.core.stmtAll({ sql: "SELECT COUNT(*) AS n FROM meta", binds: [] }); // reads go on
    expect(read.ok).toBe(true);
    await new Promise((r) => setTimeout(r, 30));
    expect(wrote).toBe(false);
    const page = unwrap(await c.core.exportRows(begun.token, null));
    expect(page.text).toContain("'before'");
    expect(page.text).not.toContain("'during'");
    unwrap(await c.core.exportEnd(begun.token));
    expect((await write).ok).toBe(true);
    expect(wrote).toBe(true);
    expect(count(c)).toBe(2);
  });

  it("lapses when the exporter dies, and the late export call then fails instead of returning a mixed file", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const c = core();
    c.core.open();
    const begun = unwrap(await c.core.exportBegin());
    vi.setSystemTime(Date.now() + 61_000);
    const write = await c.core.stmtAll({ sql: "INSERT INTO meta (key,value,updated_at) VALUES ('late','v','t')", binds: [] });
    expect(write.ok).toBe(true); // the hold had run out, the write went through
    const r = await c.core.exportRows(begun.token, null);
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/expired/) });
  });

  it("refuses a second export at once, and exportAbort gives the hold back", async () => {
    const c = core();
    c.core.open();
    const a = unwrap(await c.core.exportBegin());
    expect(await c.core.exportBegin()).toEqual({ ok: false, error: expect.stringMatching(/in progress/) });
    unwrap(await c.core.exportAbort(a.token));
    unwrap(await c.core.exportBegin());
  });

  it("pages by keyset: many small pages give the same lines as one big one, even when rows have gaps in their ids", async () => {
    const c = core();
    c.core.open();
    const ins = c.storage.db.prepare("INSERT INTO usage_events (at,user_id,role,kind,name) VALUES ('t','u','traveler','view',?)");
    for (let i = 0; i < 700; i++) ins.run(`n${i}`);
    c.storage.db.exec("DELETE FROM usage_events WHERE id % 7 = 0");
    const run = async (bytes: number) => {
      const b = unwrap(await c.core.exportBegin());
      let text = "";
      let cursor: { t: number; after: number | null } | null = null;
      let pages = 0;
      do {
        const p: ExportRowsPage = unwrap(await c.core.exportRows(b.token, cursor, bytes));
        text += p.text;
        cursor = p.next;
        pages++;
      } while (cursor);
      unwrap(await c.core.exportEnd(b.token));
      return { text, pages };
    };
    const small = await run(2000);
    const big = await run(8_000_000);
    expect(small.pages).toBeGreaterThan(20);
    expect(big.pages).toBe(1);
    expect(small.text).toBe(big.text);
    expect(small.text.split("\n").filter((l) => l.includes('INTO "usage_events"')).length).toBe(600);
  });
});

describe("point-in-time recovery wiring", () => {
  const fake = () => {
    const calls: string[] = [];
    const pitr: Pitr = {
      getCurrentBookmark: async () => (calls.push("current"), "bm-now"),
      getBookmarkForTime: async (ms) => (calls.push(`time:${ms}`), `bm-${ms}`),
      restore: async (b) => (calls.push(`restore:${b}`), "bm-undo"),
    };
    return { calls, pitr };
  };
  it("returns the current bookmark and the bookmark for a time", async () => {
    const f = fake();
    const c = core("t1", f.pitr);
    expect(unwrap(await c.core.bookmark())).toEqual({ available: true, bookmark: "bm-now" });
    expect(unwrap(await c.core.bookmark(1234))).toEqual({ available: true, bookmark: "bm-1234" });
  });
  it("restores only with the trip's own id as confirmation, and returns the bookmark that undoes it", async () => {
    const f = fake();
    const c = core("t1", f.pitr);
    expect(await c.core.restore("bm-1", "other")).toEqual({ ok: false, error: expect.stringMatching(/confirmation must be this trip's id/) });
    expect(await c.core.restore("bm-1", "")).toMatchObject({ ok: false });
    expect(f.calls).toEqual([]);
    expect(unwrap(await c.core.restore("bm-1", "t1"))).toEqual({ undoBookmark: "bm-undo" });
    expect(f.calls).toEqual(["restore:bm-1"]);
  });
  it("says 'not available' without PITR, and when the platform says it is not supported here; any other failure is an error", async () => {
    const zeros: Pitr = { getCurrentBookmark: async () => "00000000-00000000-00000000-00000000000000000000000000000000", getBookmarkForTime: async () => "x", restore: async () => "x" };
    expect(unwrap(await core("t1", zeros).core.bookmark())).toMatchObject({ available: false }); // miniflare's placeholder is not a bookmark
    expect(unwrap(await core().core.bookmark())).toMatchObject({ available: false });
    const local: Pitr = { getCurrentBookmark: async () => Promise.reject(new Error("getCurrentBookmark() is not implemented in local mode")), getBookmarkForTime: async () => "x", restore: async () => "x" };
    expect(unwrap(await core("t1", local).core.bookmark())).toMatchObject({ available: false });
    const broken: Pitr = { getCurrentBookmark: async () => Promise.reject(new Error("storage exploded")), getBookmarkForTime: async () => "x", restore: async () => "x" };
    expect(await core("t1", broken).core.bookmark()).toEqual({ ok: false, error: "storage exploded" });
  });
});

describe("the import grammar", () => {
  const line = (values: string, cols = '"a","b"') => `INSERT INTO "t" (${cols}) VALUES (${values});`;
  it("reads every storage class, newlines inside text, quotes, empty strings and blobs", () => {
    const r = parseInsert(line("NULL,'it''s'||char(10)||'x'||char(13)||''||char(10)||'', ".replace(/, $/, ""), '"a","b"'));
    expect(r.cells).toEqual([null, "it's\nx\r\n"]);
    const all = parseInsert(line("5,-7,1.5,-0.0,1.0e+20,9.0e+999,'',X'00ff',''||char(10)||'a'", '"a","b","c","d","e","f","g","h","i"'));
    expect(all.cells).toEqual([{ i: "5" }, { i: "-7" }, { r: "1.5" }, { r: "-0.0" }, { r: "1.0e+20" }, { r: "9.0e+999" }, "", { x: "00ff" }, "\na"]);
    expect(parseInsert(line("9223372036854775807,'x'")).cells[0]).toEqual({ i: "9223372036854775807" });
    expect(parseInsert(`INSERT INTO "we""ird" ("a""b") VALUES ('x');`)).toMatchObject({ table: 'we"ird', columns: ['a"b'] });
  });
  it("turns cells into a bound statement: text and blobs bound, integers and reals cast from text so they stay exact", () => {
    const { sql, binds } = insertFor(parseInsert(line("5,'x'")));
    expect(sql).toBe('INSERT INTO "t" ("a","b") VALUES (CAST(? AS INTEGER),?)');
    expect(binds).toEqual(["5", "x"]);
    const blob = insertFor(parseInsert(line("NULL,X'0aff'")));
    expect(blob.sql).toBe('INSERT INTO "t" ("a","b") VALUES (NULL,?)');
    expect(new Uint8Array(blob.binds[0] as ArrayBuffer)).toEqual(new Uint8Array([10, 255]));
  });
  it("refuses anything that is not a literal: expressions, sub-selects, functions, extra tokens, count mismatches, trailing text", () => {
    for (const bad of ["(SELECT 1),2", "abs(1),2", "1+1,2", "'x'||'y',2", "'x'||char(11)||'y',2", "1,2,3", "1", "'x',2) ; DELETE FROM t; --", "X'0',2", "X'zz',2", "0x10,2", "1e,2", "'unterminated,2", "1 ,2", "NULL NULL,2"]) {
      expect(() => parseInsert(line(bad)), bad).toThrow();
    }
    for (const bad of ["INSERT INTO t (a) VALUES (1);", `INSERT INTO "t" ("a") VALUES (1)`, `INSERT INTO "t" ("a") VALUES (1); DELETE FROM x;`, `DELETE FROM "t";`]) expect(() => parseInsert(bad), bad).toThrow();
  });
});

describe("what a trip database holds besides data", () => {
  it("excludes its bookkeeping tables from the data tables, so they are neither counted nor exported twice", async () => {
    const c = core();
    c.core.open();
    unwrap(await c.core.importBegin());
    expect(c.storage.db.prepare("SELECT 1 FROM sqlite_master WHERE name='_trip_import'").get()).toBeTruthy(); // it exists now ...
    expect(dataTables(c.storage.sql).some((t) => t.name.startsWith("_trip_"))).toBe(false); // ... and is not data
    unwrap(await c.core.importAbort());
    expect(c.storage.db.prepare("SELECT 1 FROM sqlite_master WHERE name='_trip_import'").get()).toBeUndefined();
    expect(Object.keys(unwrap(await c.core.stats()).tables).some((t) => t.startsWith("_trip_"))).toBe(false);
  });
});

describe("the backups prefix of the bucket", () => {
  const env = (store: Map<string, string>) =>
    ({
      FILES: {
        get: async (k: string) => (store.has(k) ? { key: k } : null),
        put: async (k: string, v: string) => void store.set(k, v),
        head: async (k: string) => (store.has(k) ? { key: k } : null),
        delete: async (k: string) => void store.delete(k),
        list: async ({ prefix }: { prefix: string }) => ({ objects: [...store.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })), truncated: false }),
      },
    }) as never;
  it("is not reachable through a trip's file store or the shared one, whatever key is asked for", async () => {
    const store = new Map([["backups/t1/2026-01-01.sql.gz", "secret"], ["trips/t1/x", "mine"], ["shared/x", "shared"]]);
    const e = env(store);
    const trip = { id: "t1", hostname: "t1.test", origin: "https://t1.test", settings: fixtureSettings(), theme: {} as never };
    await runWithTrip({ TRIP_DB: { idFromName: () => ({}), get: () => ({}) } } as never, trip, async () => {
      const mine = tripFiles(e);
      for (const key of ["../../backups/t1/2026-01-01.sql.gz", "backups/t1/2026-01-01.sql.gz", "/backups/t1/2026-01-01.sql.gz", "..%2Fbackups%2Ft1%2F2026-01-01.sql.gz"]) expect(await mine.get(key), key).toBeNull();
      expect((await mine.list({ prefix: "" })).objects.map((o) => o.key)).toEqual(["x"]);
      expect((await mine.list({ prefix: "../backups/" })).objects).toEqual([]);
    });
    const shared = sharedFiles(e);
    for (const key of ["../backups/t1/2026-01-01.sql.gz", "backups/t1/2026-01-01.sql.gz"]) expect(await shared.get(key), key).toBeNull();
    expect((await shared.list({ prefix: "../" })).objects).toEqual([]);
  });

  it("is touched by no module but worker/files.ts (its own prefixes), worker/file-copies.ts (reads every file to copy it), worker/backup.ts, worker/admin-trip-db.ts, worker/trip-life.ts and worker/usage.ts", () => {
    const dir = import.meta.dirname;
    const owners = new Set(["files.ts", "file-copies.ts", "backup.ts", "admin-trip-db.ts", "trip-life.ts", "usage.ts"]); // usage.ts: the daily count of a trip's bytes under trips/<id>/ (roadmap U.5d) // trip-life.ts: a deleted trip's export under archive/<id>/ (roadmap U.5c)
    const offenders: string[] = [];
    const walk = (d: string) => {
      for (const n of readdirSync(d)) {
        const p = join(d, n);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.ts$/.test(n) && !/\.d\.ts$/.test(n) && !/\.test\.ts$/.test(n) && n !== "test-harness.ts" && !owners.has(n)) {
          const text = readFileSync(p, "utf8");
          if (/\bFILES\b/.test(text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\/\/ .*$/gm, ""))) offenders.push(p.slice(dir.length + 1));
        }
      }
    };
    walk(dir);
    // The modules that hold `env.FILES` for the app's own files go through tripFiles()/sharedFiles(); anything else needs a reason here.
    expect(offenders.filter((o) => o !== "env.ts"), "a module reaches the bucket directly: use tripFiles()/sharedFiles() (worker/files.ts), which confine it to trips/<id>/ and shared/").toEqual([]); // env.ts only declares the binding
  });
});
