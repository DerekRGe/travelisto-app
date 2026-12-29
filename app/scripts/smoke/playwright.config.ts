import { defineConfig, devices } from "@playwright/test";
import { takeLane } from "../heavy-lane";
import { GATED_URL, LOCAL_URL, PORT } from "./fixtures";

takeLane(process.env, "the smoke"); // one heavy run at a time on this machine (scripts/heavy-lane.ts)

/**
 * Smoke tests of the built artifact, the Worker and assets workerd really runs (`npm run test:smoke`
 * after `npm run build:fast`). The normal e2e suite uses Vite dev and can't see this boundary.
 * Add a spec here for anything that needs the production build, such as response headers or the real
 * service worker; `baseURL` is the local mode (see serve.ts).
 */
const server = (mode: "local" | "gated", port: number, url: string) => ({
  command: `npx tsx scripts/smoke/serve.ts --mode ${mode} --port ${port}`,
  cwd: "../..",
  url: `${url}/api/health`,
  // Always our own server: a leftover one might be an older build.
  reuseExistingServer: false,
  timeout: 90_000,
  stdout: "pipe" as const,
  stderr: "pipe" as const,
  // Lets serve.ts stop wrangler and delete its temp state.
  gracefulShutdown: { signal: "SIGTERM" as const, timeout: 10_000 },
});

export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  outputDir: "../../test-results/smoke",
  // One shared local database per server, so no two tests write at once.
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? "github" : "list",
  use: { baseURL: LOCAL_URL, trace: "retain-on-failure" },
  projects: [
    { name: "built-worker", use: { ...devices["Desktop Chrome"] } },
    // The CSP has to hold on Safari too: that's what the iPhones run.
    { name: "built-worker-webkit", testMatch: "security-headers.spec.ts", use: { ...devices["Desktop Safari"] } },
  ],
  webServer: [server("local", PORT, LOCAL_URL), server("gated", PORT + 1, GATED_URL)],
});
