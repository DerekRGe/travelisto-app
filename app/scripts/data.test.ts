/**
 * data.ts against a temporary copy of the plan: edits land with minimal diffs, bad values and
 * cross-file breakage are refused, and a refused change leaves the file byte-for-byte unchanged.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contentRoot } from "./content-root";
import { runData, validationOptions } from "./data";

const APP = path.resolve(import.meta.dirname, "..");
const REPO = contentRoot();
const PLAN_DIRS = ["data", "trip", "itinerary", "research", "logistics", "packing", "budget", "bookings"];
let tmp: string;

/** The command in this test process (no process start): the same code the script runs, on the temporary plan. */
const run = (...args: string[]) => {
  const r = runData(args, tmp);
  return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` };
};
/** The script started for real, as `npx tsx scripts/data.ts`: its arguments, its exit code and what it prints. */
const start = (...args: string[]) => {
  const r = spawnSync(process.execPath, [path.join(APP, "node_modules/tsx/dist/cli.mjs"), path.join(APP, "scripts/data.ts"), ...args], { env: { ...process.env, TRIP_REPO: tmp }, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
};
const read = (f: string) => fs.readFileSync(path.join(tmp, f), "utf8");

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "trip-data-"));
  for (const d of PLAN_DIRS) if (fs.existsSync(path.join(REPO, d))) fs.cpSync(path.join(REPO, d), path.join(tmp, d), { recursive: true });
  fs.copyFileSync(path.join(REPO, "trip.json"), path.join(tmp, "trip.json")); // the plan folder's settings travel with it
  // Fixture rows, added through the CLI so they're valid whatever the plan holds today.
  for (const [id, name] of [["ak-test-cafe", "Test Cafe"], ["ak-test-bistro", "Test Bistro"]]) {
    const r = run("add", "restaurants", `id=${id}`, "status=suggested", "city=faraway", `name_en=${name}`, "tier=local");
    if (!r.ok) throw new Error(r.out);
  }
  for (let i = 1; i <= 5; i++) {
    const r = run("add", "budget", "category=food", `item=Test line ${i}`, "est_local=100", "status=idea");
    if (!r.ok) throw new Error(r.out);
  }
}, 120_000); // each add re-validates the whole plan: slow on CI once the plan has real rows
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("data.ts started as a command", () => {
  it("prints what it changed and exits 0, and exits 1 with the reason when it refuses", () => {
    const set = start("set", "ak-test-cafe", "notes=Started for real");
    expect(set.status, set.stderr).toBe(0);
    expect(set.stdout).toContain("updated ak-test-cafe");
    expect(set.stdout).toContain("plan validates");
    expect(start("get", "ak-test-cafe").stdout).toContain("notes: Started for real");
    const refused = start("reject", "ak-test-cafe");
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("usage: data.ts reject");
    // A change that would break another file: the command says so, exits 1 and puts the file back as it was.
    const before = read("budget/budget.csv");
    const broken = start("set", "budget:5", "item_id=no-such-item");
    expect(broken.status).toBe(1);
    expect(broken.stderr).toMatch(/not saved[\s\S]*is not an id/);
    expect(read("budget/budget.csv")).toBe(before);
  }, 60_000);

  it("checks a write against the built files under app/, wherever it was started from", () => {
    // The check reads <CONTENT_OUT>/es-MX/family.json for a leak; started from the repository root with a relative
    // CONTENT_OUT, it must still look under app/ (the check used to be a command started there).
    expect(validationOptions(tmp, { CONTENT_OUT: "public/content" })).toMatchObject({ repo: tmp, out: path.join(APP, "public", "content"), checkOnly: true });
    expect(validationOptions(tmp, {}).out).toBe(path.join(APP, "public", "content"));
  });
});

describe("data.ts", () => {
  it("changes only the fields asked for, on one line", () => {
    const before = read("data/restaurants.csv");
    const r = run("set", "ak-test-cafe", "notes=Book 30 days ahead, by phone");
    expect(r.ok, r.out).toBe(true);
    const after = read("data/restaurants.csv");
    const changed = after.split("\n").filter((l, i) => l !== before.split("\n")[i]);
    expect(changed).toHaveLength(1);
    expect(changed[0]).toContain('"Book 30 days ahead, by phone"');
    expect(run("get", "ak-test-cafe").out).toContain("notes: Book 30 days ahead, by phone");
  });

  it("refuses bad values, unknown fields and booked statuses without touching the file", () => {
    const before = read("data/restaurants.csv");
    expect(run("set", "ak-test-cafe", "decided_on=2026-02-31").out).toMatch(/real calendar date/);
    expect(run("set", "ak-test-cafe", "colour=red").out).toMatch(/unknown field "colour"/);
    expect(run("set", "ak-test-cafe", "status=booked").out).toMatch(/bookings live in the app/);
    expect(run("reject", "ak-test-cafe").ok).toBe(false); // no reason
    expect(read("data/restaurants.csv")).toBe(before);
  });

  it("puts the file back when the change would break another file", () => {
    const before = read("budget/budget.csv");
    const r = run("set", "budget:5", "item_id=no-such-item");
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/is not an id/);
    expect(read("budget/budget.csv")).toBe(before);
  });

  it("rejects with a reason and today's date, and refuses a duplicate id", () => {
    expect(run("reject", "ak-test-bistro", "--reason", "Testing").ok).toBe(true);
    expect(run("get", "ak-test-bistro").out).toMatch(/status: rejected[\s\S]*decided_on: \d{4}-\d{2}-\d{2}[\s\S]*reason: Testing/);
    expect(run("add", "shopping", "id=ak-test-cafe", "status=suggested").out).toMatch(/already used/);
  });
}, 120_000);
