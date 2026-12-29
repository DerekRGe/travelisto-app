import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { builtWorkerConfig, DEPLOY_POINTER, smokeWorkerConfig } from "./built-worker";

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * An app folder as a build leaves it, for a Worker of the given name: dist/<name>/wrangler.json (relative paths, as the
 * Cloudflare plugin writes them), dist/client/, and the pointer in .wrangler/deploy/. The same three paths the pipeline's
 * artifact carries (verify.yml, app-dist). A null pointer: none written.
 */
function builtApp(workerDirName: string, pointer: unknown = { configPath: `../../dist/${workerDirName}/wrangler.json`, auxiliaryWorkers: [] }) {
  const app = mkdtempSync(join(tmpdir(), "built-worker-"));
  scratch.push(app);
  mkdirSync(join(app, "dist", workerDirName), { recursive: true });
  mkdirSync(join(app, "dist", "client"), { recursive: true });
  mkdirSync(join(app, ".wrangler", "deploy"), { recursive: true });
  writeFileSync(
    join(app, "dist", workerDirName, "wrangler.json"),
    JSON.stringify({
      name: workerDirName.replaceAll("_", "-"),
      main: "index.js",
      configPath: "../../wrangler.mine.jsonc",
      ai: { binding: "AI" },
      assets: { directory: "../client" },
      d1_databases: [{ binding: "DB", database_name: "mine-db", migrations_dir: "../../migrations" }],
      vars: { KEPT: "yes" },
    }),
  );
  if (pointer !== null) writeFileSync(join(app, DEPLOY_POINTER), JSON.stringify(pointer));
  return app;
}

describe("the smoke server starts the build that ships (scripts/smoke/serve.ts, O.17/O.18)", () => {
  it("follows the deploy pointer to a Worker with another name than the tracked wrangler.jsonc's", () => {
    const app = builtApp("my_trips_app");
    const generated = builtWorkerConfig(app);
    expect(generated).toBe(join(app, "dist", "my_trips_app", "wrangler.json"));
    const config = smokeWorkerConfig(generated as string, "local");
    expect(config.main).toBe(join(app, "dist", "my_trips_app", "index.js"));
    expect(config.assets.directory).toBe(join(app, "dist", "client"));
    expect(config.d1_databases[0].migrations_dir).toBe(join(app, "migrations"));
    expect(config).not.toHaveProperty("ai");
    expect(config).not.toHaveProperty("configPath");
    expect(config.vars.KEPT).toBe("yes");
  });

  it("a shipping configuration's production COOKIE_DOMAIN is cleared in local mode and replaced by the synthetic one in gated mode", () => {
    const app = builtApp("my_trips_app");
    const file = join(app, "dist", "my_trips_app", "wrangler.json");
    const shipped = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...shipped, vars: { ...shipped.vars, COOKIE_DOMAIN: "trips.example.org" } }));
    expect(smokeWorkerConfig(file, "local").vars).not.toHaveProperty("COOKIE_DOMAIN");
    expect(smokeWorkerConfig(file, "gated").vars.COOKIE_DOMAIN).toBe("smoke.example.test");
  });

  it("finds no build without the pointer, or with a pointer that leaves dist/ or names nothing", () => {
    expect(builtWorkerConfig(builtApp("my_trips_app", null))).toBeNull();
    expect(builtWorkerConfig(builtApp("my_trips_app", { configPath: "../../wrangler.jsonc" }))).toBeNull();
    expect(builtWorkerConfig(builtApp("my_trips_app", { configPath: "../../dist/other_app/wrangler.json" }))).toBeNull();
    expect(builtWorkerConfig(builtApp("my_trips_app", {}))).toBeNull();
  });

  it("serve.ts reads no fixed Worker folder", () => {
    const serve = readFileSync(join(import.meta.dirname, "serve.ts"), "utf8");
    expect(serve).toContain("builtWorkerConfig(appDir)");
    expect(serve).not.toMatch(/"trip_engine_app"/);
  });
});
