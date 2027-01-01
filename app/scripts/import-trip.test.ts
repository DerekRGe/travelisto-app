import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { FIXTURE_ROOT } from "./content-root";
import { readPlanFolder } from "./plan-folder";
import { checkFiles, imageObjects, localFile, refusedByEngine } from "./import/files";
import { oldDump } from "./import/test-dump";
import { parseArgs, run } from "./import-trip";

const SETTINGS = path.join(FIXTURE_ROOT, "trip.json");
const tmp: string[] = [];
const scratch = () => {
  const d = mkdtempSync(path.join(tmpdir(), "import-trip-test-"));
  tmp.push(d);
  return d;
};
afterAll(() => {
  for (const d of tmp) rmSync(d, { recursive: true, force: true });
});

async function cli(argv: string[]) {
  const lines: string[] = [];
  const code = await run(argv, { env: {}, fetch: (() => Promise.reject(new Error("a dry run must not call the network"))) as typeof fetch, out: (l) => lines.push(l), now: () => new Date("2026-12-25T00:00:00Z") });
  return { code, text: lines.join("\n") };
}

describe("import-trip --dry-run", () => {
  it("passes the fixture plan: exit 0, the column set and the counts printed, nothing written", async () => {
    const { code, text } = await cli([FIXTURE_ROOT, "--dry-run", "--settings", SETTINGS]);
    expect(code).toBe(0);
    expect(text).toMatch(/column set: neutral/);
    expect(text).toMatch(/\d+ pages, \d+ days, \d+ hotels, \d+ restaurants/);
    expect(text).toMatch(/Dry run: everything checks out/);
  });

  it("fails a broken plan: exit 1 and the error is listed", async () => {
    const dir = scratch();
    cpSync(FIXTURE_ROOT, dir, { recursive: true });
    const hotels = path.join(dir, "research/hotels/options.csv");
    writeFileSync(hotels, readFileSync(hotels, "utf8").replace(/,chosen,/, ",nonsense,"));
    const { code, text } = await cli([dir, "--dry-run", "--settings", SETTINGS]);
    expect(code).toBe(1);
    expect(text).toMatch(/Errors \(\d+\)/);
    expect(text).toMatch(/research\/hotels\/options\.csv:\d+/);
    expect(text).toMatch(/Dry run: not ready/);
  });

  it("needs the settings (a plan folder has none) and a folder that exists", async () => {
    expect(() => parseArgs([FIXTURE_ROOT, "--dry-run"])).toThrow(/--settings/);
    await expect(cli(["/no/such/folder", "--dry-run", "--settings", SETTINGS])).rejects.toThrow(/not a folder/);
  });

  it("refuses options that cannot go together or that look like secrets", () => {
    expect(() => parseArgs([FIXTURE_ROOT, "--dry-run", "--settings", SETTINGS, "--publish"])).toThrow(/--publish cannot go with --dry-run/);
    expect(() => parseArgs([FIXTURE_ROOT, "--trip", "t", "--token", "x"])).toThrow(/environment/);
    expect(() => parseArgs([FIXTURE_ROOT, "--trip", "t", "--only", "sideways"])).toThrow(/--only takes/);
  });
});

describe("import-trip --dry-run with a database and files", () => {
  const dumpFile = () => {
    const f = path.join(scratch(), "old.sql");
    writeFileSync(f, oldDump());
    return f;
  };
  const filesDir = (keys: string[]) => {
    const d = scratch();
    for (const k of keys) {
      mkdirSync(path.dirname(path.join(d, k)), { recursive: true });
      writeFileSync(path.join(d, k), "x");
    }
    return d;
  };

  it("converts the dump on this machine and prints the row-count table", async () => {
    const { code, text } = await cli([FIXTURE_ROOT, "--dry-run", "--settings", SETTINGS, "--database", dumpFile(), "--out", scratch()]);
    expect(code).toBe(0);
    expect(text).toMatch(/Database: dump at 0048_booking_due_on\.sql/);
    expect(text).toMatch(/votes\s+3\s+3/);
    expect(text).toMatch(/link_previews\s+1\s+-\s+lives in the shared database/);
    expect(text).toMatch(/people: 3 placeholder\(s\) in the converted data/); // Alex, Blair and Dana: no roster was given
  });

  it("fails when the database has a difference nothing explains", async () => {
    const f = path.join(scratch(), "strange.sql");
    writeFileSync(f, oldDump({ strangeTable: true }));
    const { code, text } = await cli([FIXTURE_ROOT, "--dry-run", "--settings", SETTINGS, "--database", f, "--out", scratch()]);
    expect(code).toBe(1);
    expect(text).toMatch(/Database problems/);
    expect(text).toMatch(/legacy_notes/);
  });

  it("lists the files the rows name that the folder lacks, and passes when they are all there", async () => {
    const db = dumpFile();
    const photos = imageObjects(readPlanFolder(FIXTURE_ROOT));
    expect(photos).not.toHaveLength(0);
    const missing = await cli([FIXTURE_ROOT, "--dry-run", "--settings", SETTINGS, "--database", db, "--out", scratch(), "--files", filesDir(["uploads/item-1/at-1-ticket.pdf"])]);
    expect(missing.code).toBe(1);
    expect(missing.text).toMatch(/tickets: 1 of 1 present/);
    expect(missing.text).toMatch(/journal photos: 0 of 1 present/);
    expect(missing.text).toContain(`plan photos: 0 of ${photos.length} present`);
    expect(missing.text).toMatch(/journal photos: journal\/j-1\/ph-1/);
    const all = await cli([FIXTURE_ROOT, "--dry-run", "--settings", SETTINGS, "--database", db, "--out", scratch(), "--files", filesDir(["uploads/item-1/at-1-ticket.pdf", "journal/j-1/ph-1", ...photos])]);
    expect(all.code).toBe(0);
  });

  it("will not write the converted database inside a git repository", async () => {
    await expect(cli([FIXTURE_ROOT, "--dry-run", "--settings", SETTINGS, "--database", dumpFile(), "--out", path.join(FIXTURE_ROOT, "..")])).rejects.toThrow(/inside a git repository/);
  });
});

describe("files", () => {
  it("a key that reaches outside the folder is never read", () => {
    const d = scratch();
    expect(localFile(d, "../../etc/passwd")).toBeNull();
    expect(localFile(d, "img/a.webp")).toBe(path.join(d, "img/a.webp"));
    expect(checkFiles(d, { x: ["../escape"] }).missing).toEqual(["x: ../escape"]);
  });

  it("names the keys and types the engine's file route would refuse, from the same rules, before anything is sent", () => {
    expect(refusedByEngine([{ key: "uploads/item-1/t.pdf", contentType: "application/pdf" }, { key: "journal/p/ph-1", contentType: "image/webp" }])).toEqual([]);
    const refused = refusedByEngine([
      { key: "plan/v1/plan.json", contentType: "application/json" },
      { key: "backups/t/2026-01-01.sql.gz", contentType: "application/gzip" },
      { key: "journal/p/../q", contentType: "image/webp" },
      { key: "uploads/item-1/t.pdf", contentType: "text/html" },
    ]);
    expect(refused).toHaveLength(4);
  });
});
