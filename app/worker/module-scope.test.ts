/**
 * One Worker isolate serves many trips, so no module that the Worker loads may read a trip's settings while it is
 * being loaded: whatever it read would be the first trip's, for every trip, until the isolate is recycled.
 * (src/shared/trip-settings.ts: read `tripSettings()` inside a function, never at module scope.)
 *
 * This loads every module under worker/ and src/shared/ with NO trip installed. A module that reads settings at
 * load time throws "Trip settings are not set" here, naming itself.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { installTripSettings } from "../src/shared/trip-settings";
import { installFixtureSettings } from "../src/test/trip-settings";

const root = join(import.meta.dirname, "..");
const modules = (dir: string) =>
  readdirSync(join(root, dir))
    .filter((f) => /\.tsx?$/.test(f) && !/\.(test|spec)\.tsx?$/.test(f) && f !== "test-harness.ts" && f !== "push-test-utils.ts")
    .map((f) => ({ dir, name: f }));

describe("modules the Worker loads read no trip settings at load time", () => {
  beforeAll(() => {
    vi.resetModules();
    installTripSettings(null);
  });
  afterAll(() => installFixtureSettings());

  const cases = [...modules("worker"), ...modules("src/shared")];
  it.each(cases.map((m) => [`${m.dir}/${m.name}`, m] as const))("%s", async (_label, m) => {
    await expect(import(/* @vite-ignore */ join(root, m.dir, m.name))).resolves.toBeDefined();
  });
});
