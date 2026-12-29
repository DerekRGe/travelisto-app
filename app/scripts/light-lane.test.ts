/**
 * The light counter (roadmap R.3): `tsc -b`, lint, `vite build` and Vitest runs take one of two slots, from every worktree.
 * Real node processes in a temporary folder (HEAVY_LANE_DIR), never the real lane; no browsers.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HELD_ENV, lanePath, lightPaths, readRecords, recordPath, release, tryAcquire, waitingPath } from "./heavy-lane";
import { stillRunning } from "./test-heavy-lane-proc";

const APP = path.resolve(import.meta.dirname, "..");
const RUN = path.join(import.meta.dirname, "lane-run.ts");
const TSX_LOADER = pathToFileURL(path.join(APP, "node_modules/tsx/dist/loader.mjs")).href;
const SLEEP = (ms: number) => ["-e", `setTimeout(() => {}, ${ms})`];

let dir: string;
let kids: ChildProcess[] = [];
let orphans: number[] = [];
/** Process groups started detached (a watching Vitest and its workers). */
let groups: number[] = [];
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "light-lane-test-"));
  kids = [];
  orphans = [];
  groups = [];
});
afterEach(() => {
  for (const k of kids) k.kill("SIGKILL");
  for (const pid of [...orphans, ...groups.map((g) => -g)]) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
  rmSync(dir, { recursive: true, force: true });
});
const until = async (what: string, cond: () => boolean, ms = 20_000) => {
  const t = Date.now();
  while (!cond()) {
    if (Date.now() - t > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env, TMPDIR: dir, HEAVY_LANE_DIR: path.join(dir, "lane"), HEAVY_LANE_POLL_MS: "100" };
  for (const k of ["CI", "HEAVY_LANE", "E2E_QUEUE", HELD_ENV, "HEAVY_LANE_LIGHT_HELD", "HEAVY_LANE_LIGHT", "HEAVY_LANE_LIGHT_SLOTS"]) delete e[k];
  return { ...e, ...extra };
}
/** Start `scripts/lane-run.ts <label> -- node <args>` as a package.json script does. */
function laneRun(label: string, nodeArgs: string[], extra: Record<string, string> = {}) {
  const p = spawn(process.execPath, ["--import", TSX_LOADER, RUN, label, "--", process.execPath, ...nodeArgs], { env: env(extra), cwd: APP, stdio: ["ignore", "ignore", "pipe"] });
  kids.push(p);
  let err = "";
  p.stderr!.on("data", (d) => (err += d));
  return { p, err: () => err, done: new Promise<number | null>((r) => p.on("exit", (code) => r(code))) };
}
const records = (extra: Record<string, string> = {}) => readRecords(recordPath(env(extra)));
/** The most holds that overlapped, from the record's start times and hold times. */
function mostAtOnce(rs: { at: string; heldMs: number }[]): number {
  const edges = rs.flatMap((r) => [[Date.parse(r.at), 1] as const, [Date.parse(r.at) + r.heldMs, -1] as const]);
  edges.sort((a, b) => a[0] - b[0] || a[1] - b[1]); // an end before a start at the same instant
  let open = 0;
  let most = 0;
  for (const [, d] of edges) most = Math.max(most, (open += d));
  return most;
}

describe("the light counter between processes", () => {
  it("four started at once run no more than two at a time, and use both slots (shown by the record)", async () => {
    const runs = [0, 1, 2, 3].map((i) => laneRun(`probe ${i}`, SLEEP(900)));
    for (const r of runs) expect(await r.done, r.err()).toBe(0);
    const rs = records();
    expect(rs).toHaveLength(4);
    expect(rs.every((r) => r.kind === "light")).toBe(true);
    expect(mostAtOnce(rs)).toBe(2);
    expect(Math.max(...rs.map((r) => r.waitedMs))).toBeGreaterThanOrEqual(700); // the later two waited for a slot
  }, 60_000);

  it("HEAVY_LANE_LIGHT_SLOTS changes the count", async () => {
    const runs = [0, 1, 2].map((i) => laneRun(`probe ${i}`, SLEEP(500), { HEAVY_LANE_LIGHT_SLOTS: "1" }));
    for (const r of runs) expect(await r.done, r.err()).toBe(0);
    expect(mostAtOnce(records({ HEAVY_LANE_LIGHT_SLOTS: "1" }))).toBe(1);
  }, 60_000);

  it("passes the command's exit code through, and frees the slot", async () => {
    const r = laneRun("fails", ["-e", "process.exit(3)"]);
    expect(await r.done).toBe(3);
    expect(records()).toHaveLength(1);
    expect(lightPaths(env()).some((p) => existsSync(p))).toBe(false);
  }, 30_000);

  it("takes nothing in CI, or with HEAVY_LANE=off", async () => {
    for (const extra of [{ CI: "1" }, { HEAVY_LANE: "off" }] as Record<string, string>[]) {
      const r = laneRun("ci", SLEEP(50), extra);
      expect(await r.done, r.err()).toBe(0);
      expect(records(extra)).toHaveLength(0);
    }
  }, 30_000);

  it("a nested take by the same process tree does not wait on itself, even with one slot", async () => {
    // lane-run -> lane-run -> node: as `npm run build` can nest typecheck inside a wrapped step. With one slot a second take would never get it.
    const inner = ["--import", TSX_LOADER, RUN, "inner", "--", process.execPath, ...SLEEP(50)];
    const r = laneRun("outer", inner, { HEAVY_LANE_LIGHT_SLOTS: "1" });
    expect(await r.done, r.err()).toBe(0);
    expect(records({ HEAVY_LANE_LIGHT_SLOTS: "1" })).toHaveLength(1);
  }, 30_000);

  it("a process tree that holds the heavy lane (a browser run that builds the app) takes no slot", async () => {
    const heavy = tryAcquire(lanePath(env()))!;
    const r = laneRun("under a browser run", SLEEP(50), { [HELD_ENV]: heavy.token });
    expect(await r.done, r.err()).toBe(0);
    expect(records()).toHaveLength(0);
    release(heavy);
  }, 30_000);

  it("a slot whose holder was killed is reclaimed by the next run, which first stops the command the holder left running", async () => {
    // A SIGKILLed lane-run cannot stop its command (tsc, vite build): it is reparented and keeps HEAVY_LANE_LIGHT_HELD=<token>.
    // The next run must not start beside it in the freed slot.
    const one = { HEAVY_LANE_LIGHT_SLOTS: "1", HEAVY_LANE_GRACE_MS: "300" };
    const pidFile = path.join(dir, "command.pid");
    const hang = laneRun("hangs", ["-e", `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`], one);
    await until("the command to publish its pid", () => existsSync(pidFile) && readFileSync(pidFile, "utf8").length > 0);
    const command = Number(readFileSync(pidFile, "utf8"));
    orphans.push(command);
    expect(stillRunning(command)).toBe(true);
    hang.p.kill("SIGKILL");
    await hang.done;
    expect(stillRunning(command)).toBe(true); // orphaned, still running, still carrying the slot's token

    // The next run records, as it enters, whether that command is still running.
    const seen = path.join(dir, "seen");
    const check = `const { execFileSync } = require("node:child_process"); let s = ""; try { s = execFileSync("ps", ["-o", "stat=", "-p", "${command}"], { encoding: "utf8" }).trim(); } catch {} require("node:fs").writeFileSync(${JSON.stringify(seen)}, s && !s.startsWith("Z") ? "running" : "stopped")`;
    const next = laneRun("next", ["-e", check], one);
    expect(await next.done, next.err()).toBe(0);
    expect(readFileSync(seen, "utf8")).toBe("stopped");
    expect(stillRunning(command)).toBe(false);
  }, 60_000);
});

describe("the holder, waiter and history files", () => {
  it("name the command without its arguments, and are readable by their owner only", async () => {
    const one = { HEAVY_LANE_LIGHT_SLOTS: "1" };
    const SECRET = "the guest's passport number";
    const ready = path.join(dir, "ready");
    const holder = laneRun("holds", ["-e", `require("node:fs").writeFileSync(${JSON.stringify(ready)}, "1"); setTimeout(() => {}, 1500) // ${SECRET}`], one);
    await until("the holder to start its command", () => existsSync(ready));
    const waiter = laneRun("waits", ["-e", `/* ${SECRET} */`], one);
    const waiting = waitingPath(env(one));
    await until("the waiter to list itself", () => existsSync(waiting) && readdirSync(waiting).length === 1);

    const owner = path.join(lightPaths(env(one))[0], "owner.json");
    const waitFile = path.join(waiting, readdirSync(waiting)[0]);
    for (const f of [owner, waitFile]) {
      expect(readFileSync(f, "utf8")).not.toContain("passport");
      expect(statSync(f).mode & 0o777, f).toBe(0o600);
    }
    expect(JSON.parse(readFileSync(owner, "utf8")).command).toBe("node (+2 more)");
    expect(statSync(waiting).mode & 0o777).toBe(0o700);

    expect(await holder.done, holder.err()).toBe(0);
    expect(await waiter.done, waiter.err()).toBe(0);
    const file = recordPath(env(one));
    expect(readFileSync(file, "utf8")).not.toContain("passport");
    expect(records(one).map((r) => r.command)).toEqual(["node (+2 more)", "node (+2 more)"]);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  }, 60_000);
});

describe("a Vitest run takes a slot unless Vitest resolved it to watch mode", () => {
  // A real Vitest CLI against a small project in the temporary folder, whose config carries the plugin vitest.config.ts uses.
  // Its one test writes whether a light slot is held by the Vitest process (threads pool: the test runs in that process).
  const VITEST = path.join(APP, "node_modules/vitest/vitest.mjs");
  const project = () => {
    const root = path.join(dir, "project");
    mkdirSync(root, { recursive: true });
    const plugin = pathToFileURL(path.join(import.meta.dirname, "heavy-lane-vitest.ts")).href;
    writeFileSync(path.join(root, "vitest.config.mjs"), `import { lightLanePlugin } from ${JSON.stringify(plugin)};\nexport default { plugins: [lightLanePlugin()], test: { globals: true, pool: "threads", include: ["probe.test.js"] } };\n`);
    writeFileSync(path.join(root, "a.js"), "export const a = 1;\n");
    writeFileSync(
      path.join(root, "probe.test.js"),
      `import { readFileSync, writeFileSync } from "node:fs";
import { a } from "./a.js";
test("probe", () => {
  let held = false;
  for (const i of [0, 1]) {
    try { held ||= JSON.parse(readFileSync(process.env.HEAVY_LANE_DIR + ".light-" + i + "/owner.json", "utf8")).pid === process.pid; } catch {}
  }
  writeFileSync(process.env.PROBE_OUT, JSON.stringify({ held, a }));
});
`,
    );
    return root;
  };
  /** Start `vitest <args>` in its own process group (so a watching one can be ended with its workers). */
  const vitest = (args: string[], extra: Record<string, string> = {}) => {
    const root = project();
    const out = path.join(dir, "probe.json");
    const p = spawn(process.execPath, [VITEST, ...args, "--config", path.join(root, "vitest.config.mjs")], { env: { ...env(extra), PROBE_OUT: out }, cwd: root, stdio: ["ignore", "ignore", "pipe"], detached: true });
    kids.push(p);
    groups.push(p.pid!);
    let err = "";
    p.stderr!.on("data", (d) => (err += d));
    const done = new Promise<number | null>((r) => p.on("exit", (code) => r(code)));
    const probed = async () => {
      await until(`the probe test to run (vitest ${args.join(" ")}): ${err}`, () => existsSync(out) && readFileSync(out, "utf8").length > 0, 60_000);
      return JSON.parse(readFileSync(out, "utf8")) as { held: boolean };
    };
    return { p, done, probed, err: () => err };
  };

  for (const args of [["run"], ["related", "a.js"], ["--run"]]) {
    it(`\`vitest ${args.join(" ")}\` runs once, so it takes a slot and records the run`, async () => {
      const v = vitest(args);
      expect((await v.probed()).held).toBe(true);
      expect(await v.done, v.err()).toBe(0);
      expect(records().map((r) => r.kind)).toEqual(["light"]);
      expect(lightPaths(env()).some((p) => existsSync(p))).toBe(false); // freed as Vitest exits
    }, 90_000);
  }

  for (const args of [["run", "--watch"], ["--watch"], ["watch"]]) {
    it(`\`vitest ${args.join(" ")}\` watches, so it takes no slot`, async () => {
      const v = vitest(args);
      expect((await v.probed()).held).toBe(false);
      expect(lightPaths(env()).some((p) => existsSync(p))).toBe(false);
      expect(v.p.exitCode).toBeNull(); // still watching
    }, 90_000);
  }

  it("takes none in CI", async () => {
    const v = vitest(["run"], { CI: "1" });
    expect((await v.probed()).held).toBe(false);
    expect(await v.done, v.err()).toBe(0);
    expect(records({ CI: "1" })).toHaveLength(0);
  }, 90_000);
});

describe("what the package scripts run", () => {
  const scripts = JSON.parse(readFileSync(path.join(APP, "package.json"), "utf8")).scripts as Record<string, string>;
  const WRAPPER = /^node --import tsx scripts\/lane-run\.ts /;
  const HEAVY = /(^|\s)(tsc|biome|vite build|vitest|playwright)(\s|$)/;

  it("typecheck, lint and bundle start their command behind scripts/lane-run.ts", () => {
    expect(scripts.typecheck).toMatch(/^node --import tsx scripts\/lane-run\.ts typecheck -- tsc -b$/);
    expect(scripts.lint).toMatch(/^node --import tsx scripts\/lane-run\.ts lint -- biome lint /);
    expect(scripts.bundle).toMatch(/^node --import tsx scripts\/lane-run\.ts bundle -- vite build /);
  });

  it("no script starts tsc, biome or vite build outside the wrapper (vitest takes its turn in vitest.config.ts, playwright in its config)", () => {
    expect(Object.entries(scripts)).not.toHaveLength(0);
    for (const [name, line] of Object.entries(scripts)) {
      expect(line.split("&&").map((s) => s.trim())).not.toHaveLength(0);
      for (const step of line.split("&&").map((s) => s.trim())) {
        const m = HEAVY.exec(step);
        if (!m || ["vitest", "playwright"].includes(m[2]) || WRAPPER.test(step)) continue;
        expect.fail(`npm script "${name}" starts "${step}" without taking its turn. Put it behind \`node --import tsx scripts/lane-run.ts <label> -- ...\` (scripts/heavy-lane.ts, roadmap R.3).`);
      }
    }
  });

  it("the build, check:unit and test scripts reach each wrapped step and vitest, none of them nested inside another take", () => {
    expect(scripts.build).toContain("npm run typecheck");
    expect(scripts["check:unit"]).toContain("vitest run --project unit");
    expect(scripts["check:unit"]).toContain("npm run lint");
    expect(scripts.test).toBe("vitest run");
  });
});
