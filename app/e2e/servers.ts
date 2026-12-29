/**
 * One server and one database per browser worker (roadmap T.8), so journeys running side by side cannot race on shared rows.
 * A run with N workers starts N copies of the built app: ports E2E_PORT, E2E_PORT+1, ..., each on its own copy of the seeded
 * state (.e2e/state for the first, .e2e/state-<index> for each other: e2e/prepare.ts makes them, e2e/serve-built.ts opens them). Playwright gives every worker process its index in TEST_PARALLEL_INDEX before the
 * process starts, and each worker loads playwright.config.ts itself, so the config's `baseURL` is that worker's own server
 * (e2e/servers.spec.ts fails if that ever stops being true).
 *
 * The count comes from E2E_WORKERS, the same variable that sets the worker count locally. Where the worker count is not known
 * when the config loads (CI with no E2E_WORKERS, or `--workers` on the command line) there is one server and the workers share
 * it, which is how every run worked before. The nightly run sets E2E_WORKERS, so it has a server per worker as a developer's run
 * does (.github/workflows/browser-tests.yml).
 */
const env = process.env;

/** The first server's port. E2E_PORT lets a second checkout run beside this one. */
export const E2E_PORT = Number(env.E2E_PORT ?? 4173);

/**
 * Two workers on a developer machine: the highest count that passed three full runs in a row (docs/evidence/T.8; four passed two
 * and failed the third on a busy machine). E2E_WORKERS sets another count.
 */
export const DEFAULT_WORKERS = 2;

/** How many browser workers this run was asked for, when the config knows. */
export const workerCount = (e: NodeJS.ProcessEnv = env): number => Math.max(1, Number(e.E2E_WORKERS ?? DEFAULT_WORKERS) || DEFAULT_WORKERS);

/** How many servers the run starts. */
export const serverCount = (e: NodeJS.ProcessEnv = env): number => (e.CI && !e.E2E_WORKERS ? 1 : workerCount(e));

/** Which server this process talks to: its worker's own, or a shared one when there are more workers than servers. */
export const serverIndex = (e: NodeJS.ProcessEnv = env): number => Number(e.TEST_PARALLEL_INDEX ?? 0) % serverCount(e);

export const serverPort = (index: number): number => E2E_PORT + index;
