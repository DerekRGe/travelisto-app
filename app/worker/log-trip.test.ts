/**
 * H.12 (audit A2, completed): a log line and a roll-up row know their trip. `trip_id` is taken from the trip the request, tick or
 * email runs for (worker/trip-context.ts), never from a body or a header, and is absent on a platform line (the portal host, the
 * tick's own steps). Every read returns it, can filter by it, and stays operator-only (a run token is refused, as in log-routes.test.ts).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readTripSettings } from "../scripts/content-root";
import { flushRollup, log, newScope, persistScope, runScope } from "./log";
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

const bad = { authorization: "Bearer wrong" };
/** One warn line per trip (a refused token), a phone's line on A, health checks (buffered counts), and one platform line. */
async function seed() {
  await h.call("GET", "/api/triage/pending", undefined, { host: A, headers: bad });
  await h.call("GET", "/api/triage/pending", undefined, { host: B, headers: bad });
  await h.call("GET", "/api/triage/pending", undefined, { host: B, headers: bad });
  const phone = { lines: [{ event: "client.write_refused", level: "warn", fields: { kind: "journal", status: 422 } }] };
  expect((await h.call("POST", "/api/logs", phone, { host: A, as: "blair@example.com" })).status).toBe(201);
  for (const host of [A, B, B]) await h.call("GET", "/api/health", undefined, { host });
  await flushRollup(h.db, true);
  const scope = newScope("cron");
  await runScope(scope, async () => log.warn("cron.trip_failed"));
  await persistScope(h.db, scope);
}
const triage = (path: string) => h.call("GET", path, undefined, { triage: true });
type L = { event: string; trip_id: string | null };
type R = { event: string; route: string; trip_id: string | null; n: number };

describe("logs know their trip", () => {
  it("stores and returns the trip of every durable line, and filters by it", async () => {
    await seed();
    const all = (await triage("/api/triage/logs?limit=500")).json.lines as L[];
    const of = (t: string | null) => all.filter((l) => l.trip_id === t).map((l) => l.event).sort();
    expect(of("trip-a")).toEqual(["api.request", "client.write_refused"]);
    expect(of("trip-b")).toEqual(["api.request", "api.request"]);
    expect(of(null)).toEqual(["cron.trip_failed"]);
    expect(all).toHaveLength(5);
    const onlyB = (await triage("/api/triage/logs?trip=trip-b")).json.lines as L[];
    expect(onlyB.map((l) => l.trip_id)).toEqual(["trip-b", "trip-b"]);
    const platform = (await triage("/api/triage/logs?platform=1")).json.lines as L[];
    expect(platform.map((l) => l.event)).toEqual(["cron.trip_failed"]);
    expect(platform[0].trip_id).toBeNull();
    expect((await triage("/api/triage/logs?trip=Not%20A%20Trip!")).status).toBe(400);
    expect(((await h.call("GET", "/api/admin/logs?trip=trip-a", undefined, { as: "alex@example.com" })).json.lines as L[]).map((l) => l.trip_id)).toEqual(["trip-a", "trip-a"]);
  });

  it("rolls counts up per trip, in the buffer and in storage, and filters by trip", async () => {
    await seed();
    const rows = (await triage("/api/triage/logs/rollup?sum=1")).json.rows as R[];
    const health = (t: string | null) => rows.find((r) => r.route === "/api/health" && r.trip_id === t)?.n;
    expect([health("trip-a"), health("trip-b")]).toEqual([1, 2]);
    expect(rows.find((r) => r.event === "cron.trip_failed")?.trip_id).toBeNull();
    const b = (await triage("/api/triage/logs/rollup?sum=1&trip=trip-b")).json.rows as R[];
    expect(b.length).toBeGreaterThan(0);
    expect(new Set(b.map((r) => r.trip_id))).toEqual(new Set(["trip-b"]));
    const p = (await triage("/api/triage/logs/rollup?sum=1&platform=1")).json.rows as R[];
    expect(new Set(p.map((r) => r.trip_id))).toEqual(new Set([null]));
    const adm = (await h.call("GET", "/api/admin/logs/rollup?sum=1&trip=trip-a", undefined, { as: "alex@example.com" })).json.rows as R[];
    expect(new Set(adm.map((r) => r.trip_id))).toEqual(new Set(["trip-a"]));
  });

  it("never takes the trip from the request: another trip's id in a header or query changes nothing", async () => {
    await h.call("POST", "/api/logs", { lines: [{ event: "client.write_refused", level: "warn", fields: { kind: "journal", status: 422 } }] }, { host: A, as: "blair@example.com", headers: { "x-trip-id": "trip-b" } });
    await h.call("POST", "/api/logs?trip=trip-b&trip_id=trip-b", { lines: [{ event: "client.write_refused", level: "warn", fields: { kind: "journal", status: 422 } }] }, { host: A, as: "blair@example.com" });
    const lines = (await triage("/api/triage/logs?event=client.write_refused")).json.lines as L[];
    expect(lines.map((l) => l.trip_id)).toEqual(["trip-a", "trip-a"]);
  });

  it("refuses a run token for either trip on the filtered reads", async () => {
    const res = await h.call("POST", "/api/agent/runs", { trip: "trip-a" }, { host: PORTAL, headers: { authorization: `Bearer ${AGENT_TOKEN}` } });
    const token = (res.json as { token: string }).token;
    for (const path of ["/api/triage/logs?trip=trip-a", "/api/triage/logs?trip=trip-b", "/api/triage/logs/rollup?trip=trip-a", "/api/triage/logs?platform=1"])
      for (const host of [A, B])
        expect((await h.call("GET", path, undefined, { host, headers: { authorization: `Bearer ${token}` } })).status, `${path} on ${host}`).toBe(403);
  });
});
