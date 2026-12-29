import { existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { lightLanePlugin } from "./scripts/heavy-lane-vitest.ts"; // with its extension: Vite's config loader warns about one without

// Any Vitest run, whichever project its files are in, takes a slot of the light counter: two at a time on a developer machine
// (scripts/heavy-lane.ts, roadmap R.3; a no-op in CI and in watch mode, as Vitest resolved it). At the root: since Vitest 5
// every inline project inherits the root's plugins (trip-db too), and Vitest warns when one lists it again. The Worker
// projects also take the heavy lane below.
const LIGHT = lightLanePlugin();

// Three test files read folders that sit beside app/ in a trip repo and were not copied into the engine with it
// (roadmap 1.1). Each runs again by itself as soon as its folder exists; none is skipped when it does.
//   .github/workflows  arrives with the pipeline (roadmap 1.2): workflow-gate and test-audit read it
//   brand/             the old sign-in pages, replaced by the engine's own sign-in (roadmap 2.1)
const beside = (path: string) => existsSync(fileURLToPath(new URL(`../${path}`, import.meta.url)));
const NOT_COPIED_YET = [
  ...(beside(".github/workflows/verify.yml") ? [] : ["scripts/smoke/workflow-gate.test.ts", "scripts/test-audit.test.ts"]),
  ...(beside("brand/public") ? [] : ["scripts/brand-pages.test.ts"]),
];

// Node has no `cloudflare:workers`; the Durable Object class reached through worker/index.ts is never run there.
const NODE_ONLY = { "cloudflare:workers": fileURLToPath(new URL("./src/test/cloudflare-workers-stub.ts", import.meta.url)) };

// The Node projects install the fixture trip's settings from disk; the trip-db project runs inside workerd, which has no disk.
const SETUP = ["./src/test/setup.ts"];

// Worker-test sessions take the host-wide heavy lane one at a time on a developer machine (a no-op in CI).
const LANE = ["./scripts/heavy-lane-vitest.ts"];

export default defineConfig({
  plugins: [LIGHT],
  resolve:{ alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    // Three projects that split the files exactly, so CI can run them side by side (check and worker-tests in
    // .github/workflows/verify.yml; one after another in a single job on the local runner). `npm test` runs all three. A test file outside all of them never runs:
    // scripts/test-audit.ts fails on one. `trip-db` is the odd one: it runs inside workerd (the Durable Object
    // can only be tested there) and is standalone (no `extends`: no jsdom setup, no stub for cloudflare:workers);
    // `worker` leaves its files out.
    projects: [
      { extends: true, resolve: { alias: NODE_ONLY }, test: { name: "unit", setupFiles: SETUP, include: ["src/**/*.test.{ts,tsx}", "scripts/**/*.test.ts"], exclude: ["**/node_modules/**", ...NOT_COPIED_YET] } },
      // A Worker test drives whole requests, and each now checks a session and a membership first: a test that sends
      // thirty of them passed 5 s on GitHub's two-core machine. A hang still fails, at 15 s.
      // In CI the limit is three times that: on the local runner the same sign-in race tests (admin-people) passed
      // 15 s whenever agents were working on the Mac, failed the whole ten-minute job, and passed on a re-run
      // (five of nine runs on 2026-12-10). A slow test is not a failed one; a hang still fails, at 45 s.
      { extends: true, resolve: { alias: NODE_ONLY }, test: { name: "worker", testTimeout: process.env.CI ? 45_000 : 15_000, globalSetup: LANE, setupFiles: SETUP, include: ["worker/**/*.test.ts"], exclude: ["**/node_modules/**", "worker/trip-db/**"] } },
      {
        plugins: [
          cloudflareTest(async () => ({
            wrangler: { configPath: "./worker/trip-db/wrangler.test.jsonc" },
            // Wrangler's own reader of migrations/*.sql: the D1 side of the schema comparison is applied the way
            // `wrangler d1 migrations apply` does it.
            miniflare: { bindings: { D1_MIGRATIONS: await readD1Migrations("./migrations") } },
          })),
        ],
        resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
        // A first open applies every migration, and a test Worker starts cold: under a loaded machine that passes 5 s.
        test: { name: "trip-db", globalSetup: LANE, include: ["worker/trip-db/**/*.test.ts"], testTimeout: process.env.CI ? 60_000 : 20_000 },
      },
    ],
    restoreMocks: true,
    // Vitest's default is cores − 1: one worker on GitHub's 2-core runner, so every file's start-up (fork, jsdom,
    // imports) ran in series. Much of a worker test was waiting on workerd then (before roadmap T.15), so two kept both cores busy
    // (2-CPU Node 22 container: 194 s with one, 138 s with two).
    // On a developer machine several checkouts run tests at once, so each is capped (audit C2): half the cores, 2 to 4;
    // VITEST_MAX_WORKERS overrides. CI keeps the figure above.
    maxWorkers: process.env.VITEST_MAX_WORKERS
      ? Number(process.env.VITEST_MAX_WORKERS)
      : process.env.CI
        ? Math.max(2, availableParallelism() - 1)
        : Math.min(4, Math.max(2, Math.floor(availableParallelism() / 2))),
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      include: ["src/lib/**/*.{ts,tsx}", "src/components/budget/model.ts", "worker/**/*.ts"],
      exclude: ["**/*.test.*"],
    },
  },
});
