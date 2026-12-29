/**
 * GET /api/health reads the shared database (roadmap A.3): 200 with the build id with a working one, 503 and `{ ok: false }` with a
 * failing one, on a trip's hostname and on the portal's (from a cold start too), and nothing in the answer names the store's error.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "./test-harness";
import { VERSION } from "./log";
import { clearTripCache } from "./trips";

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
});

/** Fails only the health route's own statement, at execution time (the harness's injection), so the trip lookup in front of it still works. */
const failHealthRead = () => h.failD1(/^SELECT 1$/);

describe("GET /api/health", () => {
  it("answers 200 with the build id with a working database", async () => {
    const r = await h.call("GET", "/api/health");
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ ok: true, version: VERSION }); // the deploy check waits for the new build's id
  });

  it("answers 503 { ok: false } with no detail when the database read fails", async () => {
    await h.call("GET", "/api/health"); // warms the trip lookup
    failHealthRead();
    const r = await h.call("GET", "/api/health");
    expect(r.status).toBe(503);
    expect(r.json).toEqual({ ok: false, request_id: expect.any(String) }); // the entry adds the request id to every error body
    expect(r.text).not.toMatch(/D1|secret_table|table|Error/);
  });

  it("does the same on the portal's hostname", async () => {
    h.env.PORTAL_HOST = "travelisto.test";
    try {
      expect((await h.call("GET", "/api/health", undefined, { host: "travelisto.test" })).json).toEqual({ ok: true, version: VERSION });
      failHealthRead();
      const r = await h.call("GET", "/api/health", undefined, { host: "travelisto.test" });
      expect(r.status).toBe(503);
      expect(r.json).toEqual({ ok: false, request_id: expect.any(String) });
    } finally {
      h.env.PORTAL_HOST = undefined;
    }
  });

  it("the portal's address (what HEALTH_URL names) answers the JSON 503 from a cold start, with no trip lookup in front", async () => {
    h.env.PORTAL_HOST = "travelisto.test";
    try {
      clearTripCache();
      failHealthRead();
      const r = await h.call("GET", "/api/health", undefined, { host: "travelisto.test" });
      expect(r.status).toBe(503);
      expect(r.json).toEqual({ ok: false, request_id: expect.any(String) });
    } finally {
      h.env.PORTAL_HOST = undefined;
    }
  });
});
