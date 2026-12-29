/**
 * What the sandbox plan guarantees (e2e/sandbox-plan.ts): a city slept in twice, Spanish, an open ballot. When this run's plan has the
 * overlay (the default: the plan is `fixtures/trips/lisbon-porto`), a journey that would skip for want of one of them has found a broken app, so it
 * fails. With another plan (`TRIP_CONTENT_ROOT` set), nothing is guaranteed and the skip stands. The marker is written by e2e/prepare.ts
 * only after the overlay was applied.
 *
 * Chosen over making the skip reporter fail the run: the failure then names the journey and the reason where it happened, and a
 * skip reason that is later reworded cannot slip past a pattern.
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { test as playwrightTest } from "@playwright/test";

export const SANDBOX_MARKER = join(resolve(import.meta.dirname, ".."), ".e2e", "sandbox-overlay-applied");

export const sandboxGuarantees = (): boolean => existsSync(SANDBOX_MARKER);

/** `test.skip(skip, reason)`, except that on the sandbox plan, where the thing is guaranteed, a skip is a failure. Works in a test body and at module level. */
export function skipUnlessGuaranteed(test: typeof playwrightTest, skip: boolean, reason: string): void {
  if (skip && sandboxGuarantees()) throw new Error(`The sandbox plan guarantees this, so it must not be skipped: ${reason}`);
  test.skip(skip, reason);
}
