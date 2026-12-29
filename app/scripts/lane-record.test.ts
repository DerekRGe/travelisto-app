/**
 * The lane's record and `npm run lane` (roadmap R.6): each take leaves one line (when, command, worktree, waited, held), the
 * file is kept to RECORD_LIMIT lines, and the report names the holder, the waiter and the last runs. Real node processes in a
 * temporary folder (HEAVY_LANE_DIR), never the real lane.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendRecord, describeCommand, RECORD_LIMIT, readRecords, recordPath, type RunRecord, waitingPath } from "./heavy-lane";
import { laneReport } from "./lane";

const APP = path.resolve(import.meta.dirname, "..");
const CHILD = path.join(import.meta.dirname, "test-heavy-lane-child.ts");
const LANE_CLI = path.join(import.meta.dirname, "lane.ts");
const TSX_LOADER = pathToFileURL(path.join(APP, "node_modules/tsx/dist/loader.mjs")).href;

let dir: string;
let kids: ChildProcess[] = [];
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "lane-record-test-"));
  kids = [];
});
afterEach(() => {
  for (const k of kids) k.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
});

function env(): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env, TMPDIR: dir, HEAVY_LANE_DIR: path.join(dir, "lane"), HEAVY_LANE_POLL_MS: "100" };
  for (const k of ["CI", "HEAVY_LANE", "E2E_QUEUE", "HEAVY_LANE_HELD", "HEAVY_LANE_LIGHT_HELD", "HEAVY_LANE_LIGHT"]) delete e[k];
  return e;
}
function child(args: string[]) {
  const p = spawn(process.execPath, ["--import", TSX_LOADER, CHILD, ...args], { env: env(), cwd: APP, stdio: "ignore" });
  kids.push(p);
  return { p, done: new Promise<number | null>((r) => p.on("exit", (code) => r(code))) };
}
const until = async (what: string, cond: () => boolean, ms = 20_000) => {
  const t = Date.now();
  while (!cond()) {
    if (Date.now() - t > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};
const record = () => readRecords(recordPath(env()));
const rec = (n: number): RunRecord => ({ at: new Date(n).toISOString(), kind: "heavy", command: `run ${n}`, worktree: "/w", waitedMs: n, heldMs: n });

describe("the record", () => {
  it("a taken and released lane leaves one line with when, command, worktree, and its wait and hold times", async () => {
    const log = path.join(dir, "log");
    expect(await child(["hold", log, "400"]).done).toBe(0);
    const lines = readFileSync(recordPath(env()), "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    const r = JSON.parse(lines[0]) as RunRecord;
    expect(r.kind).toBe("heavy");
    expect(Date.parse(r.at)).toBeGreaterThan(Date.now() - 60_000);
    expect(r.command).toBe("test-heavy-lane-child.ts (+3 more)"); // its arguments (a mode, a path, a time) are not recorded
    expect(r.worktree).toBe(path.resolve(APP, ".."));
    expect(r.waitedMs).toBeLessThan(5_000);
    expect(r.heldMs).toBeGreaterThanOrEqual(350);
  }, 30_000);

  it("a run that had to wait records how long", async () => {
    const log = path.join(dir, "log");
    const first = child(["hold", log, "1200"]);
    await until("the first to take the lane", () => existsSync(log));
    const second = child(["hold", log, "50"]);
    expect(await first.done).toBe(0);
    expect(await second.done).toBe(0);
    const [a, b] = record();
    expect(record()).toHaveLength(2);
    expect(a.waitedMs).toBeLessThan(b.waitedMs);
    expect(b.waitedMs).toBeGreaterThanOrEqual(500);
  }, 30_000);

  it("is never longer than its limit, and keeps the newest lines", () => {
    const file = path.join(dir, "runs");
    for (let n = 1; n <= RECORD_LIMIT + 40; n++) appendRecord(file, rec(n));
    const lines = readRecords(file);
    expect(lines).toHaveLength(RECORD_LIMIT);
    expect(lines.at(-1)!.waitedMs).toBe(RECORD_LIMIT + 40);
    expect(lines[0].waitedMs).toBe(41);
    const small = path.join(dir, "small");
    for (let n = 1; n <= 20; n++) {
      appendRecord(small, rec(n), 5);
      expect(readFileSync(small, "utf8").trim().split("\n").length).toBeLessThanOrEqual(5);
    }
    expect(readRecords(small).map((r) => r.waitedMs)).toEqual([16, 17, 18, 19, 20]);
  });

  it("loses no line when several runs finish at once with the record at its limit", async () => {
    // A trim (read, write a copy, rename it over the file) racing a neighbour's append drops that append: the rename
    // replaces the file it went to. Four processes each append 60 lines at the same instant to a record already at its limit;
    // 240 is fewer than the limit, so every one of their lines is among the newest and must be kept.
    const file = path.join(dir, "runs");
    for (let n = 1; n <= RECORD_LIMIT; n++) appendRecord(file, rec(n));
    const lib = pathToFileURL(path.join(import.meta.dirname, "heavy-lane.ts")).href;
    const at = Date.now() + 2_500;
    const writers = [1, 2, 3, 4].map((w) => {
      const code = `const { appendRecord } = await import(${JSON.stringify(lib)});
        while (Date.now() < ${at}) {}
        for (let i = 0; i < 60; i++) appendRecord(${JSON.stringify(file)}, { at: new Date().toISOString(), kind: "light", command: "w${w}-" + i, worktree: "/w", waitedMs: 0, heldMs: 0 });`;
      const p = spawn(process.execPath, ["--import", TSX_LOADER, "--input-type=module", "-e", code], { env: env(), cwd: APP, stdio: "ignore" });
      kids.push(p);
      return new Promise<number | null>((r) => p.on("exit", (c) => r(c)));
    });
    for (const w of writers) expect(await w).toBe(0);
    const lines = readRecords(file);
    expect(lines).toHaveLength(RECORD_LIMIT);
    const mine = new Set(lines.map((r) => r.command).filter((c) => c.startsWith("w")));
    const missing = [1, 2, 3, 4].flatMap((w) => Array.from({ length: 60 }, (_, i) => `w${w}-${i}`)).filter((c) => !mine.has(c));
    expect(missing).toEqual([]);
  }, 60_000);

  it("skips a damaged line instead of failing", () => {
    const file = path.join(dir, "runs");
    writeFileSync(file, `not json\n${JSON.stringify(rec(1))}\n`);
    expect(readRecords(file)).toHaveLength(1);
  });
});

describe("what the files say a command was", () => {
  it("its program and allowlisted options only, never the text a person typed into its arguments", () => {
    const vitest = describeCommand(["/repo/app/node_modules/vitest/vitest.mjs", "related", "src/secret-plan.ts", "--run", "-t", "the guest's passport number", "--project", "unit"]);
    expect(vitest).toBe("vitest related --run --project unit (+3 more)");
    expect(describeCommand(["/repo/app/node_modules/.bin/playwright", "test", "e2e/a.spec.ts", "--grep=private words", "--workers=2"])).toBe("playwright test --workers=2 (+2 more)");
    expect(describeCommand(["/repo/node_modules/@playwright/test/cli.js", "test"])).toBe("@playwright/test test");
    expect(describeCommand(["tsc", "-b"])).toBe("tsc -b");
    expect(describeCommand(["biome", "lint", ".", "--diagnostic-level=error"])).toBe("biome lint --diagnostic-level=error (+1 more)");
    expect(describeCommand(["node", "-e", "console.log('a secret')"])).toBe("node (+2 more)");
    // A valued flag whose value is free text is dropped with it.
    expect(describeCommand(["vitest", "--project", "a name with spaces"])).toBe("vitest (+2 more)");
  });

  it("the record is readable by its owner only", () => {
    const file = path.join(dir, "runs");
    appendRecord(file, rec(1));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    for (let n = 2; n <= 8; n++) appendRecord(file, rec(n), 5); // trimmed: a new file renamed into place
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});

describe("npm run lane", () => {
  it("names the holder and the waiter a test started, and the runs before them", async () => {
    // One finished run, then a holder that stays, then a waiter behind it.
    expect(await child(["hold", path.join(dir, "log0"), "50"]).done).toBe(0);
    const ready = path.join(dir, "ready");
    const holder = child(["hang", ready]);
    await until("the holder to take the lane", () => existsSync(ready));
    const waiter = child(["hold", path.join(dir, "log1"), "50"]);
    await until("the waiter to list itself", () => existsSync(waitingPath(env())) && readdirSync(waitingPath(env())).length === 1);

    const text = laneReport(env());
    expect(text).toMatch(new RegExp(`heavy lane: pid ${holder.p.pid}, `));
    expect(text).toContain("test-heavy-lane-child.ts (+2 more)");
    expect(text).toMatch(new RegExp(`heavy lane: pid ${waiter.p.pid}, .*waiting`));
    expect(text).toContain("Last 1 runs");
    expect(text).toContain("light slot 1: free");

    // The command itself prints the same.
    const out = await new Promise<string>((resolve, reject) => {
      const cli = spawn(process.execPath, ["--import", TSX_LOADER, LANE_CLI], { env: env(), cwd: APP });
      let o = "";
      cli.stdout.on("data", (d) => (o += d));
      cli.on("exit", (code) => (code === 0 ? resolve(o) : reject(new Error(`lane exited ${code}`))));
    });
    expect(out).toMatch(new RegExp(`pid ${holder.p.pid}`));
    expect(out).toMatch(new RegExp(`pid ${waiter.p.pid}`));

    holder.p.kill("SIGKILL");
    await waiter.done;
    expect(readdirSync(waitingPath(env()))).toEqual([]); // the waiter took its name off when it got its turn
  }, 60_000);
});
