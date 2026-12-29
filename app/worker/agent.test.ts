/**
 * Roadmap 5.0, the agent's way in: the routine claims ONE trip at a time and gets a run token for that trip alone. Done when a run
 * token for one trip is refused on another trip's every triage route: the routes are read from the trip app itself, so a triage
 * route added later is covered without editing this test.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_ROOT, readTripSettings } from "../scripts/content-root";
import { readPlanFolder } from "../scripts/plan-folder";
import { ART_LIMITS } from "../src/shared/theme-art";
import { ownArtLook } from "../src/test/own-art-look";
import { app } from "./api-apps";
import { SENDER_UNCONFIRMED_MARK } from "./email-auth";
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

const bearer = (token: string) => ({ headers: { authorization: `Bearer ${token}` } });
const agent = (method: string, path: string, body?: unknown) => h.call(method, path, body, { host: PORTAL, ...bearer(AGENT_TOKEN) });
async function claim(trip: string) {
  const res = await agent("POST", "/api/agent/runs", { trip });
  expect(res.status).toBe(201);
  return res.json as { run: string; token: string; expires_at: string; trip: { id: string; hostname: string }; api: string };
}

/** Every triage route of the trip app, once per method and path, with each parameter filled in. */
const TRIAGE_ROUTES = [
  ...new Set(
    app.routes
      .filter((r) => r.method !== "ALL" && r.path.startsWith("/api/triage/"))
      .map((r) => `${r.method} ${r.path.replace(/\/:[A-Za-z_]+(\{[^}]*\})?/g, "/x")}`),
  ),
].map((s) => s.split(" ") as [string, string]);

describe("a run token reaches one trip only", () => {
  it("lists the routes it checks (sanity: the trip app has dozens of triage routes)", () => {
    expect(TRIAGE_ROUTES.length).toBeGreaterThan(30);
    expect(TRIAGE_ROUTES).toContainEqual(["GET", "/api/triage/context"]);
    expect(TRIAGE_ROUTES).toContainEqual(["PUT", "/api/triage/plan/items/x"]);
  });

  it("is refused on EVERY triage route of another trip, and nothing is written there", async () => {
    const { token } = await claim("trip-a");
    const refused: string[] = [];
    for (const [method, path] of TRIAGE_ROUTES) {
      const res = await h.call(method, path, method === "GET" ? undefined : {}, { host: B, ...bearer(token) });
      if (res.status !== 403) refused.push(`${method} ${path} → ${res.status}`);
    }
    expect(refused).toEqual([]);
    expect((await h.tripDbFor("trip-b").prepare("SELECT COUNT(*) AS n FROM run_writes").first<{ n: number }>())?.n).toBe(0);
  });

  it("works on its own trip, and the run's writes carry its id", async () => {
    const { run, token } = await claim("trip-a");
    const ctx = await h.call("GET", "/api/triage/context", undefined, { host: A, ...bearer(token) });
    expect(ctx.status).toBe(200);
    expect(ctx.json.trip).toEqual({ id: "trip-a", hostname: A });
    expect(ctx.json.run).toBe(run);
    expect(ctx.json.settings.name).toBe("Alpha Trip");
    expect(ctx.json.roster.length).toBeGreaterThan(0);
    expect(Object.keys(ctx.json.roster[0]).sort()).toEqual(["id", "name", "role"]);
    expect(ctx.json).toHaveProperty("group_rules.proposal_rule");
    expect(ctx.json).toHaveProperty("stop_outcomes");
    expect(ctx.json).toHaveProperty("look");
    expect(ctx.json).toHaveProperty("profile", null);
    expect(ctx.json).toHaveProperty("resources", []);
    expect(["planning", "final-week", "trip", "after"]).toContain(ctx.json.phase);

    // The plan refuses this write (no such kind); it is still recorded with its run and its status.
    const put = await h.call("PUT", "/api/triage/plan/items/run-test-place", { kind: "place", data: { id: "run-test-place", name_en: "Somewhere" } }, { host: A, ...bearer(token) });
    expect(put.status).toBe(400);
    const rows = (await h.tripDbFor("trip-a").prepare("SELECT run_id, method, route, status FROM run_writes").all()).results;
    expect(rows).toEqual([{ run_id: run, method: "PUT", route: "/api/triage/plan/items/run-test-place", status: put.status }]);
  });

  it("records a video service's credits in the run's own trip", async () => {
    const { run, token } = await claim("trip-a");
    const post = (body: unknown) => h.call("POST", "/api/triage/video-credits", body, { host: A, ...bearer(token) });
    expect((await post({ service: "scrapecreators", credits: 1, backlog_id: "bl-x" })).status).toBe(201);
    expect((await post({ service: "supadata", credits: 4 })).status).toBe(201);
    expect((await post({ service: "other", credits: 1 })).status).toBe(400);
    const totals = await h.call("GET", "/api/triage/video-credits", undefined, { host: A, ...bearer(token) });
    expect(totals.json.totals).toEqual([
      { service: "scrapecreators", credits: 1, spends: 1 },
      { service: "supadata", credits: 4, spends: 1 },
    ]);
    expect((await h.tripDbFor("trip-a").prepare("SELECT run_id FROM video_credits LIMIT 1").first<{ run_id: string }>())?.run_id).toBe(run);
    expect((await h.tripDbFor("trip-b").prepare("SELECT COUNT(*) AS n FROM video_credits").first<{ n: number }>())?.n).toBe(0);
  });

  it("is refused once released, once expired, and by the platform token's own trip calls", async () => {
    const { run, token } = await claim("trip-a");
    // Another run cannot claim a trip that is held.
    expect((await agent("POST", "/api/agent/runs", { trip: "trip-a" })).status).toBe(409);
    // A run token cannot release a different run.
    expect((await h.call("POST", "/api/triage/unlock", { run: "someone-else" }, { host: A, ...bearer(token) })).status).toBe(403);
    // Releasing ends it.
    expect((await h.call("POST", "/api/triage/unlock", { run }, { host: A, ...bearer(token) })).json.ok).toBe(true);
    expect((await h.call("GET", "/api/triage/context", undefined, { host: A, ...bearer(token) })).status).toBe(401);
    expect((await h.db.prepare("SELECT released_at FROM agent_runs WHERE id=?").bind(run).first<{ released_at: string | null }>())?.released_at).toBeTruthy();

    // Expired.
    const second = await claim("trip-a");
    await h.db.prepare("UPDATE agent_runs SET expires_at='2000-01-01T00:00:00.000Z' WHERE id=?").bind(second.run).run();
    expect((await h.call("GET", "/api/triage/context", undefined, { host: A, ...bearer(second.token) })).status).toBe(401);
    expect((await agent("POST", `/api/agent/runs/${second.run}/release`, {})).json.ok).toBe(true);

    // The platform token reaches no trip, and a run token is not the platform token.
    expect((await h.call("GET", "/api/triage/context", undefined, { host: A, ...bearer(AGENT_TOKEN) })).status).toBe(401);
    expect((await h.call("GET", "/api/agent/queue", undefined, { host: PORTAL, ...bearer(second.token) })).status).toBe(401);
    // The agent routes exist on the portal host only.
    expect((await h.call("GET", "/api/agent/queue", undefined, { host: A, ...bearer(AGENT_TOKEN) })).status).toBe(404);
  });

  it("is refused when its run no longer holds the trip's lock", async () => {
    const { run, token } = await claim("trip-a");
    // The operator's token releases the lock from the laptop: the run's token dies with it.
    await h.call("POST", "/api/triage/unlock", { run }, { host: A, triage: true });
    expect((await h.call("GET", "/api/triage/context", undefined, { host: A, ...bearer(token) })).status).toBe(401);
  });
});

describe("a failed claim leaves the trip claimable (H.11, A12: the agent-claim half; the resource-upload half is H.6)", () => {
  it("lets go of its own lock when the run row cannot be written, so the next claim succeeds at once", async () => {
    h.failD1(/INSERT INTO agent_runs/);
    const failed = await agent("POST", "/api/agent/runs", { trip: "trip-a" });
    expect(failed.status).toBe(503);
    expect(failed.json.token).toBeUndefined();
    expect(await h.db.prepare("SELECT COUNT(*) AS n FROM agent_runs").first<{ n: number }>()).toEqual({ n: 0 });
    // Not 409 "another run holds this trip": the claim that failed took nothing with it.
    const again = await claim("trip-a");
    expect((await h.call("GET", "/api/triage/context", undefined, { host: A, ...bearer(again.token) })).status).toBe(200);
  });

  it("never releases another run's lock: X's claim fails after its lock went stale and Y took the trip over, and Y keeps it", async () => {
    // X takes trip-a's lock, then stops just before writing its run row.
    const held = h.hold(/INSERT INTO agent_runs/);
    const x = agent("POST", "/api/agent/runs", { trip: "trip-a" });
    await held.reached;
    // X's lock goes stale the way acquireLock judges it (its start more than an hour ago), so Y may take the trip over.
    await h.tripDbFor("trip-a").prepare("UPDATE meta SET value=json_set(value,'$.at','2000-01-01T00:00:00.000Z') WHERE key='triage_lock'").run();
    const y = await claim("trip-a");
    // X goes on and fails after its row is written: its failure path lets go of the lock by ITS run id.
    h.failD1(/INSERT INTO platform_meta/);
    held.release();
    expect((await x).status).toBe(503);
    // Y still holds trip-a, and its token still works.
    const lock = await h.tripDbFor("trip-a").prepare("SELECT value FROM meta WHERE key='triage_lock'").first<{ value: string }>();
    expect(JSON.parse(lock?.value ?? "{}").run).toBe(y.run);
    expect((await h.call("GET", "/api/triage/context", undefined, { host: A, ...bearer(y.token) })).status).toBe(200);
    expect((await agent("POST", "/api/agent/runs", { trip: "trip-a" })).status).toBe(409);
  });
});

describe("the work queue", () => {
  it("lists the trips with waiting work, with counts and no content; claiming is one trip at a time", async () => {
    for (const host of [A, B]) {
      const res = await h.call("POST", "/api/backlog", { type: "idea", title: "A secret idea title", body: "private words" }, { host, as: "blair@example.com" });
      expect(res.status).toBeLessThan(300);
    }
    const q = await agent("GET", "/api/agent/queue");
    expect(q.status).toBe(200);
    expect(q.text).not.toContain("secret");
    expect(q.text).not.toContain("private words");
    const byTrip = Object.fromEntries((q.json.trips as { trip: string; counts: { ideas: number } }[]).map((t) => [t.trip, t]));
    expect(byTrip["trip-a"].counts.ideas).toBe(1);
    expect(byTrip["trip-b"].counts.ideas).toBe(1);

    const a = await claim("trip-a");
    const queued = (await agent("GET", "/api/agent/queue")).json.trips as { trip: string; locked: boolean }[];
    expect(queued.find((t) => t.trip === "trip-a")?.locked).toBe(true);
    expect(queued.find((t) => t.trip === "trip-b")?.locked).toBe(false);
    const b = await claim("trip-b");
    expect(a.token).not.toBe(b.token);
    // Each run sees its own trip's idea only.
    const pa = await h.call("GET", "/api/triage/pending", undefined, { host: A, ...bearer(a.token) });
    const pb = await h.call("GET", "/api/triage/pending", undefined, { host: B, ...bearer(b.token) });
    expect(pa.json.backlog).toHaveLength(1);
    expect(pb.json.backlog).toHaveLength(1);
    expect(pa.json.backlog[0].id).not.toBe(pb.json.backlog[0].id);
  });

  it("an email whose sender is unconfirmed waits for the owner: it does not keep the trip in the queue", async () => {
    const add = (id: string, body: string) =>
      h.tripDbFor("trip-a").prepare("INSERT INTO inbound_emails (id,user_id,subject,body,attachments,received_at) VALUES (?,?,'A booking',?,'[]','2026-11-01T00:00:00.000Z')").bind(id, h.id("Blair"), body).run();
    const waiting = async () => ((await agent("GET", "/api/agent/queue")).json.trips as { trip: string; counts: { emails: number }; oldest_at: string | null }[]).find((t) => t.trip === "trip-a");
    await add("em-flagged", `${SENDER_UNCONFIRMED_MARK} The owner confirms it.\n\nRef ABC`);
    expect(await waiting()).toBeUndefined();
    // A run that is there anyway still sees it, to list it for the owner.
    const { token } = await claim("trip-a");
    expect((await h.call("GET", "/api/triage/pending", undefined, { host: A, ...bearer(token) })).json.emails).toHaveLength(1);
    await add("em-plain", "Ref DEF");
    expect((await waiting())?.counts.emails).toBe(1);
  });

  it("a person's publish puts the trip in the queue to be translated; a translated version leaves it", async () => {
    await h.addTrip("trip-a", A, { ...readTripSettings(), name: "Alpha Trip", languages: ["en", "es-MX"] });
    expect((await h.call("PUT", "/api/plan/source", readPlanFolder(FIXTURE_ROOT), { host: A, as: "alex@example.com" })).status).toBe(200);
    const pub = await h.call("POST", "/api/plan/publish", {}, { host: A, as: "alex@example.com" });
    expect(pub.status).toBe(200);
    const dirty = await h.tripDbFor("trip-a").prepare("SELECT value FROM meta WHERE key='triage_dirty_at'").first<{ value: string }>();
    expect(dirty?.value).toBeTruthy();
    const row = ((await agent("GET", "/api/agent/queue")).json.trips as { trip: string; counts: { translations: number } }[]).find((t) => t.trip === "trip-a");
    expect(row?.counts.translations).toBe(1);
    // The run stores each translated file of the version: then nothing is waiting.
    const { token } = await claim("trip-a");
    for (const name of ["content", "pages", "private", "family"]) {
      const english = await h.call("GET", `/api/triage/plan/published/files/${name}`, undefined, { host: A, ...bearer(token) });
      expect(english.status).toBe(200);
      const put = await h.call("PUT", `/api/triage/plan/published/${pub.json.version}/lang/es-MX/${name}`, english.json, { host: A, ...bearer(token) });
      expect(put.status).toBeLessThan(300);
    }
    const after = ((await agent("GET", "/api/agent/queue")).json.trips as { trip: string; counts: { translations: number } }[]).find((t) => t.trip === "trip-a");
    expect(after?.counts.translations ?? 0).toBe(0);
  });

  it("refuses without the platform token, and when the agent token is not set", async () => {
    expect((await h.call("GET", "/api/agent/queue", undefined, { host: PORTAL })).status).toBe(401);
    expect((await h.call("GET", "/api/agent/queue", undefined, { host: PORTAL, triage: true })).status).toBe(401);
    h.env.AGENT_TOKEN = undefined;
    expect((await agent("GET", "/api/agent/queue")).status).toBe(401);
  });

  it("a trip made with the setup form waits for its kickoff until a run marks each stage", async () => {
    await h.tripDbFor("trip-b").prepare("INSERT INTO meta (key,value,updated_at) VALUES ('setup','{}','t') ON CONFLICT(key) DO UPDATE SET value=excluded.value").run();
    const kickoff = async () => ((await agent("GET", "/api/agent/queue")).json.trips as { trip: string; counts: { kickoff: number } }[]).find((t) => t.trip === "trip-b")?.counts.kickoff ?? 0;
    expect(await kickoff()).toBe(1);
    const { token } = await claim("trip-b");
    const mark = (stage: string) => h.call("POST", "/api/triage/kickoff", { stage }, { host: B, ...bearer(token) });
    expect((await mark("research")).json).toEqual({ ok: true, stage: "research", done: false });
    expect(await kickoff()).toBe(0); // waiting for the owner to choose a route
    expect((await h.call("GET", "/api/triage/context", undefined, { host: B, ...bearer(token) })).json.kickoff).toBe("research");
    expect((await mark("draft")).json.done).toBe(true);
    expect(await kickoff()).toBe(0);
    expect((await mark("other")).status).toBe(400);
  });

  it("lists the looks a run may suggest from, and checks a look without setting it", async () => {
    const { token } = await claim("trip-a");
    const t = await h.call("GET", "/api/triage/themes", undefined, { host: A, ...bearer(token) });
    expect(t.status).toBe(200);
    expect(t.json.looks.length).toBeGreaterThan(0);
    expect(t.json.fonts.length).toBeGreaterThan(0);
    const good = t.json.looks[0].theme;
    const check = (body: unknown) => h.call("POST", "/api/triage/themes/check", body, { host: A, ...bearer(token) });
    expect((await check(good)).json.ok).toBe(true);
    const unreadable = { ...good, light: { ...good.light, ink: good.light.paper } };
    const bad = await check(unreadable);
    expect(bad.json.ok).toBe(false);
    expect(bad.json.problems.length).toBeGreaterThan(0);
    // The trip's own look is unchanged: only its owner sets it.
    expect((await h.call("GET", "/api/triage/themes", undefined, { host: A, ...bearer(token) })).json.current).toEqual(t.json.current);
    // A look's own art (roadmap 5.17): the format and its limits are described, a look with art passes, and anything but path data does not.
    expect(t.json.backdrops).toContain("own");
    expect(t.json.heroes).toContain("own");
    expect(t.json.art.limits).toEqual(ART_LIMITS);
    expect(t.json.art.pathData).toMatch(/path data only/i);
    expect((await check(ownArtLook())).json).toEqual({ ok: true, theme: ownArtLook() });
    const smuggled = ownArtLook();
    smuggled.art!.hero!.mark[1] = { d: 'M0 0"/><script>', paint: "glyph-fill" };
    const refused = await check(smuggled);
    expect(refused.json.ok).toBe(false);
    expect(refused.json.problems.join()).toMatch(/art\.hero\.mark\.1/);
  });

  it("does not claim a trip that does not exist", async () => {
    expect((await agent("POST", "/api/agent/runs", { trip: "no-such-trip" })).status).toBe(404);
  });
});

describe("one fire for all trips", () => {
  it("wakes the routine once when two trips are due, naming neither", async () => {
    const old = new Date(Date.now() - 30 * 60_000).toISOString();
    for (const id of ["trip-a", "trip-b"]) {
      await h.tripDbFor(id).prepare("DELETE FROM meta WHERE key IN ('triage_synced_through','triage_lock')").run();
      await h.tripDbFor(id).prepare("INSERT INTO meta (key,value,updated_at) VALUES ('triage_dirty_at',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(old, old).run();
    }
    await h.db.prepare("DELETE FROM platform_meta").run();
    Object.assign(h.env, { ROUTINE_FIRE_URL: "https://routine.test/fire", ROUTINE_FIRE_TOKEN: "t" });
    const fired: string[] = [];
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.startsWith("https://routine.test/")) fired.push(String(init?.body));
      return new Response("{}", { status: url.startsWith("https://routine.test/") ? 200 : 503 });
    });
    try {
      await h.scheduled();
      expect(fired).toHaveLength(1);
      expect(fired[0]).not.toMatch(/trip-a|trip-b|Alpha|Beta/);
      // Woken a moment ago: the next tick waits instead of waking it again.
      await h.scheduled();
      expect(fired).toHaveLength(1);
    } finally {
      spy.mockRestore();
      Object.assign(h.env, { ROUTINE_FIRE_URL: undefined, ROUTINE_FIRE_TOKEN: undefined });
    }
  });
});
