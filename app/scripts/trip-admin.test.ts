/** scripts/trip-admin.ts: the SQL it writes, its argument rules, and the local path end to end (a throwaway local database). */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { APP_DIR, FIXTURE_ROOT } from "./content-root";
import { migratedDatabase, runAdmin } from "./test-sql-stand-in";
import { defaultId, LIST_SQL, main, parseArgs, quote, upsertSql, wranglerArgs } from "./trip-admin";

const settingsJson = readFileSync(join(FIXTURE_ROOT, "trip.json"), "utf8");

describe("the SQL", () => {
  it("quotes every value, so a quote in a name cannot end the string", () => {
    expect(quote("O'Brien's")).toBe("'O''Brien''s'");
    const settings = { ...JSON.parse(settingsJson), name: "Dee's '); DROP TABLE trips; -- trip" };
    const sql = upsertSql("Beta.Example.org", JSON.stringify(settings), "beta", "2026-11-27T00:00:00.000Z");
    expect(sql).toContain("VALUES ('beta','beta.example.org','");
    expect(sql).toContain("Dee''s ''); DROP TABLE trips; -- trip");
    expect(sql).toContain("'2026-11-27T00:00:00.000Z','2026-11-27T00:00:00.000Z')");
    expect(sql).toMatch(/ON CONFLICT\(id\) DO UPDATE SET hostname=excluded\.hostname, settings=excluded\.settings, updated_at=excluded\.updated_at;\n$/);
    // Exactly one statement: the only semicolons are the injected text inside its quotes and the final one.
    const outsideQuotes = sql.replace(/'(?:[^']|'')*'/g, "''");
    expect(outsideQuotes.match(/;/g)).toHaveLength(1);
  });

  it("refuses an invalid record before anything is written: settings, hostname, id", () => {
    expect(() => upsertSql("a.example.org", JSON.stringify({ name: "half" }))).toThrow();
    expect(() => upsertSql("not a host", settingsJson, "x")).toThrow(/hostname/);
    expect(() => upsertSql("a.example.org", settingsJson, "Bad Id")).toThrow(/id/);
    expect(() => upsertSql("a.example.org", "{not json")).toThrow();
  });

  it("takes the first label of the hostname as the id unless one is given", () => {
    expect(defaultId("FX.trips.example.org")).toBe("fx");
    expect(upsertSql("fx.trips.example.org", settingsJson, undefined, "t")).toContain("VALUES ('fx','fx.trips.example.org'");
  });

  it("lists id, hostname and name in the order the trips were created", () => {
    expect(LIST_SQL).toMatch(/^SELECT id, hostname, json_extract\(settings,'\$\.name'\) AS name, created_at, updated_at FROM trips ORDER BY created_at, id;\n$/);
  });
});

describe("the command line", () => {
  it("parses upsert and list, with the id and the remote flag in any place", () => {
    expect(parseArgs(["upsert", "a.example.org", "trip.json"])).toEqual({ command: "upsert", hostname: "a.example.org", file: "trip.json", id: undefined, remote: false, persistTo: undefined });
    expect(parseArgs(["--remote", "upsert", "a.example.org", "trip.json", "--id", "alpha"])).toMatchObject({ remote: true, id: "alpha" });
    expect(parseArgs(["list"])).toEqual({ command: "list", remote: false, persistTo: undefined });
    expect(parseArgs(["list", "--remote"]).remote).toBe(true);
  });

  it("rejects what it cannot understand, and never goes remote by default", () => {
    expect(() => parseArgs([])).toThrow(/usage/);
    expect(() => parseArgs(["upsert", "only-host"])).toThrow(/usage/);
    expect(() => parseArgs(["upsert", "h", "f", "extra"])).toThrow(/Unexpected/);
    expect(() => parseArgs(["list", "h"])).toThrow(/no arguments/);
    expect(() => parseArgs(["list", "--wat"])).toThrow(/Unknown option/);
    expect(() => parseArgs(["upsert", "h", "f", "--id"])).toThrow(/needs a value/);
    expect(() => parseArgs(["list", "--remote", "--persist-to", "x"])).toThrow(/local database only/);
    expect(wranglerArgs("f.sql", { remote: false })).toEqual(["d1", "execute", "DB", "--local", "--file", "f.sql", "--yes"]);
    expect(wranglerArgs("f.sql", { remote: true })).toContain("--remote");
    expect(wranglerArgs("f.sql", { remote: true })).not.toContain("--local");
  });
});

describe("the local path, end to end", () => {
  const state = mkdtempSync(join(tmpdir(), "trip-admin-test-"));
  afterAll(() => rmSync(state, { recursive: true, force: true }));
  const wrangler = join(APP_DIR, "node_modules", ".bin", "wrangler");
  const env = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" };
  const tsx = (...args: string[]) => spawnSync(join(APP_DIR, "node_modules", ".bin", "tsx"), [join(APP_DIR, "scripts", "trip-admin.ts"), ...args, "--persist-to", state], { cwd: APP_DIR, env, encoding: "utf8" });

  // The one case that starts the command and wrangler for real: arguments, exit code, printed output, and the real local D1.
  it("started as a command: creates a trip in the local D1 and lists it", () => {
    const schema = join(state, "schema.sql");
    writeFileSync(schema, readdirSync(join(APP_DIR, "migrations")).filter((n) => n.endsWith(".sql")).sort().map((n) => readFileSync(join(APP_DIR, "migrations", n), "utf8")).join("\n"));
    const made = spawnSync(wrangler, ["d1", "execute", "DB", "--local", "--persist-to", state, "--file", schema, "--yes"], { cwd: APP_DIR, env, encoding: "utf8" });
    expect(made.status, made.stderr).toBe(0);

    const file = join(state, "trip.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(settingsJson), name: "First Name" }));
    const first = tsx("upsert", "Admin.Test.example.org", file, "--id", "admin-test");
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toContain("Trip admin-test answers at admin.test.example.org in the local database.");

    const listed = tsx("list");
    expect(listed.status, listed.stderr).toBe(0);
    expect(listed.stdout).toMatch(/admin-test\s+admin\.test\.example\.org\s+First Name/);

    const bad = tsx("upsert", "bad host", file);
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toMatch(/Invalid trip hostname/);
  }, 120_000);
});

describe("the same commands over a stand-in database (no wrangler start)", () => {
  it("creates a trip, replaces it under the same id, and lists it", () => {
    const db = migratedDatabase();
    const file = join(mkdtempSync(join(tmpdir(), "trip-admin-file-")), "trip.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(settingsJson), name: "First Name" }));
    const first = runAdmin(main, ["upsert", "Admin.Test.example.org", file, "--id", "admin-test"], db);
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toContain("Trip admin-test answers at admin.test.example.org in the local database.");

    writeFileSync(file, JSON.stringify({ ...JSON.parse(settingsJson), name: "Renamed" }));
    expect(runAdmin(main, ["upsert", "admin.test.example.org", file, "--id", "admin-test"], db).status).toBe(0);

    const listed = runAdmin(main, ["list"], db);
    expect(listed.status, listed.stderr).toBe(0);
    expect(listed.stdout).toMatch(/admin-test\s+admin\.test\.example\.org\s+Renamed/);
    expect(listed.stdout).not.toContain("First Name");
    expect(listed.stdout.match(/admin-test/g)).toHaveLength(1);

    const bad = runAdmin(main, ["upsert", "bad host", file], db);
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toMatch(/Invalid trip hostname/);
  });
});
