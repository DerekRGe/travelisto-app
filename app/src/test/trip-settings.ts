/**
 * Test helper: the trip's settings in a test. Every test file starts with the plan folder's own (the fixture trip's
 * `fixtures/trips/lisbon-porto/trip.json`, or the TRIP_CONTENT_ROOT's); a test that needs others installs them, and the next test
 * starts from the default again (src/test/setup.ts).
 *
 *   installFixtureSettings({ money: { ...fixtureSettings().money, localCurrency: "EUR" } });
 */
import { beforeEach } from "vitest";
import { readTripSettings } from "../../scripts/content-root";
import { installTripSettings, type TripSettings } from "../shared/trip-settings";

let base: TripSettings | undefined;
/** The default settings for tests (a fresh copy each call, so a test may change it freely). */
export function fixtureSettings(): TripSettings {
  base ??= readTripSettings();
  return structuredClone(base);
}

/** Install the default settings, with `overrides` laid over them (top-level fields replace). */
export function installFixtureSettings(overrides: Partial<TripSettings> = {}): TripSettings {
  const s = { ...fixtureSettings(), ...overrides };
  installTripSettings(s);
  return s;
}

/** A zone that is UTC+13 all year (no daylight saving): for tests whose subject is clock maths at a far-east offset, with instants written in UTC. */
export const FAR_EAST_ZONE = "Pacific/Apia";
/** Call at the top of a test file: every test in it runs with the trip's zone set to FAR_EAST_ZONE (the fixture's settings otherwise, plus `extra`). */
export function inFarEastZone(extra: Partial<TripSettings> = {}): void {
  beforeEach(() => {
    installFixtureSettings({ timeZone: FAR_EAST_ZONE, ...extra });
  });
}

/** A zone west of UTC with a clock change (UTC-8, UTC-7 in summer; changes on 2027-03-14 and 2027-11-07): for tests whose subject is the trip's date or day length when the UTC date is ahead of the trip's, or a day has 23 or 25 hours. */
export const WEST_ZONE = "America/Los_Angeles";
/** Call at the top of a test file, or inside a `describe` to override a file-level zone: every test in it runs with the trip's zone set to WEST_ZONE (the fixture's settings otherwise, plus `extra`). */
export function inWestZone(extra: Partial<TripSettings> = {}): void {
  beforeEach(() => {
    installFixtureSettings({ timeZone: WEST_ZONE, ...extra });
  });
}
