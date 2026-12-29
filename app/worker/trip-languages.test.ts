/** PUT /api/trip/languages (roadmap 5.14): an owner chooses the languages a trip's app is offered in, from the languages that have a catalogue. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHarness, FIXTURE_TRIP, type Harness } from "./test-harness";
import { clearTripCache } from "./trips";

let h: Harness;
const owner = { as: "alex@example.com", host: FIXTURE_TRIP.hostname };
const traveler = { as: "blair@example.com", host: FIXTURE_TRIP.hostname };

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  clearTripCache();
});

const stored = async () => JSON.parse((await h.db.prepare("SELECT settings FROM trips WHERE id='fixture'").first<{ settings: string }>())!.settings).languages;

describe("PUT /api/trip/languages", () => {
  it("refuses a language with no interface catalogue, and writes nothing", async () => {
    const before = await stored();
    const r = await h.call("PUT", "/api/trip/languages", { languages: ["en", "fr"] }, owner);
    expect(r.status).toBe(400);
    expect(await stored()).toEqual(before);
  });

  it("refuses an empty list and a repeat", async () => {
    expect((await h.call("PUT", "/api/trip/languages", { languages: [] }, owner)).status).toBe(400);
    expect((await h.call("PUT", "/api/trip/languages", { languages: ["en", "en"] }, owner)).status).toBe(400);
  });

  it("is for an owner only", async () => {
    expect((await h.call("PUT", "/api/trip/languages", { languages: ["en"] }, traveler)).status).toBe(403);
  });

  it("saves the owner's choice and the trip's settings serve it", async () => {
    const r = await h.call("PUT", "/api/trip/languages", { languages: ["en", "es-MX"] }, owner);
    expect(r.status).toBe(200);
    expect(await stored()).toEqual(["en", "es-MX"]);
    expect((await h.call("GET", "/api/trip/settings", undefined, owner)).json.languages).toEqual(["en", "es-MX"]);
  });
});
