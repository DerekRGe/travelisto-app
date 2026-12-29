/**
 * Where the trip's plan files (trip/, itinerary/, data/, research/ ...) are read from, for the content build,
 * the plan command-line tool, the date checks and the tests that read plan files.
 *
 * Order: TRIP_REPO (a temporary copy of the plan: scripts/data.test.ts and scripts/validate-gates.test.ts use one),
 * then TRIP_CONTENT_ROOT (any other folder or repo that holds a plan), then this repo's own primary made-up fixture trip in
 * `fixtures/trips/` (the default, so the checks run with no other repo present, as they must in the pipeline; scripts/fixture-trips.ts).
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { installTripSettings, parseTripSettings, type TripSettings } from "../src/shared/trip-settings";
import { PRIMARY_FIXTURE } from "./fixture-trips";

/** `app/`. */
export const APP_DIR = path.resolve(import.meta.dirname, "..");
/** The repo's primary fixture trip (fixtures/trips/index.json): made up, small, and the default content root. */
export const FIXTURE_ROOT = PRIMARY_FIXTURE.root;

export function contentRoot(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.TRIP_REPO ?? env.TRIP_CONTENT_ROOT;
  return override ? path.resolve(override) : FIXTURE_ROOT;
}

/**
 * The trip's settings from `<root>/trip.json` (src/shared/trip-settings.ts), checked against the schema. A plan
 * folder carries its own settings next to its plan files; nothing about a trip is compiled into the code.
 */
export function readTripSettings(root: string = contentRoot()): TripSettings {
  const file = path.join(root, "trip.json");
  if (!existsSync(file)) {
    throw new Error(`No trip.json in ${root}. A plan folder holds its trip's settings there (see a trip.json in fixtures/trips/ for the shape).`);
  }
  return parseTripSettings(JSON.parse(readFileSync(file, "utf8")));
}

/** Build-time scripts and the command-line tools: install the content root's settings for this process. */
export function installContentRootSettings(root: string = contentRoot()): TripSettings {
  const settings = readTripSettings(root);
  installTripSettings(settings);
  return settings;
}
