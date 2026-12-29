/**
 * What takes the heavy lane (scripts/heavy-lane.ts), tested by loading each entry point in a subprocess with
 * HEAVY_LANE_DIR in a temporary folder (never the real lane). Roadmap H.21, audit finding C2: the lane's own tests pass
 * when nothing takes it, so each taker needs a test that fails when its call is removed.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const APP = path.resolve(import.meta.dirname, "..");
const PROBE = path.join(import.meta.dirname, "test-heavy-lane-config-probe.ts");
const TSX_LOADER = pathToFileURL(path.join(APP, "node_modules/tsx/dist/loader.mjs")).href;

let dir: string;
// One folder for the file, and one process per distinct (config, variables): the probe is deterministic, and every case that
// reads the same load reads the one the first of them made, instead of starting an identical process again.
const loaded = new Map<string, Probe>();
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "heavy-lane-wiring-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

interface Probe {
  lockExists: boolean;
  token: string | null;
  held: boolean;
  workers: number | null;
  workersSet: boolean;
}
/** Load a config in a fresh process with only the named variables of ours set. The process exits (and frees any lane) when done. */
function load(config: string, extra: Record<string, string> = {}): Probe {
  const key = JSON.stringify([config, extra]);
  const seen = loaded.get(key);
  if (seen) return seen;
  const probe = start(config, extra);
  loaded.set(key, probe);
  return probe;
}
function start(config: string, extra: Record<string, string>): Probe {
  const env: NodeJS.ProcessEnv = { ...process.env, HEAVY_LANE_DIR: path.join(dir, "lane"), TMPDIR: dir };
  for (const k of ["CI", "HEAVY_LANE", "E2E_QUEUE", "HEAVY_LANE_HELD", "E2E_QUEUE_HELD", "E2E_WORKERS"]) delete env[k];
  const out = execFileSync(process.execPath, ["--import", TSX_LOADER, PROBE, path.join(APP, config)], { env: { ...env, ...extra }, cwd: APP, encoding: "utf8", timeout: 60_000 });
  return JSON.parse(out.trim().split("\n").pop()!) as Probe;
}

describe.each([["scripts/smoke/playwright.config.ts"], ["playwright.config.ts"]])("%s", (config) => {
  it("takes the lane when loaded outside CI", () => {
    const r = load(config);
    expect(r.lockExists).toBe(true);
    expect(r.token).toMatch(/.+/);
    expect(r.held).toBe(true);
  });

  it("takes no lane in CI", () => {
    const r = load(config, { CI: "1" });
    expect(r.lockExists).toBe(false);
    expect(r.token).toBeNull();
  });

  it("frees the lane when the process ends", () => {
    load(config);
    expect(() => readFileSync(path.join(dir, "lane", "owner.json"))).toThrow();
  });
});

describe("how many Playwright workers", () => {
  it("two locally by default, each with its own server and database (e2e/servers.ts, docs/evidence/T.8)", () => {
    expect(load("playwright.config.ts").workers).toBe(2);
  });
  it("E2E_WORKERS overrides it", () => {
    expect(load("playwright.config.ts", { E2E_WORKERS: "3" }).workers).toBe(3);
  });
  it("is Playwright's own default (unset) in CI with no E2E_WORKERS, and E2E_WORKERS's count when it is set (the nightly run)", () => {
    expect(load("playwright.config.ts", { CI: "1" }).workersSet).toBe(false);
    expect(load("playwright.config.ts", { CI: "1", E2E_WORKERS: "3" }).workers).toBe(3);
  });
  it("is one for the smoke, which shares one database per server", () => {
    expect(load("scripts/smoke/playwright.config.ts").workers).toBe(1);
  });
});

describe("a Worker-test session", () => {
  it("takes the lane: the worker and trip-db projects list the lane globalSetup, and the unit project does not", async () => {
    const config = (await import("../vitest.config")).default as { test: { projects: { test: { name: string; globalSetup?: string[] } }[] } };
    const byName = Object.fromEntries(config.test.projects.map((p) => [p.test.name, p.test.globalSetup]));
    expect(byName.worker).toEqual(["./scripts/heavy-lane-vitest.ts"]);
    expect(byName["trip-db"]).toEqual(["./scripts/heavy-lane-vitest.ts"]);
    expect(byName.unit).toBeUndefined();
  });
});

describe("a Vitest run", () => {
  it("takes a light slot: the root config carries the light-lane plugin, and no project opts out of inheriting it", async () => {
    const config = (await import("../vitest.config")).default as { plugins?: { name?: string }[]; test: { projects: { extends?: unknown; test: { name: string } }[] } };
    expect(config.plugins?.map((p) => p.name)).toContain("trip-engine:light-lane");
    for (const p of config.test.projects) expect(p.extends, `project ${p.test.name} must inherit the root's plugins (scripts/heavy-lane-vitest.ts)`).not.toBe(false);
  });
});
