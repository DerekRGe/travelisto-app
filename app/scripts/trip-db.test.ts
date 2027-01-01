/** The operator command line (scripts/trip-db.ts): its arguments, and the rule that an export is never written inside a repository. */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_URL, insideGitRepo, parseArgs, stamp } from "./trip-db";

describe("arguments", () => {
  it("reads each command with its trip id and options", () => {
    expect(parseArgs(["stats", "alpha"])).toMatchObject({ command: "stats", tripId: "alpha", url: DEFAULT_URL, force: false });
    expect(parseArgs(["export", "alpha", "--out", "/somewhere", "--url", "https://trip.example.test/"])).toMatchObject({ command: "export", out: "/somewhere", url: "https://trip.example.test" });
    expect(parseArgs(["import", "alpha", "--file", "dump.sql"]).file).toBe("dump.sql");
    expect(parseArgs(["query", "alpha", "--sql", "SELECT 1"]).sql).toBe("SELECT 1");
    expect(parseArgs(["query", "alpha", "--sql", "--not-a-flag"]).sql).toBe("--not-a-flag"); // a statement may start with dashes (a comment)
    expect(parseArgs(["restore", "alpha", "--time", "2027-02-01T00:00:00Z", "--confirm", "alpha"])).toMatchObject({ time: "2027-02-01T00:00:00Z", confirm: "alpha" });
    expect(parseArgs(["backup-all", "--out", "/x", "--force"]).force).toBe(true);
    expect(parseArgs(["trips"]).tripId).toBeUndefined();
  });
  it("refuses what is missing or unknown, with a message that says what to do", () => {
    expect(() => parseArgs([])).toThrow(/usage/);
    expect(() => parseArgs(["nonsense"])).toThrow(/usage/);
    expect(() => parseArgs(["stats"])).toThrow(/needs a trip id/);
    expect(() => parseArgs(["trips", "alpha"])).toThrow(/takes no trip id/);
    expect(() => parseArgs(["export", "alpha"])).toThrow(/--out/);
    expect(() => parseArgs(["import", "alpha"])).toThrow(/--file/);
    expect(() => parseArgs(["query", "alpha"])).toThrow(/--sql/);
    expect(() => parseArgs(["restore", "alpha"])).toThrow(/--bookmark/);
    expect(() => parseArgs(["backup-get", "alpha", "--out", "/x"])).toThrow(/--date/);
    expect(() => parseArgs(["files-restore", "alpha"])).toThrow(/--since/);
    expect(() => parseArgs(["files-release", "alpha", "--confirm", "beta"])).toThrow(/Repeat the id/);
    expect(() => parseArgs(["stats", "alpha", "--bogus"])).toThrow(/Unknown option/);
    expect(() => parseArgs(["stats", "alpha", "extra"])).toThrow(/Unexpected argument/);
    expect(() => parseArgs(["stats", "alpha", "--url"])).toThrow(/needs a value/);
  });
  it("never takes the token as an argument", () => {
    expect(() => parseArgs(["stats", "alpha", "--token", "abc"])).toThrow(/TRIP_ADMIN_TOKEN environment variable/);
  });
  it("allows --as only against a local address", () => {
    expect(parseArgs(["stats", "alpha", "--as", "me@example.test", "--url", "http://localhost:8787"]).as).toBe("me@example.test");
    expect(() => parseArgs(["stats", "alpha", "--as", "me@example.test", "--url", "https://trip.example.test"])).toThrow(/local development only/);
    expect(() => parseArgs(["stats", "alpha", "--as", "me@example.test"])).not.toThrow(); // the default address is local
  });
  it("names an export <id>-<yyyymmddThhmmss>.sql", () => {
    expect(stamp(new Date("2027-02-03T04:05:06.789Z"))).toBe("20270203T040506");
  });
});

describe("the refuse-inside-a-repository rule", () => {
  const made: string[] = [];
  const tmp = () => {
    const d = mkdtempSync(join(tmpdir(), "trip-db-test-"));
    made.push(d);
    return d;
  };
  afterEach(() => {
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("is true for a folder with a .git above it (and for one that does not exist yet), false outside any", () => {
    const outside = tmp();
    expect(insideGitRepo(outside)).toBe(false);
    expect(insideGitRepo(join(outside, "not", "yet"))).toBe(false);
    const repo = tmp();
    mkdirSync(join(repo, ".git"));
    mkdirSync(join(repo, "sub", "deeper"), { recursive: true });
    expect(insideGitRepo(repo)).toBe(true);
    expect(insideGitRepo(join(repo, "sub", "deeper"))).toBe(true);
    expect(insideGitRepo(join(repo, "exports", "new"))).toBe(true);
  });
  it("is true for this very repository, so the default of an export beside the code is refused", () => {
    expect(insideGitRepo(import.meta.dirname)).toBe(true);
  });
});
