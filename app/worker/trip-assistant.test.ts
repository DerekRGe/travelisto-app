/**
 * Roadmap G.11: a trip's owner turns the assistant on or off for their own trip. Two trips on one copy, one on (the fixture trip)
 * and one off ("beta"): only the first is woken, queued and claimable; only its owner changes the choice; and a copy with no
 * assistant has no such setting.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GALLERY } from "../src/shared/theme-presets";
import { fixtureSettings } from "../src/test/trip-settings";
import { nudge, type AlarmStore, wakeCheck } from "./routine-waker";
import { createHarness, type Harness } from "./test-harness";
import { QUIET_MS } from "./triage";
import { hostnameAttacher, useHostnameAttacher } from "./trip-address";
import { clearTripCache } from "./trips";

const PORTAL = "portal.test";
const BETA = "beta.test";
const AGENT_TOKEN = "test-agent-token";
const OWNER = { as: "alex@example.com" };
const BETA_OWNER = { as: "alex@example.com", host: BETA };

let h: Harness;
let alarm: number | null;
let nudges: number;
const store: AlarmStore = { getAlarm: async () => alarm, setAlarm: async (at) => void (alarm = at) };
const waker = { idFromName: (n: string) => n, get: () => ({ nudge: () => (nudges++, nudge(store)) }) };
const fires = () => vi.mocked(globalThis.fetch).mock.calls.filter(([u]) => String(u) === "https://routine.test/fire").length;

beforeAll(async () => {
  h = await createHarness();
  Object.assign(h.env, { ROUTINE_FIRE_URL: "https://routine.test/fire", ROUTINE_FIRE_TOKEN: "t", ROUTINE_WAKER: waker, AGENT_TOKEN, PORTAL_HOST: PORTAL });
}, 60_000);
afterAll(() => h.dispose());

/** The switch `trip-assistant-choice` turned on early for one trip, as a platform admin does. */
const release = (trip: string) =>
  h.db.prepare("INSERT OR IGNORE INTO trip_switches (trip_id,name,turned_on_at,turned_on_by) VALUES (?,'trip-assistant-choice','2026-12-30T00:00:00Z','seed-alex')").bind(trip).run();
const choose = (assistantOff: boolean, opts: { as: string; host?: string } = BETA_OWNER) => h.call("PATCH", "/api/trip/settings", { assistantOff }, opts);
const stored = async (id = "beta") => JSON.parse((await h.db.prepare("SELECT settings FROM trips WHERE id=?").bind(id).first<{ settings: string }>())!.settings) as { assistantOff?: boolean };

beforeEach(async () => {
  await h.reset();
  alarm = null;
  nudges = 0;
  h.env.ASSISTANT = undefined;
  delete h.env.DEV_PANEL;
  vi.restoreAllMocks();
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
  await h.db.prepare("DELETE FROM platform_meta").run();
  await h.db.prepare("DELETE FROM agent_runs").run();
  await h.db.prepare("DELETE FROM trip_switches").run();
  await h.db.prepare("DELETE FROM trips WHERE id<>'fixture'").run();
  await h.addTrip("beta", BETA, fixtureSettings());
  clearTripCache();
  await release("beta");
  expect((await choose(true)).status).toBe(200);
  nudges = 0;
  alarm = null;
});

const agent = (method: string, path: string, body?: unknown) => h.call(method, path, body, { host: PORTAL, headers: { authorization: `Bearer ${AGENT_TOKEN}` } });
const queued = async () => ((await agent("GET", "/api/agent/queue")).json.trips as { trip: string }[]).map((t) => t.trip).sort();
const claim = (trip: string) => agent("POST", "/api/agent/runs", { trip });
const idea = (host?: string) => h.call("POST", "/api/backlog", { type: "idea", title: "Night market" }, { host });
/** Both trips' waiting work made old enough to be due now. */
const age = async () => {
  for (const db of [h.tripDb, h.tripDbFor("beta")]) await db.prepare("UPDATE meta SET value=? WHERE key='triage_dirty_at'").bind(new Date(Date.now() - 2 * QUIET_MS).toISOString()).run();
};

describe("two trips on one copy, the assistant on for one and off for the other", () => {
  it("says so in each trip's state, and that the host has an assistant to choose", async () => {
    await h.tripDbFor("beta").prepare("INSERT INTO meta (key,value,updated_at) VALUES ('setup','{}','t')").run();
    await h.tripDb.prepare("INSERT INTO meta (key,value,updated_at) VALUES ('setup','{}','t')").run();
    const on = (await h.call("GET", "/api/state")).json.triage;
    const off = (await h.call("GET", "/api/state", undefined, BETA_OWNER)).json.triage;
    expect(on).toMatchObject({ by_hand: false, enabled: true, kickoff_waiting: true, assistant: "claude", assistant_offered: true });
    expect(off).toMatchObject({ by_hand: true, enabled: false, scheduled: false, kickoff_waiting: false, assistant_offered: true });
    expect(off.assistant).toBeUndefined();
  });

  it("wakes the routine for a write on the first only, from the write, the waker and the timer", async () => {
    expect((await idea(BETA)).status).toBe(201);
    expect(nudges).toBe(0);
    await age();
    expect((await wakeCheck(h.env)).result).toBe("idle");
    await h.scheduled();
    expect(fires()).toBe(0);
    expect((await idea()).status).toBe(201);
    expect(nudges).toBe(1);
    await age();
    expect((await wakeCheck(h.env)).result).toBe("fired");
    expect(fires()).toBe(1);
  });

  it("lists the first only in the work queue, and refuses a claim of the other", async () => {
    await idea();
    await idea(BETA);
    expect(await queued()).toEqual(["fixture"]);
    const refused = await claim("beta");
    expect(refused.status).toBe(409);
    expect(refused.json.error).toContain("turned it off");
    // No lock was taken on the way.
    expect(await h.tripDbFor("beta").prepare("SELECT value FROM meta WHERE key='triage_lock'").first()).toBeNull();
    expect((await claim("fixture")).status).toBe(201);
  });

  it("picks up what still waits once it is turned back on", async () => {
    await idea(BETA);
    await age();
    await h.scheduled();
    expect(fires()).toBe(0);
    expect((await choose(false)).status).toBe(200);
    expect(await stored()).not.toHaveProperty("assistantOff");
    expect(await queued()).toEqual(["beta"]);
    await h.scheduled();
    expect(fires()).toBe(1);
    expect((await claim("beta")).status).toBe(201);
  });

  it("lets a run that already holds the trip finish its hour", async () => {
    await choose(false);
    const run = await claim("beta");
    expect(run.status).toBe(201);
    await choose(true);
    const ctx = await h.call("GET", "/api/triage/context", undefined, { host: BETA, headers: { authorization: `Bearer ${run.json.token}` } });
    expect(ctx.status).toBe(200);
  });

  it("lets the other's owner finish a forwarded email by hand, and it stays marked so when the assistant is turned back on", async () => {
    for (const db of [h.tripDb, h.tripDbFor("beta")])
      await db.prepare("INSERT INTO inbound_emails (id,user_id,subject,body,attachments,received_at) VALUES ('em-1','seed-blair','Your stay','x','[]','2026-12-20T09:00:00Z')").run();
    expect((await h.call("POST", "/api/emails/em-1/done", undefined, OWNER)).status).toBe(409);
    expect((await h.call("POST", "/api/emails/em-1/done", undefined, BETA_OWNER)).status).toBe(200);
    await choose(false);
    expect((await h.call("GET", "/api/state", undefined, BETA_OWNER)).json.emails).toMatchObject([{ id: "em-1", result: null, finished_by_hand: 1 }]);
    expect((await h.call("GET", "/api/state")).json.emails).toMatchObject([{ id: "em-1", synced_at: null, finished_by_hand: null }]);
  });
});

describe("who may change it", () => {
  it.each([
    ["a traveler", "blair@example.com"],
    ["a follower", "mum@example.com"],
  ])("refuses %s, and the stored choice stands", async (_who, as) => {
    expect((await choose(false, { as, host: BETA })).status).toBe(403);
    expect((await stored()).assistantOff).toBe(true);
  });

  it("refuses the platform admin's route, on and off alike", async () => {
    for (const assistantOff of [false, true]) {
      const r = await h.call("PATCH", "/api/admin/trips/beta/settings", { assistantOff }, { ...OWNER, host: PORTAL });
      expect(r.status).toBe(403);
      expect(r.json.code).toBe("owner_only");
    }
    expect((await stored()).assistantOff).toBe(true);
  });

  it("refuses the change while the feature switch is off for the trip, and still honours what is stored", async () => {
    await h.db.prepare("DELETE FROM trip_switches").run();
    const r = await choose(false);
    expect(r.status).toBe(409);
    expect(r.json.code).toBe("assistant_unavailable");
    expect((await stored()).assistantOff).toBe(true);
    await idea(BETA);
    expect(await queued()).toEqual([]);
    expect((await claim("beta")).status).toBe(409);
  });

  it("is absent on a copy with no assistant: not offered in the state, and not changed", async () => {
    h.env.ASSISTANT = "none";
    expect((await h.call("GET", "/api/state")).json.triage.assistant_offered).toBe(false);
    expect((await choose(false)).status).toBe(409);
    expect((await stored()).assistantOff).toBe(true);
  });
});

describe("asked when the trip is made", () => {
  const form = (over: Record<string, unknown> = {}) => ({
    name: "Ridge Walk",
    address: "ridge-walk",
    where: { country: "Portugal", places: [] },
    when: { kind: "dates", start: "2027-05-01", end: "2027-05-10" },
    timeZone: "Europe/Lisbon",
    currency: "EUR",
    languages: ["en"],
    pace: "balanced",
    budget: "moderate",
    theme: GALLERY[0].id,
    ...over,
  });
  const ALEX = { ...OWNER, host: PORTAL };
  const offered = async () => (await h.call("GET", "/api/portal/new-trip", undefined, ALEX)).json.assistant_choice;
  const create = (over: Record<string, unknown>) => h.call("POST", "/api/portal/trips", form(over), ALEX);

  beforeEach(() => useHostnameAttacher(hostnameAttacher({ ...h.env, HOSTNAME_ATTACHER: "preview" } as never)));

  it("is offered only once the feature is out and the host has an assistant, and refused otherwise", async () => {
    expect(await offered()).toBe(false);
    expect((await create({ assistantOff: true })).status).toBe(400);
    h.env.DEV_PANEL = "1"; // the local preview: every switch on
    expect(await offered()).toBe(true);
    h.env.ASSISTANT = "none";
    expect(await offered()).toBe(false);
    expect((await create({ assistantOff: true })).status).toBe(400);
  });

  it.each([true, false])("stores the choice (off: %s), and wakes the routine for the outline only when it is on", async (assistantOff) => {
    h.env.DEV_PANEL = "1";
    const r = await create({ assistantOff });
    expect(r.status, r.text).toBe(201);
    expect(r.json.status).toBe("live");
    expect((await stored(r.json.id)).assistantOff).toBe(assistantOff ? true : undefined);
    expect(nudges).toBe(assistantOff ? 0 : 1);
    // The outline waits either way, so turning the assistant on later picks it up.
    expect(await h.tripDbFor(r.json.id).prepare("SELECT value FROM meta WHERE key='triage_dirty_at'").first()).not.toBeNull();
  });
});
