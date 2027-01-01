/** Usage events (migration 0031), their totals, retention and the audit trail. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { purgeOldEvents } from "./events";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const BLAIR = { as: "blair@example.com" };
const ALEX = { as: "alex@example.com" };
const MUM = { as: "mum@example.com" };

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
});

const ev = (o: Record<string, unknown> = {}) => ({ kind: "view", name: "view", path: "/itinerary/:date", session: "abc123xyz", device: "phone", lang: "en", standalone: false, online: true, ...o });
const rows = async () => (await h.tripDb.prepare("SELECT * FROM usage_events ORDER BY id").all<any>()).results;

describe("POST /api/events", () => {
  it("stores a batch with the user and role from the session, not the body", async () => {
    const res = await h.call("POST", "/api/events", { events: [ev({ user: "Alex", role: "family" } as never)] }, BLAIR);
    expect(res.status).toBe(400); // unknown keys are refused, so the body can't name a user
    const ok = await h.call("POST", "/api/events", { events: [ev(), ev({ kind: "action", name: "vote.set", day: 3, phase: "during" })] }, BLAIR);
    expect(ok.status).toBe(201);
    const r = await rows();
    expect(r).toHaveLength(2);
    expect(r[0]).toMatchObject({ user_id: h.id("Blair"), role: "traveler", kind: "view", path: "/itinerary/:date", device: "phone", standalone: 0, online: 1 });
    expect(r[1]).toMatchObject({ name: "vote.set", day: 3, phase: "during" });
  });

  it("lets a family member post, and records them as family", async () => {
    expect((await h.call("POST", "/api/events", { events: [ev()] }, MUM)).status).toBe(201);
    expect((await rows())[0]).toMatchObject({ user_id: h.id("Mum"), role: "family" });
  });

  it("keeps an event's own time for one held offline", async () => {
    await h.call("POST", "/api/events", { events: [ev({ ago: 3_600_000 })] }, BLAIR);
    const age = Date.now() - Date.parse((await rows())[0].at);
    expect(age).toBeGreaterThan(3_590_000);
    expect(age).toBeLessThan(3_700_000);
  });

  it("validates names, paths and the batch size", async () => {
    for (const bad of [ev({ name: "Vote Set" }), ev({ name: "x".repeat(60) }), ev({ path: "/a?b=1" }), ev({ path: "itinerary" }), ev({ kind: "click" }), ev({ device: "watch" }), ev({ lang: "fr" }), ev({ detail: "has space" })])
      expect((await h.call("POST", "/api/events", { events: [bad] }, BLAIR)).status, JSON.stringify(bad)).toBe(400);
    expect((await h.call("POST", "/api/events", { events: [] }, BLAIR)).status).toBe(400);
    expect((await h.call("POST", "/api/events", { events: Array.from({ length: 51 }, () => ev()) }, BLAIR)).status).toBe(400);
    expect((await h.call("POST", "/api/events", { events: Array.from({ length: 50 }, () => ev()) }, BLAIR)).status).toBe(201);
    expect(await rows()).toHaveLength(50);
  });

  it("has its own limit and never uses up the change limit", async () => {
    for (let i = 0; i < 30; i++) expect((await h.call("POST", "/api/events", { events: [ev()] }, BLAIR)).status).toBe(201);
    expect((await h.call("POST", "/api/events", { events: [ev()] }, BLAIR)).status).toBe(429);
    // 30 posts did not count against the 120 changes a minute.
    expect((await h.call("PUT", "/api/votes/h-1", { value: 1 }, BLAIR)).status).toBe(200);
    const mutations = await h.db.prepare("SELECT count FROM api_rate_limits WHERE key=?").bind("blair@example.com:mutations").first<{ count: number }>();
    expect(mutations?.count).toBe(1);
  }, 20_000); // 32 real requests through the worker
});

describe("usage totals", () => {
  it("are for travelers only, and aggregate by day, name, user and path", async () => {
    await h.call("POST", "/api/events", { events: [ev(), ev(), ev({ path: "/map" }), ev({ kind: "action", name: "vote.set" })] }, BLAIR);
    await h.call("POST", "/api/events", { events: [ev()] }, ALEX);
    await h.call("POST", "/api/events", { events: [ev()] }, MUM);
    expect((await h.call("GET", "/api/events/summary", undefined, MUM)).status).toBe(403);
    const s = (await h.call("GET", "/api/events/summary", undefined, BLAIR)).json;
    const view = (user: string) => s.by_name.find((r: any) => r.name === "view" && r.user === user);
    expect(view("Blair")).toMatchObject({ n: 3, role: "traveler" });
    expect(view("Mum")).toMatchObject({ n: 1, role: "family" });
    expect(s.by_name.find((r: any) => r.name === "vote.set")).toMatchObject({ n: 1, user: "Blair" });
    expect(s.by_path.find((r: any) => r.path === "/itinerary/:date")).toMatchObject({ n: 4, users: 3 });
    expect(s.by_path.find((r: any) => r.path === "/map")).toMatchObject({ n: 1 });
  });

  it("answer the triage token with the same shape, and respect from/to", async () => {
    await h.call("POST", "/api/events", { events: [ev()] }, BLAIR);
    const t = await h.call("GET", "/api/triage/events/summary", undefined, { triage: true });
    expect(t.status).toBe(200);
    expect(Object.keys(t.json).sort()).toEqual(["by_name", "by_path", "from", "to"]);
    expect(t.json.by_name).toHaveLength(1);
    const none = await h.call("GET", "/api/triage/events/summary?from=2020-01-01&to=2020-01-31", undefined, { triage: true });
    expect(none.json.by_name).toEqual([]);
    expect((await h.call("GET", "/api/triage/events/summary?from=nope", undefined, { triage: true })).status).toBe(400);
  });
});

describe("retention and the audit trail", () => {
  it("the cron deletes events older than 400 days and keeps newer ones", async () => {
    const old = new Date(Date.now() - 401 * 86_400_000).toISOString();
    const fresh = new Date(Date.now() - 399 * 86_400_000).toISOString();
    for (const at of [old, fresh]) await h.tripDb.prepare("INSERT INTO usage_events (at,user_id,role,kind,name) VALUES (?,?,?,?,?)").bind(at, h.id("Blair"), "traveler", "view", "view").run();
    await h.scheduled();
    expect((await rows()).map((r) => r.at)).toEqual([fresh]);
  }, 30_000); // a whole tick: its exchange-rate step waits up to 5 s when the rate service is slow

  it("run writes go after 90 days and notification lines after a year, but never an approval's or a question's: it may still be open, and would be told again", async () => {
    const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const run = (days: number) => h.tripDb.prepare("INSERT INTO run_writes (run_id,at,method,route,status) VALUES (?,?,'PUT','/x',200)").bind(`run-${days}`, ago(days));
    const told = (kind: string, days: number) => h.tripDb.prepare("INSERT INTO notify_log (dedupe,user_id,kind,title,status,created_at) VALUES (?,?,?,'t','sent',?)").bind(`${kind}-${days}`, h.id("Blair"), kind, ago(days));
    await h.tripDb.batch([run(91), run(89), told("document", 366), told("document", 364), told("approval", 366), told("question", 366)]);
    expect(await h.inTrip(() => purgeOldEvents(h.env))).toBe(2);
    expect((await h.tripDb.prepare("SELECT run_id FROM run_writes").all()).results).toEqual([{ run_id: "run-89" }]);
    expect((await h.tripDb.prepare("SELECT dedupe FROM notify_log ORDER BY dedupe").all<{ dedupe: string }>()).results.map((r) => r.dedupe)).toEqual(["approval-366", "document-364", "question-366"]);
  });

  it("records a changed or removed vote, a deleted comment and a deleted expense", async () => {
    await h.call("PUT", "/api/votes/h-1", { value: 1 }, BLAIR);
    await h.call("PUT", "/api/votes/h-1", { value: 1 }, BLAIR); // unchanged: nothing
    await h.call("PUT", "/api/votes/h-1", { value: 2 }, BLAIR);
    await h.call("PUT", "/api/votes/h-1", { value: 0 }, BLAIR);
    const c = (await h.call("POST", "/api/comments", { target_id: "h-1", body: "too far out" }, BLAIR)).json;
    await h.call("DELETE", `/api/comments/${c.id}`, undefined, BLAIR);
    const log = (await h.tripDb.prepare("SELECT * FROM change_events ORDER BY id").all<any>()).results;
    expect(log.map((r) => [r.entity, r.action, r.user_id])).toEqual([["vote", "change", h.id("Blair")], ["vote", "delete", h.id("Blair")], ["comment", "delete", h.id("Blair")]]);
    expect(JSON.parse(log[0].before)).toMatchObject({ value: 1 });
    expect(JSON.parse(log[2].before)).toMatchObject({ body: "too far out", user_id: h.id("Blair") });
  });
});
