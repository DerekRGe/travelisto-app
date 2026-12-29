/**
 * One browser run at a time on this machine. Loading playwright.config.ts calls `waitForTurn()`, which takes the host-wide
 * heavy lane (app/scripts/heavy-lane.ts: owner token, safe reclaim of a killed run's lock, release only by the owner) or waits
 * for the run that holds it. Playwright's worker processes load the config too and inherit HEAVY_LANE_HELD, so they skip the wait.
 */
import { takeLane } from "../scripts/heavy-lane";

export function waitForTurn(env: NodeJS.ProcessEnv = process.env): void {
  takeLane(env, "this browser run");
}
