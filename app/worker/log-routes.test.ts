/**
 * H.2 (audit A2): platform logs are the operator's. The log tables are shared by every trip, so a trip's run token (the routine's
 * credential, held while it works on one trip) and a trip's members must never read them. Only the operator's triage token and a
 * platform admin do. The read routes are listed from the app itself, so a log route added later is covered without editing this test.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readTripSettings } from "../scripts/content-root";
import { app } from "./api-apps";
import { createHarness, type Harness } from "./test-harness";

const A = "trip-a.example.test";
const B = "trip-b.example.test";
const PORTAL = "travelisto.example.test";
const AGENT_TOKEN = "test-agent-token";
let h: Harness;

beforeAll(async () => {
  h = await createHarness();
  await h.addTrip("trip-a", A, { ...readTripSettings(), name: "Alpha Trip" });
  await h.addTrip("trip-b", B, { ...readTripSettings(), name: "Beta Trip" });
});
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  await h.db.prepare("DELETE FROM agent_runs").run();
  Object.assign(h.env, { AGENT_TOKEN, PORTAL_HOST: PORTAL });
});

/** Every GET route whose path ends in /logs or /logs/rollup (or is under it), parameters filled in. */
const LOG_READ_ROUTES = [
  ...new Set(app.routes.filter((r) => r.method === "GET" && /^\/api\/(triage|admin)\/logs(\/|$)/.test(r.path)).map((r) => r.path.replace(/\/:[A-Za-z_]+(\{[^}]*\})?/g, "/x"))),
];

async function runToken(trip: string) {
  const res = await h.call("POST", "/api/agent/runs", { trip }, { host: PORTAL, headers: { authorization: `Bearer ${AGENT_TOKEN}` } });
  expect(res.status).toBe(201);
  return (res.json as { token: string }).token;
}

describe("platform logs are for the operator only", () => {
  it("lists the log read routes it checks", () => {
    expect(LOG_READ_ROUTES).toContain("/api/triage/logs");
    expect(LOG_READ_ROUTES).toContain("/api/triage/logs/rollup");
    expect(LOG_READ_ROUTES).toContain("/api/admin/logs");
    expect(LOG_READ_ROUTES).toContain("/api/admin/logs/rollup");
  });

  it("refuses a run token for trip A on every log route with one exact status: 403 on a trip's host, 401 at the admin gate", async () => {
    const token = await runToken("trip-a");
    // What each route answers a trip-A run token, by host:
    //   /api/triage/logs*  trip A's host: 403 (operatorOnly: the token is valid there, but it is trip-scoped)
    //                      trip B's host: 403 (triageAuth: "This run token is for another trip")
    //                      the portal:    404 (no trip answers there, so no trip route is reached)
    //   /api/admin/logs*   any host:      401 (the admin gate takes only the admin token or a platform admin's session)
    const want = (path: string, host: string) => (path.startsWith("/api/admin/") ? 401 : host === PORTAL ? 404 : 403);
    const out: string[] = [];
    for (const path of LOG_READ_ROUTES)
      for (const host of [A, B, PORTAL]) {
        const res = await h.call("GET", path, undefined, { host, headers: { authorization: `Bearer ${token}` } });
        if (res.status !== want(path, host)) out.push(`${path} on ${host} → ${res.status}, want ${want(path, host)}`);
      }
    expect(out).toEqual([]);
  });

  it("refuses a signed-in member who is not a platform admin, and a signed-in nobody", async () => {
    for (const path of LOG_READ_ROUTES) {
      for (const as of ["blair@example.com", "mum@example.com"]) expect([401, 403], `${path} as ${as}`).toContain((await h.call("GET", path, undefined, { as })).status);
      expect([401, 403], `${path} anonymous`).toContain((await h.call("GET", path, undefined, { as: "nobody@example.com" })).status);
    }
  });

  it("lets the operator read them: the triage token, and a platform admin", async () => {
    for (const path of LOG_READ_ROUTES) {
      const viaToken = await h.call("GET", path.replace("/admin/", "/triage/"), undefined, { triage: true });
      expect(viaToken.status, `${path} via the triage token`).toBe(200);
      const admin = await h.call("GET", path.replace("/triage/", "/admin/"), undefined, { as: "alex@example.com" });
      expect(admin.status, `${path} as a platform admin`).toBe(200);
    }
    const lines = await h.call("GET", "/api/triage/logs", undefined, { triage: true });
    expect(Array.isArray(lines.json.lines)).toBe(true);
  });
});
