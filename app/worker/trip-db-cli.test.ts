/**
 * The operator command line end to end against the real Worker (Node harness: its own routes, middleware and gate, over the
 * stand-in trip databases), with the HTTP hop replaced by a direct call of `worker.fetch`: export to a file, import into
 * another trip, query, backups, and the rules about the token and where an export may be written.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { run } from "../scripts/trip-db";
import { fixtureSettings } from "../src/test/trip-settings";
import worker from "./index";
import { ADMIN_EMAIL, ADMIN_TOKEN, createHarness, type Harness } from "./test-harness";

let h: Harness;
const TOKEN = ADMIN_TOKEN;
beforeAll(async () => {
  h = await createHarness();
  await h.addTrip("other", "other.test", fixtureSettings());
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
});

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const outside = () => {
  const d = mkdtempSync(join(tmpdir(), "trip-db-cli-"));
  dirs.push(d);
  return d;
};

const cli = async (argv: string[], env: Record<string, string | undefined> = { TRIP_ADMIN_TOKEN: TOKEN }) => {
  const lines: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    // Every request reaches the Worker on one trip's hostname, whichever trip it is about.
    return worker.fetch(new Request(`http://trip.test${url.pathname}${url.search}`, init as RequestInit), h.env, { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext);
  }) as typeof fetch;
  try {
    const code = await run(["--url", "http://localhost", ...argv], { env, fetch: fetchImpl, out: (l) => lines.push(l), now: () => new Date("2027-02-03T04:05:06Z") });
    return { code, lines, error: undefined as string | undefined };
  } catch (e) {
    return { code: 2, lines, error: e instanceof Error ? e.message : String(e) };
  }
};

describe("trip-db against the Worker", () => {
  it("lists trips, shows versions and stats", async () => {
    await h.tripDb.prepare("INSERT INTO meta (key,value,updated_at) VALUES ('k','v','t')").run();
    expect((await cli(["trips"])).lines.join("\n")).toMatch(/fixture\s+trip\.test/);
    expect(JSON.parse((await cli(["version", "fixture"])).lines.join("\n")).pending).toEqual([]);
    expect((await cli(["stats", "fixture"])).lines.join("\n")).toMatch(/\d+\s+meta[\s\S]*rows in total/);
  });

  it("exports to <id>-<timestamp>.sql, imports it into another trip, and the two match", async () => {
    await h.tripDb.prepare("INSERT INTO meta (key,value,updated_at) VALUES ('k','it''s v','t')").run();
    await h.tripDb.prepare("INSERT INTO journal_posts (id,author,author_id,trip_date,body,created_at) VALUES ('p1','Alex','alex@example.test','2026-12-26','line one'||char(10)||'line two','t')").run();
    const dir = outside();
    const ex = await cli(["export", "fixture", "--out", dir]);
    expect(ex.error).toBeUndefined();
    expect(readdirSync(dir)).toEqual(["fixture-20270203T040506.sql"]); // complete file only: no .partial left behind
    const text = readFileSync(join(dir, "fixture-20270203T040506.sql"), "utf8");
    expect(text).toMatch(/^-- format: trip-db-sql\/1$/m);
    expect(text).toMatch(/-- end: rows=\d+\n$/);

    const imp = await cli(["import", "other", "--file", join(dir, "fixture-20270203T040506.sql")]);
    expect(imp.error).toBeUndefined();
    expect(imp.lines.join("\n")).toMatch(/Imported \d+ rows in \d+ tables into other/);
    const q = await cli(["query", "other", "--sql", "SELECT id, body FROM journal_posts"]);
    expect(q.lines.join("\n")).toContain("p1\tline one\nline two");
    expect((await cli(["import", "other", "--file", join(dir, "fixture-20270203T040506.sql")])).error).toMatch(/409.*not empty/);
  });

  it("backup-all exports every trip in the index", async () => {
    const dir = outside();
    const r = await cli(["backup-all", "--out", dir]);
    expect(r.code).toBe(0);
    expect(readdirSync(dir).sort()).toEqual(["fixture-20270203T040506.sql", "other-20270203T040506.sql"]);
    expect(r.lines.at(-1)).toBe("2 of 2 trips exported.");
  });

  it("writes, lists and downloads the daily backup", async () => {
    h.env.BACKUPS = undefined;
    try {
      expect((await cli(["backups", "fixture"])).lines).toEqual(["No backups yet."]);
      expect((await cli(["backup-now", "fixture"])).lines.join("\n")).toMatch(/^Backed up \d+ rows/);
      const today = new Date().toISOString().slice(0, 10);
      expect((await cli(["backups", "fixture"])).lines.join("\n")).toContain(today);
      const dir = outside();
      const got = await cli(["backup-get", "fixture", "--date", today, "--out", dir]);
      expect(got.error).toBeUndefined();
      expect(gunzipSync(readFileSync(join(dir, `fixture-${today}.sql.gz`))).toString()).toMatch(/^-- trip-engine database export/);
      expect((await cli(["backup-get", "fixture", "--date", "1999-01-01", "--out", dir])).error).toMatch(/404/);
    } finally {
      h.env.BACKUPS = "off";
    }
  });

  it("says what is held of a trip's files, and puts back what went missing once the id is repeated", async () => {
    const key = "trips/fixture/uploads/cli-test";
    expect((await cli(["files-copies", "fixture"])).error).toMatch(/503.*second copy/);
    h.env.FILES_COPY = h.copies;
    try {
      await h.copies.put(`${key}@${"0".repeat(32)}`, "hello");
      expect((await cli(["files-copies", "fixture"])).lines.join("\n")).toMatch(/This trip: not checked in full yet/);
      const count = await cli(["files-restore", "fixture", "--since", "2027-01-01"]);
      expect(count.lines.join("\n")).toMatch(/1 files \(5 bytes\) went missing since 2027-01-01\. .*--confirm fixture/);
      expect(await h.files.head(key)).toBeNull();
      expect((await cli(["files-restore", "fixture", "--since", "2027-01-01", "--confirm", "fixture"])).lines.join("\n")).toMatch(/1 files put back/);
      expect(await (await h.files.get(key))?.text()).toBe("hello");
      expect((await cli(["files-release", "fixture", "--confirm", "fixture"])).lines.join("\n")).toMatch(/0 old copies removed/);
    } finally {
      h.env.FILES_COPY = undefined;
      await h.files.delete(key);
      await h.copies.delete(`${key}@${"0".repeat(32)}`);
    }
  });

  it("says plainly that point-in-time recovery is not available here (exit code 3), and refuses restore without the confirmation", async () => {
    const b = await cli(["bookmark", "fixture"]);
    expect(b.code).toBe(3);
    expect(b.lines.join("\n")).toMatch(/not available here/);
    expect((await cli(["restore", "fixture", "--bookmark", "x", "--confirm", "other"])).error).toMatch(/Repeat the id to confirm/);
    const r = await cli(["restore", "fixture", "--bookmark", "x", "--confirm", "fixture"]);
    expect(r.code).toBe(3);
  });

  it("refuses to write an export inside a git repository, unless --force", async () => {
    const inRepo = join(import.meta.dirname, "..", ".cli-test-out");
    try {
      const refused = await cli(["export", "fixture", "--out", inRepo]);
      expect(refused.error).toMatch(/inside a git repository/);
      expect(existsSync(inRepo)).toBe(false);
      const forced = await cli(["export", "fixture", "--out", inRepo, "--force"]);
      expect(forced.error).toBeUndefined();
      expect(readdirSync(inRepo)).toHaveLength(1);
    } finally {
      rmSync(inRepo, { recursive: true, force: true });
    }
  });

  it("needs the token from the environment, and never prints it", async () => {
    const none = await cli(["stats", "fixture"], {});
    expect(none.error).toMatch(/Set TRIP_ADMIN_TOKEN/);
    const wrong = await cli(["stats", "fixture"], { TRIP_ADMIN_TOKEN: "SECRET-WRONG-TOKEN" });
    expect(wrong.error).toMatch(/401/);
    const everything = [none, wrong, await cli(["stats", "fixture"]), await cli(["trips"])].flatMap((r) => [...r.lines, r.error ?? ""]).join("\n");
    expect(everything).not.toContain("SECRET-WRONG-TOKEN");
    expect(everything).not.toContain(TOKEN);
  });

  it("signs in as a local address with --as when the Worker is local", async () => {
    const r = await cli(["version", "fixture", "--as", ADMIN_EMAIL], {});
    expect(r.error).toBeUndefined();
  });
});
