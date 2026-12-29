/**
 * The browser suite is hermetic. e2e/prepare.ts builds its sandbox in app/.e2e/ (a copy of wrangler.jsonc, a .dev.vars copied
 * from .dev.vars.example, a fresh local database with every migration applied, and a copy of the plan), so whatever the
 * developer's app/.dev.vars and app/.wrangler/state hold (a real sign-in email, local data) the specs see the sample travelers,
 * and a run never writes to them. Every run starts from an empty .e2e/, so `npm run test:e2e:fresh` is the same as `test:e2e`.
 *
 * The journeys run against a build of the app served under workerd (e2e/serve-built.ts, roadmap T.7): the build goes to
 * .e2e/dist, never app/dist/, and takes a few seconds. A page load is then tens of requests, not the dev server's hundreds of
 * modules, which is what timed out first on a busy machine.
 * `npm run dev` is unchanged. A run always starts its own server (never reuses one on the port, which could be a developer's);
 * E2E_PORT picks another port. The server's own output goes to .e2e/server.log on a build.
 *
 * Only one heavy run happens on a machine at a time: a second one (another worktree) waits its turn (scripts/heavy-lane.ts).
 */
import { defineConfig, devices } from "@playwright/test";
import path from "node:path";
import { contentRoot } from "./scripts/content-root";
import { waitForTurn } from "./e2e/run-queue";
import { serverCount, serverIndex, serverPort, workerCount } from "./e2e/servers";

waitForTurn();

// E2E_PORT lets a second checkout (e.g. a git worktree) run its own dev server without reusing another one.
// The specs that read the plan (readTripSettings, contentRoot) must read the sandbox copy e2e/prepare.ts builds, which the
// run's server also builds against. The plan to copy stays in E2E_SOURCE_ROOT (set once, inherited by prepare and the workers).
process.env.E2E_SOURCE_ROOT ??= contentRoot();
process.env.TRIP_CONTENT_ROOT = path.resolve(".e2e", "trip");

// One server per worker, each with its own database (e2e/servers.ts). This file is loaded by every worker process too, which is
// how a worker's baseURL comes to be its own server's.
const port = serverPort(serverIndex());
const servers = serverCount();
const server = (command: string, at: number) => ({
  command,
  url: `http://127.0.0.1:${at}`,
  reuseExistingServer: false,
  timeout: 120_000,
  // Lets e2e/serve-built.ts stop wrangler and its workerd before the run ends.
  gracefulShutdown: { signal: "SIGTERM" as const, timeout: 10_000 },
});

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  // E2E_WORKERS sets the count, and each worker then has its own server (e2e/servers.ts, docs/evidence/T.8). `--workers` on the
  // command line changes the workers only: they share however many servers E2E_WORKERS asked for. CI with no E2E_WORKERS: Playwright's
  // default, on one server.
  workers: process.env.CI && !process.env.E2E_WORKERS ? undefined : workerCount(),
  retries: process.env.CI ? 2 : 0,
  // The skip reporter ends every run with the list of skipped tests and why (e2e/skip-reporter.ts).
  reporter: [[process.env.CI ? "github" : "list"], ["./e2e/skip-reporter.ts"]],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: "retain-on-failure",
    // The build registers the app's service worker; the dev server never did. Once a worker controls a page, the page's requests go
    // through it and `page.route` no longer sees them, so a journey that answers a request itself passed or failed by timing
    // (journal-drafts.spec.ts, half its runs; docs/evidence/T.9). The worker's own behaviour is tested on the build by the smoke suite
    // (scripts/smoke/service-worker.spec.ts). A journey that needs one says `test.use({ serviceWorkers: "allow" })`.
    serviceWorkers: "block",
  },
  // One project by default (decided 2026-12-11, docs/development/testing.md). A spec with no tag runs on the phone only; `@layout` runs on
  // both, for a check whose answer depends on the screen; `@laptop` runs on the laptop only, for what exists only there.
  // scripts/test-audit.ts refuses a skip by project in a spec: the tag says it instead.
  projects: [
    { name: "mobile", use: { ...devices["iPhone 13"] }, grepInvert: /@laptop/ },
    { name: "desktop", use: { ...devices["Desktop Chrome"] }, grep: /@layout|@laptop/ },
  ],
  // The first server prepares the sandbox and makes the build; the others (started after it is up) serve the same build on their
  // own copy of the seeded state.
  webServer: Array.from({ length: servers }, (_, i) =>
    server(`${i === 0 ? "npx tsx e2e/prepare.ts && " : ""}exec npx tsx e2e/serve-built.ts --index ${i}`, serverPort(i)),
  ),
});
