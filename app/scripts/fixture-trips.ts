/**
 * The made-up trips in `fixtures/trips/` (roadmap O.16f): one folder per trip, each a whole plan folder with its trip.json, listed in
 * `fixtures/trips/index.json` with its name, its shape and whether it is the primary one. How to add one: `fixtures/trips/README.md`.
 *
 * The primary trip is what the checks read by default (scripts/content-root.ts FIXTURE_ROOT): the unit and Worker tests, the browser
 * suite's sandbox and the content build. `npm run preview:local` seeds every trip listed here, each as its own trip.
 *
 * A test that needs another trip asks for it by name: `fixtureRoot("<name>")` is its folder, and `readTripSettings(fixtureRoot("<name>"))`
 * its settings. A build or a script runs against it with `TRIP_CONTENT_ROOT=fixtures/trips/<name>`.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

/** `fixtures/trips/`. */
export const FIXTURE_TRIPS_DIR = path.resolve(import.meta.dirname, "..", "..", "fixtures", "trips");

/** The shapes of trip the fixtures cover (decided 2026-12-17): each one exercises the app in its own way. */
export const FIXTURE_SHAPES = ["many-cities", "one-base", "visitors", "road-trip-short", "road-trip-long"] as const;
export type FixtureShape = (typeof FIXTURE_SHAPES)[number];

const EntrySchema = z
  .object({
    /** The folder under fixtures/trips/, and the first label of the trip's local preview address (`<name>.localhost`). */
    name: z.string().regex(/^[a-z][a-z0-9-]{1,30}$/, "lower-case letters, digits and hyphens, starting with a letter"),
    shape: z.enum(FIXTURE_SHAPES),
    /** The one trip the checks read by default. Exactly one trip is primary. */
    primary: z.boolean().optional(),
    /** One line: what the trip is, for the README and the preview's list. */
    summary: z.string().min(1).max(200),
  })
  .strict();

export const IndexSchema = z
  .object({ trips: z.array(EntrySchema).min(1) })
  .strict()
  .refine((i) => i.trips.filter((t) => t.primary).length === 1, "exactly one trip is primary")
  .refine((i) => new Set(i.trips.map((t) => t.name)).size === i.trips.length, "each trip's name once");

export interface FixtureTrip extends z.infer<typeof EntrySchema> {
  primary: boolean;
  /** The trip's plan folder. */
  root: string;
}

/** The trips of the index, in its order, each with its folder. Throws, saying what is wrong, when the index does not check out. */
export function readFixtureTrips(dir: string = FIXTURE_TRIPS_DIR): FixtureTrip[] {
  const index = IndexSchema.parse(JSON.parse(readFileSync(path.join(dir, "index.json"), "utf8")));
  return index.trips.map((t) => ({ ...t, primary: t.primary === true, root: path.join(dir, t.name) }));
}

export const FIXTURE_TRIPS: readonly FixtureTrip[] = readFixtureTrips();

/** The primary fixture trip: the default plan of every check. */
export const PRIMARY_FIXTURE: FixtureTrip = FIXTURE_TRIPS.find((t) => t.primary) as FixtureTrip;

/** A fixture trip's folder, by its name. Throws for a name the index does not list. */
export function fixtureRoot(name: string): string {
  const trip = FIXTURE_TRIPS.find((t) => t.name === name);
  if (!trip) throw new Error(`No fixture trip "${name}" in fixtures/trips/index.json (it lists ${FIXTURE_TRIPS.map((t) => t.name).join(", ")}).`);
  return trip.root;
}

/** Where `npm run preview:local` serves a trip: the primary at `localhost` (and 127.0.0.1), every other at `<name>.localhost`. */
export const previewHostname = (trip: Pick<FixtureTrip, "name" | "primary">): string => (trip.primary ? "localhost" : `${trip.name}.localhost`);
