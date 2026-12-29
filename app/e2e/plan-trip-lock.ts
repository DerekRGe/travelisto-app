/**
 * One journey at a time may change the second trip's plan (the one at `localhost`). Playwright runs spec files side by side, and a
 * journey that replaces the draft or publishes would otherwise wipe, or publish, another's edits. A journey that edits the plan takes
 * this lock for its whole run: `handle = await takePlanTrip()` in `test.beforeAll`, `freePlanTrip(handle)` in `test.afterAll`.
 *
 * The lock is the owner-token directory of scripts/heavy-lane.ts, in app/.e2e/ (which e2e/prepare.ts empties at the start of every
 * run). `freePlanTrip` frees only the lock its handle took: a teardown that never took it, or whose lock was reclaimed, frees nothing.
 */
import { resolve } from "node:path";
import { acquireAsync, release, type LockHandle } from "../scripts/heavy-lane";
import { serverIndex } from "./servers";

// One lock per server: a worker with its own database (e2e/servers.ts) waits only for journeys that share that database.
const lockPath = () => process.env.PLAN_TRIP_LOCK_DIR ?? resolve(import.meta.dirname, `../.e2e/plan-trip-${serverIndex()}.lock`);

export type PlanTripHandle = LockHandle;

export async function takePlanTrip(): Promise<PlanTripHandle> {
  return acquireAsync(lockPath(), { maxWaitMs: 300_000, what: "The second trip's plan" });
}

export function freePlanTrip(handle: PlanTripHandle | null | undefined): boolean {
  return release(handle);
}
