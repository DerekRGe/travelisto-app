/**
 * A child process for scripts/heavy-lane-wiring.test.ts, not a test itself: it loads one Playwright config the way
 * Playwright does (an import) and prints what the load did, as one JSON line:
 *   { lockExists, token, held, workers }
 * `held` is true when the lane folder exists and its owner token equals the HEAVY_LANE_HELD the load exported.
 * Usage: node --import tsx/loader test-heavy-lane-config-probe.ts <config path>
 */
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { lanePath, readOwner } from "./heavy-lane";

const mod = await import(pathToFileURL(process.argv[2]).href);
const token = readOwner(lanePath())?.token ?? null;
process.stdout.write(
  `${JSON.stringify({
    lockExists: existsSync(lanePath()),
    token,
    held: typeof token === "string" && token.length > 0 && token === process.env.HEAVY_LANE_HELD,
    workers: mod.default.workers ?? null,
    workersSet: mod.default.workers !== undefined,
  })}\n`,
);
process.exit(0);
