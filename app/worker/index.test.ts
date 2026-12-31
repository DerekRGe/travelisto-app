/**
 * Worker integration tests: auth and roles, the triage lease, request validation, rate limits,
 * exchange-rate locking and R2/D1 partial failures, against a real local D1 (see test-harness.ts).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "./index";
import { fireRoutine, tripTriageState } from "./triage";
import { tripPrefix } from "./files";
import { createHarness, FIXTURE_TRIP, type Harness } from "./test-harness";
import { tripSettings } from "../src/shared/trip-settings";

let h: Harness;
const realFetch = globalThis.fetch;
let ecbCalls = 0;

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
  ecbCalls = 0;
  // The ECB rate service is the only outside call the worker makes in these tests.
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://api.frankfurter.dev/")) {
      ecbCalls++;
      const date = url.match(/v1\/(\d{4}-\d{2}-\d{2})/)?.[1] ?? "2026-09-30";
      return Response.json({ amount: 1, base: tripSettings().money.localCurrency, date, rates: { AUD: 0.2, USD: 0.14, CAD: 0.2 } });
    }
    return realFetch(input, init);
  });
});

const expense = (over: Record<string, unknown> = {}) => ({
  kind: "expense",
  paid_by: "Alex",
  amount: 100,
  currency: "AUD",
  description: "Dinner",
  category: "food",
  date: "2026-09-29",
  split: ["Alex", "Blair", "Casey"],
  ...over,
});

describe("the entrypoint", () => {
  // workerd refuses any entrypoint export that isn't a handler or a Durable Object class (a plain constant stops
  // the Worker starting). TripDatabase is the per-trip Durable Object that wrangler.jsonc binds as TRIP_DB; RoutineWaker is the
  // one object that wakes the routine after a write (ROUTINE_WAKER, roadmap 5.15).
  it("exports only the default handler and the Durable Object classes", async () => {
    expect(Object.keys(await import("./index")).sort()).toEqual(["RoutineWaker", "TripDatabase", "default"]);
  });
});

describe("auth and roles", () => {
  it("rejects an account that is not a member of this trip, and a name that is no account at all", async () => {
    // A real, signed-in account with no membership here: the one 403 the app reads as "not on the trip".
    const r = await h.call("GET", "/api/state", undefined, { as: "stranger@example.com" });
    expect(r.status).toBe(403);
    // Nobody the Worker has an account for: not signed in at all.
    expect((await h.call("GET", "/api/state", undefined, { as: "nobody-at-all@example.com" })).status).toBe(401);
    // The only 403 that makes the app forget this device's copy of an account (people.tsx notOnTrip).
    expect(r.json.code).toBe("not_on_trip");
    expect((await h.call("GET", "/api/state", undefined, { as: "mum@example.com" })).json.code).toBeUndefined();
  });

  it("lets a traveler read the people state", async () => {
    const r = await h.call("GET", "/api/state", undefined, { as: "blair@example.com" });
    expect(r.status).toBe(200);
    expect(r.json.me).toMatchObject({ name: "Blair", role: "traveler" });
    expect(r.json.me.travelers).toEqual(["Alex", "Blair", "Casey"]);
  });

  it("lets family see who they are, and nothing else", async () => {
    const me = await h.call("GET", "/api/me", undefined, { as: "mum@example.com" });
    expect(me.status).toBe(200);
    expect(me.json).toMatchObject({ name: "Mum", role: "family" });
    expect((await h.call("GET", "/api/state", undefined, { as: "mum@example.com" })).status).toBe(403);
    expect((await h.call("PUT", "/api/votes/h-1", { value: 2 }, { as: "mum@example.com" })).status).toBe(403);
  });

  it("answers /api/sign-in with the sign-in page (an /api address, so the service worker cannot answer it from its cache)", async () => {
    for (const as of ["alex@example.com", "mum@example.com", undefined]) {
      const r = await h.call("GET", "/api/sign-in", undefined, { as });
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toContain("text/html");
      expect(r.headers.get("cache-control")).toBe("no-store");
      expect(r.text).toContain("Travelisto");
    }
  });

  it("fails closed on a malformed dev_user cookie instead of falling back to the default user", async () => {
    const bad = await h.call("GET", "/api/me", undefined, { headers: { Cookie: "dev_user=%E0%A4%A" } });
    expect(bad.status).toBe(401);
    const good = await h.call("GET", "/api/me", undefined, { headers: { Cookie: "dev_user=blair%40example.com" } });
    expect(good.json.email).toBe("blair@example.com");
  });

  it("lets triage read the group's votes, stars included", async () => {
    expect((await h.call("GET", "/api/triage/votes")).status).toBe(401);
    expect((await h.call("PUT", "/api/votes/h-1", { value: 2 })).status).toBe(200);
    const res = await h.call("GET", "/api/triage/votes", undefined, { triage: true });
    expect(res.status).toBe(200);
    expect(res.json.votes).toEqual([expect.objectContaining({ target_id: "h-1", value: 2 })]);
  });

  it("keeps triage routes behind the bearer token", async () => {
    expect((await h.call("GET", "/api/triage/pending")).status).toBe(401);
    expect((await h.call("GET", "/api/triage/pending", undefined, { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    const ok = await h.call("GET", "/api/triage/pending", undefined, { triage: true });
    expect(ok.status).toBe(200);
    expect(ok.json).toHaveProperty("bookings");
    // Prices and rates live only in the app now: triage doesn't copy them into the repo.
    expect(ok.json).not.toHaveProperty("quotes");
    expect(ok.json).not.toHaveProperty("fx_rates");
    expect((await h.call("GET", "/api/triage/bookings")).status).toBe(401);
    expect((await h.call("POST", "/api/triage/bookings", {})).status).toBe(401);
  });

  it("gives administrator rights by email, not by display name", async () => {
    const item = await h.call("POST", "/api/backlog", { type: "idea", title: "Night market" }, { as: "blair@example.com" });
    expect(item.status).toBe(201);
    // Casey is neither the creator nor the administrator.
    expect((await h.call("PATCH", `/api/backlog/${item.json.id}`, { status: "declined" }, { as: "casey@example.com" })).status).toBe(403);
    // Alex is an owner of the trip.
    expect((await h.call("PATCH", `/api/backlog/${item.json.id}`, { status: "declined" }, { as: "alex@example.com" })).status).toBe(200);
  });
});

describe("PR previews are read-only (M9)", () => {
  afterEach(() => {
    delete h.env.PREVIEW;
  });

  it("refuses every change, triage and email included, but still reads", async () => {
    h.env.PREVIEW = "1";
    for (const [method, path, body] of [
      ["PUT", "/api/votes/h-1", { value: 2 }],
      ["POST", "/api/family", { email: "x@example.com", name: "X" }],
      ["DELETE", "/api/votes/h-1"],
      ["PATCH", "/api/family/none", { name: "N" }],
      ["POST", "/api/translate", { text: "hi", lang: "es-MX" }],
    ] as const) {
      const r = await h.call(method, path, body, { as: "blair@example.com" });
      expect(r.status, `${method} ${path}`).toBe(403);
      expect(r.json.code).toBe("preview_read_only");
      expect(r.json.error).toContain("read-only preview");
    }
    const lock = await h.call("POST", "/api/triage/lock", { run: "r1" }, { triage: true });
    expect(lock.status).toBe(403);
    const read = await h.call("GET", "/api/state", undefined, { as: "blair@example.com" });
    expect(read.status).toBe(200);
    const me = await h.call("GET", "/api/me", undefined, { as: "blair@example.com" });
    expect(me.json.preview).toBe(true);
  });

  it("changes nothing in the database", async () => {
    h.env.PREVIEW = "1";
    const before = await h.tripDb.prepare("SELECT COUNT(*) AS n FROM votes").first<{ n: number }>();
    await h.call("PUT", "/api/votes/h-1", { value: 2 }, { as: "blair@example.com" });
    const after = await h.tripDb.prepare("SELECT COUNT(*) AS n FROM votes").first<{ n: number }>();
    expect(after).toEqual(before);
  });

  it("does not write the exchange-rate cache", async () => {
    h.env.PREVIEW = "1";
    await h.tripDb.prepare("DELETE FROM fx_days").run();
    const r = await h.call("GET", "/api/fx?date=2026-09-29", undefined, { as: "blair@example.com" });
    expect(r.json.source).toBe("ecb"); // the rate is still served
    expect(ecbCalls).toBe(1);
    const n = await h.tripDb.prepare("SELECT COUNT(*) AS n FROM fx_days").first<{ n: number }>();
    expect(n?.n).toBe(0);
  });

  it("behaves normally when PREVIEW is not set", async () => {
    const ok = await h.call("PUT", "/api/votes/h-1", { value: 2 }, { as: "blair@example.com" });
    expect(ok.status).toBe(200);
    expect((await h.call("GET", "/api/me", undefined, { as: "blair@example.com" })).json.preview).toBeUndefined();
  });

  it("rejects booking emails and skips cron side effects", async () => {
    h.env.PREVIEW = "1";
    const setReject = vi.fn();
    await worker.email({ from: "blair@example.com", setReject, raw: new ReadableStream() } as unknown as ForwardableEmailMessage, h.env);
    expect(setReject).toHaveBeenCalled();
    const spy = vi.spyOn(globalThis, "fetch");
    await h.scheduled();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("triage lease", () => {
  beforeEach(async () => {
    await h.tripDb.prepare("DELETE FROM meta WHERE key='triage_lock'").run();
  });

  it("lets exactly one of two concurrent runs take the lock", async () => {
    const [a, b] = await Promise.all([
      h.call("POST", "/api/triage/lock", { run: "cloud-a" }, { triage: true }),
      h.call("POST", "/api/triage/lock", { run: "alex-b" }, { triage: true }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
  });

  it("is idempotent for the run that holds it, and only that run can unlock", async () => {
    const first = await h.call("POST", "/api/triage/lock", { run: "cloud-a" }, { triage: true });
    const again = await h.call("POST", "/api/triage/lock", { run: "cloud-a" }, { triage: true });
    expect(again.status).toBe(200);
    expect(again.json.at).toBe(first.json.at);
    const wrong = await h.call("POST", "/api/triage/unlock", { run: "alex-b" }, { triage: true });
    expect(wrong.json.note).toBe("not held");
    expect((await h.call("POST", "/api/triage/lock", { run: "alex-b" }, { triage: true })).status).toBe(409);
    expect((await h.call("POST", "/api/triage/unlock", { run: "cloud-a" }, { triage: true })).json.ok).toBe(true);
    expect((await h.call("POST", "/api/triage/lock", { run: "alex-b" }, { triage: true })).status).toBe(200);
  });

  it("a failed run lets go without marking waiting items as seen, so the cron runs again", async () => {
    const meta = async (k: string) => (await h.tripDb.prepare("SELECT value FROM meta WHERE key=?").bind(k).first<{ value: string }>())?.value;
    const old = new Date(Date.now() - 30 * 60_000).toISOString();
    await h.tripDb.prepare("DELETE FROM meta WHERE key IN ('triage_synced_through','triage_fired_at','triage_fire_attempts')").run();
    await h.db.prepare("DELETE FROM platform_meta").run();
    await h.tripDb.prepare("INSERT INTO meta (key,value,updated_at) VALUES ('triage_dirty_at',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(old, old).run();
    expect((await h.call("POST", "/api/triage/lock", { run: "cloud-f" }, { triage: true })).status).toBe(200);
    const un = await h.call("POST", "/api/triage/unlock", { run: "cloud-f", failed: true }, { triage: true });
    expect(un.json).toEqual({ ok: true, failed: true });
    expect(await meta("triage_lock")).toBeUndefined();
    expect(await meta("triage_synced_through")).toBeUndefined();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
    try {
      const env = { ...h.env, ROUTINE_FIRE_URL: "https://routine.test/fire", ROUTINE_FIRE_TOKEN: "t" };
      const state = await h.inTrip(() => tripTriageState(env));
      expect(state).toBe("due");
      expect(await fireRoutine(env, [state])).toBe("fired");
    } finally {
      fetchSpy.mockRestore();
    }
    // A run that finished does mark them seen.
    expect((await h.call("POST", "/api/triage/lock", { run: "cloud-g" }, { triage: true })).status).toBe(200);
    await h.call("POST", "/api/triage/unlock", { run: "cloud-g" }, { triage: true });
    expect(await meta("triage_synced_through")).toBeDefined();
  });

  it("takes over a lock older than an hour", async () => {
    const stale = new Date(Date.now() - 61 * 60_000).toISOString();
    await h.tripDb
      .prepare("INSERT INTO meta (key,value,updated_at) VALUES ('triage_lock',?,?)")
      .bind(JSON.stringify({ run: "dead-run", at: stale }), stale)
      .run();
    expect((await h.call("POST", "/api/triage/lock", { run: "cloud-new" }, { triage: true })).status).toBe(200);
  });
});

describe("replies to triage's questions", () => {
  const dirtyAt = async () => (await h.tripDb.prepare("SELECT value FROM meta WHERE key='triage_dirty_at'").first<{ value: string }>())?.value;

  it("wakes triage and hands the reply to the next run", async () => {
    const item = await h.call("POST", "/api/backlog", { type: "tiktok", title: "TikTok", url: "https://vt.tiktok.com/x/" });
    await h.call("POST", "/api/triage/ack", { backlog: [{ id: item.json.id, status: "question", resolution_note: "Which dish?" }] }, { triage: true });
    await h.tripDb.prepare("DELETE FROM meta WHERE key='triage_dirty_at'").run();
    await new Promise((r) => setTimeout(r, 5));
    await h.call("POST", "/api/comments", { target_id: item.json.id, body: "The duck" });
    expect(await dirtyAt()).toBeTruthy();
    const pending = await h.call("GET", "/api/triage/pending", undefined, { triage: true });
    const waiting = pending.json.questions.find((b: { id: string }) => b.id === item.json.id);
    expect(waiting.replies.map((r: { body: string }) => r.body)).toEqual(["The duck"]);
    // A video the cloud couldn't download waits for Alex's computer.
    await h.call("POST", "/api/triage/ack", { backlog: [{ id: item.json.id, status: "needs-local" }] }, { triage: true });
    const local = (await h.call("GET", "/api/triage/pending", undefined, { triage: true })).json.local_videos;
    expect(local.map((b: { id: string }) => b.id)).toEqual([item.json.id]);
    // Once triage acks it again, the reply has been handled.
    await h.call("POST", "/api/triage/ack", { backlog: [{ id: item.json.id, status: "done", resolution_note: "Added." }] }, { triage: true });
    await h.tripDb.prepare("DELETE FROM meta WHERE key='triage_dirty_at'").run();
    await h.call("POST", "/api/comments", { target_id: item.json.id, body: "Thanks" });
    expect(await dirtyAt()).toBeUndefined();
  });

  it("records who wrote an idea's closing note: the assistant for an ack, the person for their own note (roadmap 5.16)", async () => {
    const item = await h.call("POST", "/api/backlog", { type: "idea", title: "Tea house" });
    expect(item.json.resolution_note_by_id).toBeNull();
    const stored = async () => (await h.call("GET", "/api/state")).json.backlog.find((b: { id: string }) => b.id === item.json.id);
    await h.call("POST", "/api/triage/ack", { backlog: [{ id: item.json.id, status: "question", resolution_note: "Which one?" }] }, { triage: true });
    expect(await stored()).toMatchObject({ resolution_note: "Which one?", resolution_note_by_id: "triage" });
    // A person's note is theirs, by account id.
    const mine = await h.call("PATCH", `/api/backlog/${item.json.id}`, { status: "declined", resolution_note: "Closed that week" });
    expect(mine.json).toMatchObject({ resolution_note: "Closed that week", resolution_note_by_id: item.json.created_by_id });
    expect(mine.json.resolution_note_by_id).not.toBe("triage");
    // A change of status alone, by either, leaves the note and its author as they were.
    await h.call("POST", "/api/triage/ack", { backlog: [{ id: item.json.id, status: "done" }] }, { triage: true });
    expect(await stored()).toMatchObject({ status: "done", resolution_note: "Closed that week", resolution_note_by_id: item.json.created_by_id });
    await h.call("POST", "/api/triage/ack", { backlog: [{ id: item.json.id, status: "done", resolution_note: "Added to day 2." }] }, { triage: true });
    const own = await h.call("PATCH", `/api/backlog/${item.json.id}`, { status: "accepted" });
    expect(own.json).toMatchObject({ status: "accepted", resolution_note: "Added to day 2.", resolution_note_by_id: "triage" });
  });

  it("refuses an ack with an unknown key instead of saving nothing", async () => {
    // 2026-10-12: a run sent `items` for `backlog`; the ack said ok and the item stayed new.
    const item = await h.call("POST", "/api/backlog", { type: "idea", title: "Tea house" });
    const wrong = await h.call("POST", "/api/triage/ack", { items: [{ id: item.json.id, status: "done" }] }, { triage: true });
    expect(wrong.status).toBe(400);
    expect(wrong.json.error).toMatch(/items/);
    const typo = await h.call("POST", "/api/triage/ack", { backlog: [{ id: item.json.id, status: "done", note: "x" }] }, { triage: true });
    expect(typo.status).toBe(400);
    const ok = await h.call("POST", "/api/triage/ack", { backlog: [{ id: item.json.id, status: "done" }, { id: "bl-missing", status: "done" }] }, { triage: true });
    expect(ok.json.counts).toEqual({ backlog: 1, bookings: 0, emails: 0, stop_orders: 0 });
    expect(ok.json.backlog_unmatched).toEqual(["bl-missing"]);
    expect((await h.call("POST", "/api/triage/lock", { run: "r", extra: 1 }, { triage: true })).status).toBe(400);
  });

  it("wakes triage for a comment on a plan item, not on a day", async () => {
    await h.tripDb.prepare("DELETE FROM meta WHERE key='triage_dirty_at'").run();
    await h.call("POST", "/api/comments", { target_id: "2026-11-09", body: "Early start" });
    expect(await dirtyAt()).toBeUndefined();
    await h.call("POST", "/api/comments", { target_id: "h-1", body: "Can we add this on the 16th?" });
    expect(await dirtyAt()).toBeTruthy();
  });

  it("returns only comments since the last finished run", async () => {
    await h.call("POST", "/api/comments", { target_id: "h-1", body: "Old note" });
    await h.tripDb.prepare("DELETE FROM meta WHERE key='triage_lock'").run();
    expect((await h.call("POST", "/api/triage/lock", { run: "r1" }, { triage: true })).status).toBe(200);
    await h.call("POST", "/api/triage/unlock", { run: "r1" }, { triage: true });
    await new Promise((r) => setTimeout(r, 5));
    await h.call("POST", "/api/comments", { target_id: "h-1", body: "Needs two rooms" });
    const p = (await h.call("GET", "/api/triage/pending", undefined, { triage: true })).json;
    expect(p.new_comments.map((c: { body: string }) => c.body)).toEqual(["Needs two rooms"]);
  });
});

describe("bookings live only in D1", () => {
  const email = async (id: string, user = "Blair") =>
    h.tripDb
      .prepare("INSERT INTO inbound_emails (id,user_id,subject,body,attachments,received_at,synced_at,result) VALUES (?,?,?,?,?,?,NULL,NULL)")
      .bind(id, h.id(user), "Your booking", "Confirmation E123", "[]", new Date().toISOString())
      .run();

  it("records a booking from triage for a traveler, with cancellation terms and a locked rate", async () => {
    const booking = { target_id: "h-1", provider: "Trip.com", confirmation_ref: "E123", cost: 100, currency: "AUD", paid_on: "2026-09-29", cancel_by: "2026-11-07", cancel_policy: "Free before 18:00" };
    expect((await h.call("POST", "/api/triage/bookings", { booking, user: "Nobody" }, { triage: true })).status).toBe(400);
    expect((await h.call("POST", "/api/triage/bookings", { booking: { ...booking, target_id: "no-such" }, user: "Alex" }, { triage: true })).status).toBe(400);
    const r = await h.call("POST", "/api/triage/bookings", { booking, user: "Alex" }, { triage: true });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ user: "Alex", cost_local: 500, cancel_by: "2026-11-07", cancel_policy: "Free before 18:00" });
    const all = (await h.call("GET", "/api/triage/bookings", undefined, { triage: true })).json.bookings;
    expect(all.map((b: { id: string }) => b.id)).toEqual([r.json.id]);
    // Triage recorded it itself, so it isn't handed back as new.
    expect((await h.call("GET", "/api/triage/pending", undefined, { triage: true })).json.bookings).toEqual([]);
    // Travelers see it in the app's state.
    const state = (await h.call("GET", "/api/state")).json;
    expect(state.bookings[0]).toMatchObject({ target_id: "h-1", confirmation_ref: "E123", cancel_by: "2026-11-07" });
  });

  it("hands app bookings to triage until it has seen them", async () => {
    const r = await h.call("POST", "/api/bookings", { target_id: "x-1", provider: "Klook", cancel_by: "2026-11-01" });
    expect(r.status).toBe(201);
    expect((await h.call("GET", "/api/triage/pending", undefined, { triage: true })).json.bookings.map((b: { id: string }) => b.id)).toEqual([r.json.id]);
    await h.call("POST", "/api/triage/ack", { bookings_synced: [r.json.id] }, { triage: true });
    expect((await h.call("GET", "/api/triage/pending", undefined, { triage: true })).json.bookings).toEqual([]);
  });

  it("turns a forwarded confirmation into a booking by whoever forwarded it, only once", async () => {
    await email("em-1", "Blair");
    const ack = { emails_synced: [{ id: "em-1", result: "Logged", target_id: "h-1", booking: { provider: "Trip.com", confirmation_ref: "E9", cost: 500, currency: tripSettings().money.localCurrency, paid_on: "2026-09-29" } }] };
    expect((await h.call("POST", "/api/triage/ack", ack, { triage: true })).status).toBe(200);
    expect((await h.call("POST", "/api/triage/ack", ack, { triage: true })).status).toBe(200);
    const all = (await h.call("GET", "/api/triage/bookings", undefined, { triage: true })).json.bookings;
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ user: "Blair", target_id: "h-1", confirmation_ref: "E9", cost_local: 500 });
    expect((await h.call("GET", "/api/triage/pending", undefined, { triage: true })).json.bookings).toEqual([]);
  });

  it("logs one ticket for several items, saying who it covers", async () => {
    await email("em-3", "Casey");
    const ack = {
      emails_synced: [
        {
          id: "em-3",
          result: "Logged",
          target_id: "h-1",
          booking: { provider: "Amex Travel", confirmation_ref: "EV3", cost: 100, currency: "AUD", paid_on: "2026-09-29", travelers: "Casey" },
          more_bookings: [{ target_id: "x-1", provider: "Amex Travel", confirmation_ref: "EV3", travelers: "Casey" }],
        },
      ],
    };
    expect((await h.call("POST", "/api/triage/ack", ack, { triage: true })).status).toBe(200);
    expect((await h.call("POST", "/api/triage/ack", ack, { triage: true })).status).toBe(200);
    const all = (await h.call("GET", "/api/triage/bookings", undefined, { triage: true })).json.bookings;
    expect(all).toHaveLength(2);
    expect(all.find((b: { target_id: string }) => b.target_id === "h-1")).toMatchObject({ user: "Casey", travelers: "Casey", cost_local: 500 });
    expect(all.find((b: { target_id: string }) => b.target_id === "x-1")).toMatchObject({ user: "Casey", travelers: "Casey", cost: null });
  });

  it("rejects an extra booking for an unknown item, or without a main booking", async () => {
    await email("em-4");
    const unknown = { emails_synced: [{ id: "em-4", result: "x", target_id: "h-1", booking: { provider: "A" }, more_bookings: [{ target_id: "no-such", provider: "A" }] }] };
    expect((await h.call("POST", "/api/triage/ack", unknown, { triage: true })).status).toBe(400);
    const noMain = { emails_synced: [{ id: "em-4", result: "x", target_id: "h-1", more_bookings: [{ target_id: "x-1", provider: "A" }] }] };
    expect((await h.call("POST", "/api/triage/ack", noMain, { triage: true })).status).toBe(400);
    expect((await h.call("GET", "/api/triage/bookings", undefined, { triage: true })).json.bookings).toEqual([]);
  });

  it("rejects an email booking without an item or without a provider or reference", async () => {
    await email("em-2");
    const noTarget = await h.call("POST", "/api/triage/ack", { emails_synced: [{ id: "em-2", result: "x", booking: { provider: "Trip.com" } }] }, { triage: true });
    expect(noTarget.status).toBe(400);
    const empty = await h.call("POST", "/api/triage/ack", { emails_synced: [{ id: "em-2", result: "x", target_id: "h-1", booking: { cost: 5, currency: tripSettings().money.localCurrency } }] }, { triage: true });
    expect(empty.status).toBe(400);
    expect(empty.json.error).toMatch(/provider or confirmation_ref/);
    // Nothing was half-applied.
    expect((await h.tripDb.prepare("SELECT synced_at FROM inbound_emails WHERE id='em-2'").first<{ synced_at: string | null }>())?.synced_at).toBeNull();
  });
});

describe("request validation", () => {
  it("rejects ids that aren't in the deployed content", async () => {
    expect((await h.call("PUT", "/api/votes/h-1", { value: 2 })).status).toBe(200);
    const bad = await h.call("PUT", "/api/votes/no-such-hotel", { value: 2 });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toMatch(/Unknown target/);
    expect((await h.call("PUT", "/api/checklist", { item_id: "prepare/checklist#t1", done: true })).status).toBe(200);
    expect((await h.call("PUT", "/api/checklist", { item_id: "prepare/checklist#gone", done: true })).status).toBe(400);
    expect((await h.call("PUT", "/api/approvals/2026-10-01-01", { decision: "approve" })).status).toBe(200);
    expect((await h.call("PUT", "/api/approvals/2099-01-01-99", { decision: "approve" })).status).toBe(400);
  });

  it("takes one pick per traveler on a group decision", async () => {
    expect((await h.call("PUT", "/api/approvals/2026-10-07-01", { decision: "approve" })).status).toBe(400);
    expect((await h.call("PUT", "/api/approvals/2026-10-07-01", { decision: "choose", choice: "sun-29" })).status).toBe(400);
    expect((await h.call("PUT", "/api/approvals/2026-10-01-01", { decision: "choose", choice: "fri-27" })).status).toBe(400);
    const first = await h.call("PUT", "/api/approvals/2026-10-07-01", { decision: "choose", choice: "fri-27" });
    expect(first.status).toBe(200);
    expect(first.json.choice).toBe("fri-27");
    // Changing your mind replaces the pick.
    expect((await h.call("PUT", "/api/approvals/2026-10-07-01", { decision: "choose", choice: "sat-28" })).status).toBe(200);
    const rows = await h.tripDb.prepare("SELECT choice FROM approvals WHERE changeset_id='2026-10-07-01'").all<{ choice: string }>();
    expect(rows.results.map((r) => r.choice)).toEqual(["sat-28"]);
  });

  it("accepts comments on backlog items created at runtime", async () => {
    const item = await h.call("POST", "/api/backlog", { type: "idea", title: "Tea house" });
    expect((await h.call("POST", "/api/comments", { target_id: item.json.id, body: "Yes!" })).status).toBe(201);
    expect((await h.call("POST", "/api/comments", { target_id: "bl-doesnotexist", body: "?" })).status).toBe(400);
  });

  it("rejects dates that don't exist", async () => {
    const r = await h.call("PUT", "/api/expenses/ex-badday01", expense({ date: "2026-02-30" }));
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/real calendar date/);
  });

  it("requires a provider or confirmation number on a booking, and cost with currency", async () => {
    expect((await h.call("POST", "/api/bookings", { target_id: "h-1" })).status).toBe(400);
    expect((await h.call("POST", "/api/bookings", { target_id: "h-1", provider: "Trip.com", cost: 100 })).status).toBe(400);
    expect((await h.call("POST", "/api/bookings", { target_id: "h-1", provider: "Trip.com" })).status).toBe(201);
  });

  it("insists on JSON and caps the body size", async () => {
    const text = await h.call("POST", "/api/comments", undefined, { raw: '{"target_id":"h-1","body":"x"}', headers: { "content-type": "text/plain" } });
    expect(text.status).toBe(415);
    const huge = await h.call("POST", "/api/comments", undefined, { raw: JSON.stringify({ target_id: "h-1", body: "x".repeat(3_200_000) }) , headers: { "content-type": "application/json" } });
    expect(huge.status).toBe(413);
  });
});

describe("rate limit", () => {
  it("allows 120 changes a minute per person, then answers 429", async () => {
    for (let i = 0; i < 120; i++) {
      const r = await h.call("PUT", "/api/votes/h-1", { value: i % 2 ? 1 : 2 }, { as: "casey@example.com" });
      expect(r.status).toBe(200);
    }
    const over = await h.call("PUT", "/api/votes/h-1", { value: 2 }, { as: "casey@example.com" });
    expect(over.status).toBe(429);
    expect(over.headers.get("retry-after")).toBe("60");
    // Someone else isn't affected.
    expect((await h.call("PUT", "/api/votes/h-1", { value: 2 }, { as: "blair@example.com" })).status).toBe(200);
  }, 30_000); // 122 real requests through the worker; each changed vote also writes an audit row
});

describe("spends", () => {
  it("locks the rate of the day it was paid", async () => {
    const r = await h.call("PUT", "/api/expenses/ex-lock0001", expense());
    expect(r.status).toBe(200);
    expect(r.json.fx).toMatchObject({ date: "2026-09-29", source: "ecb", rates: { AUD: 5 } });
    expect(r.json.amount_local).toBe(500);
    // A second spend on the same day reuses the stored rate.
    await h.call("PUT", "/api/expenses/ex-lock0002", expense({ amount: 10 }));
    expect(ecbCalls).toBe(1);
  });

  it("locks the card's real rate when the charge is given", async () => {
    const r = await h.call("PUT", "/api/expenses/ex-card0001", expense({ amount: 500, currency: tripSettings().money.localCurrency, charged_amount: 110, charged_currency: "AUD" }));
    expect(r.json.amount_local).toBe(500);
    expect(r.json.fx.card).toBe("AUD");
    expect(r.json.fx.rates.AUD).toBeCloseTo(500 / 110, 3);
  });

  it("still saves when the ECB can't be reached and no rate is stored: unlocked, for the timer to lock once a rate exists", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith("https://api.frankfurter.dev/")) throw new Error("offline");
      return realFetch(input, init);
    });
    const r = await h.call("PUT", "/api/expenses/ex-nofx001", expense({ date: "2026-08-01" }));
    expect(r.status).toBe(200);
    expect(r.json.fx).toBeNull();
    expect(r.json.amount_local).toBeNull();
    // An amount in the trip's own currency needs no rate at all.
    const own = await h.call("PUT", "/api/expenses/ex-nofx002", expense({ date: "2026-08-01", currency: tripSettings().money.localCurrency }));
    expect(own.json.amount_local).toBe(100);
  });

  it("only lets the person who added it or paid change it", async () => {
    await h.call("PUT", "/api/expenses/ex-perm0001", expense({ paid_by: "Blair" }), { as: "blair@example.com" });
    expect((await h.call("PUT", "/api/expenses/ex-perm0001", expense({ paid_by: "Blair", amount: 1 }), { as: "casey@example.com" })).status).toBe(403);
    expect((await h.call("DELETE", "/api/expenses/ex-perm0001", undefined, { as: "casey@example.com" })).status).toBe(403);
    expect((await h.call("DELETE", "/api/expenses/ex-perm0001", undefined, { as: "blair@example.com" })).status).toBe(200);
  });

  it("checks payments go to one other traveler", async () => {
    expect((await h.call("PUT", "/api/expenses/ex-pay00001", expense({ kind: "payment", split: ["Alex"] }))).status).toBe(400);
    expect((await h.call("PUT", "/api/expenses/ex-pay00002", expense({ kind: "payment", split: ["Blair"] }))).status).toBe(200);
    expect((await h.call("PUT", "/api/expenses/ex-pay00003", expense({ split: ["Nobody"] }))).status).toBe(400);
  });

  it("is idempotent when an offline phone retries the same id", async () => {
    await h.call("PUT", "/api/expenses/ex-retry001", expense());
    await h.call("PUT", "/api/expenses/ex-retry001", expense());
    const n = await h.tripDb.prepare("SELECT COUNT(*) AS n FROM expenses WHERE id='ex-retry001'").first<{ n: number }>();
    expect(n?.n).toBe(1);
  });
});

describe("tickets (R2 + D1)", () => {
  const upload = (as = "alex@example.com", body: BodyInit = new Uint8Array([37, 80, 68, 70])) =>
    h.call("POST", "/api/attachments?target_id=h-1&filename=ticket.pdf", undefined, { as, raw: body, headers: { "content-type": "application/pdf" } });

  it("triage can download a stored file to read it; a person's sign-in can't use that route", async () => {
    const up = await upload();
    const got = await h.call("GET", `/api/triage/files/${up.json.id}`, undefined, { triage: true });
    expect(got.status).toBe(200);
    expect(got.text).toBe("%PDF");
    expect(got.headers.get("content-type")).toBe("application/pdf");
    expect(got.headers.get("content-disposition")).toContain("ticket.pdf");
    expect(got.headers.get("cache-control")).toBe("private, no-store");
    expect((await h.call("GET", "/api/triage/files/nope", undefined, { triage: true })).status).toBe(404);
    expect((await h.call("GET", `/api/triage/files/${up.json.id}`, undefined, { as: "blair@example.com" })).status).toBe(401);
  });

  it("stores, serves and deletes a ticket", async () => {
    const up = await upload();
    expect(up.status).toBe(201);
    const get = await h.call("GET", `/api/attachments/${up.json.id}`);
    expect(get.status).toBe(200);
    expect(get.headers.get("cache-control")).toBe("private, no-store");
    expect((await h.call("DELETE", `/api/attachments/${up.json.id}`)).status).toBe(200);
    expect((await h.call("GET", `/api/attachments/${up.json.id}`)).status).toBe(404);
  });

  it("removes the R2 object when the D1 write fails", async () => {
    const before = (await h.files.list()).objects.length;
    h.failD1(/INSERT INTO attachments/);
    const up = await upload();
    expect(up.status).toBe(500);
    expect((await h.files.list()).objects.length).toBe(before);
  });

  it("revokes access at once and retries R2 cleanup when R2 deletion fails", async () => {
    const up = await upload();
    const key = (await h.tripDb.prepare("SELECT r2_key FROM attachments WHERE id=?").bind(up.json.id).first<{ r2_key: string }>())!.r2_key;
    h.failR2Delete();
    expect((await h.call("DELETE", `/api/attachments/${up.json.id}`)).status).toBe(200);
    expect((await h.call("GET", `/api/attachments/${up.json.id}`)).status).toBe(404);
    expect(await h.files.head(tripPrefix(FIXTURE_TRIP.id) + key)).not.toBeNull();
    expect(await h.tripDb.prepare("SELECT 1 AS x FROM pending_r2_deletions WHERE r2_key=?").bind(key).first()).not.toBeNull();
    await h.scheduled();
    expect(await h.files.head(tripPrefix(FIXTURE_TRIP.id) + key)).toBeNull();
    expect(await h.tripDb.prepare("SELECT 1 AS x FROM pending_r2_deletions WHERE r2_key=?").bind(key).first()).toBeNull();
  });

  it("only lets the uploader or the administrator remove a ticket", async () => {
    const up = await upload("blair@example.com");
    expect((await h.call("DELETE", `/api/attachments/${up.json.id}`, undefined, { as: "casey@example.com" })).status).toBe(403);
    expect((await h.call("DELETE", `/api/attachments/${up.json.id}`, undefined, { as: "alex@example.com" })).status).toBe(200);
  });

  it("refuses files over 15 MB and the wrong types", async () => {
    const big = await h.call("POST", "/api/attachments?target_id=h-1&filename=big.pdf", undefined, {
      raw: new Uint8Array(15 * 1024 * 1024 + 1),
      headers: { "content-type": "application/pdf" },
    });
    expect(big.status).toBe(413);
    const exe = await h.call("POST", "/api/attachments?target_id=h-1&filename=x.exe", undefined, {
      raw: new Uint8Array([1]),
      headers: { "content-type": "application/octet-stream" },
    });
    expect(exe.status).toBe(400);
  });
});

describe("plan photos (R2)", () => {
  const webp = () => new Uint8Array([...new TextEncoder().encode("RIFF"), 4, 0, 0, 0, ...new TextEncoder().encode("WEBPVP8 ")]);
  const put = (name: string, body: Uint8Array = webp(), triage = true) =>
    h.call("PUT", `/api/triage/images/${name}`, undefined, { triage, raw: body, headers: { "content-type": "image/webp" } });

  it("uploads through triage and serves to travelers and family, cacheable", async () => {
    expect((await put("abcdef012345-t.webp")).status).toBe(200);
    const list = await h.call("GET", "/api/triage/images", undefined, { triage: true });
    expect(list.json.names).toContain("abcdef012345-t.webp");
    for (const as of ["blair@example.com", "mum@example.com"]) {
      const r = await h.call("GET", "/api/img/abcdef012345-t.webp", undefined, { as });
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toBe("image/webp");
      expect(r.headers.get("cache-control")).toContain("immutable");
    }
    expect((await h.call("GET", "/api/img/abcdef012345-t.webp", undefined, { as: "stranger@example.com" })).status).toBe(403);
    expect((await h.call("GET", "/api/img/abcdef012345-t.webp", undefined, { as: "nobody-at-all@example.com" })).status).toBe(401);
  });

  it("refuses other names, other formats and uploads without the token", async () => {
    expect((await put("../secret-t.webp")).status).toBe(404);
    expect((await put("ABCDEF012345-t.webp")).status).toBe(400);
    expect((await put("abcdef012345-t.webp", new Uint8Array([1, 2, 3]))).status).toBe(415);
    expect((await put("abcdef012345-t.webp", webp(), false)).status).toBe(401);
    expect((await h.call("GET", "/api/img/not-a-photo.webp")).status).toBe(404);
  });
});

describe("scheduled exchange-rate backfill", () => {
  it("locks spends saved before rates existed", async () => {
    await h.tripDb
      .prepare(
        `INSERT INTO expenses (id,kind,paid_by_id,amount,currency,description,category,date,split_ids,city,created_by_id,created_at)
         VALUES ('ex-old00001','expense','seed-alex',50,'USD','Old taxi','transport','2026-09-20','["seed-alex"]',NULL,'seed-alex',?)`,
      )
      .bind(new Date().toISOString())
      .run();
    await h.scheduled();
    const row = await h.tripDb.prepare("SELECT fx, amount_local FROM expenses WHERE id='ex-old00001'").first<{ fx: string; amount_local: number }>();
    expect(JSON.parse(row!.fx).date).toBe("2026-09-20");
    expect(row!.amount_local).toBeCloseTo(50 / 0.14, 1);
  });
});

describe("database faults are reported, never shown as empty data", () => {
  it("answers /api/state with a 500 instead of empty lists when a table can't be read", async () => {
    // Twice: the reads are sent as one call, and the ones that must be there once more by themselves (worker/reads.ts).
    for (let i = 0; i < 2; i++) h.failD1(/FROM expenses ORDER BY/);
    const res = await h.call("GET", "/api/state");
    expect(res.status).toBe(500);
    expect((await h.call("GET", "/api/state")).status).toBe(200);
  });

  it("answers /api/triage/pending with a 500 when the email queue can't be read", async () => {
    h.failD1(/FROM inbound_emails WHERE synced_at IS NULL/);
    expect((await h.call("GET", "/api/triage/pending", undefined, { triage: true })).status).toBe(500);
  });

  it("never reports a failed membership lookup as 'not on the trip'", async () => {
    h.failD1(/FROM trip_members m JOIN "user" u/);
    const api = await h.call("GET", "/api/me", undefined, { as: "someone@example.com" });
    expect(api.status).toBe(500);
    expect(api.json?.code).toBeUndefined();
    h.failD1(/FROM trip_members m JOIN "user" u/);
    const page = await h.call("GET", "/", undefined, { as: "someone@example.com" });
    expect(page.status).toBe(503);
    // Without the fault the same person really isn't on the list.
    expect((await h.call("GET", "/api/me", undefined, { as: "someone@example.com" })).json.code).toBe("not_on_trip");
  });
});

describe("a new title keeps the words the idea came with", () => {
  const row = (id: string) => h.tripDb.prepare("SELECT title, body FROM backlog WHERE id=?").bind(id).first<{ title: string; body: string | null }>();

  it("the ack moves a typed title into the empty body", async () => {
    const item = await h.call("POST", "/api/backlog", { type: "idea", title: "Trains XY12 then XY34, leaving at 07:00" });
    await h.call("POST", "/api/triage/ack", { backlog: [{ id: item.json.id, status: "needs-owner", title: "Trains for the first day" }] }, { triage: true });
    expect(await row(item.json.id)).toEqual({ title: "Trains for the first day", body: "Trains XY12 then XY34, leaving at 07:00" });
    // A second new title never replaces the words kept the first time.
    await h.call("PATCH", `/api/triage/backlog/${item.json.id}`, { title: "Day one trains" }, { triage: true });
    expect(await row(item.json.id)).toEqual({ title: "Day one trains", body: "Trains XY12 then XY34, leaving at 07:00" });
  });

  it("retitle does the same, and leaves a body someone wrote alone", async () => {
    const bare = await h.call("POST", "/api/backlog", { type: "idea", title: "Tea house by the bridge" });
    await h.call("PATCH", `/api/triage/backlog/${bare.json.id}`, { title: "Tea house" }, { triage: true });
    expect(await row(bare.json.id)).toEqual({ title: "Tea house", body: "Tea house by the bridge" });
    const full = await h.call("POST", "/api/backlog", { type: "idea", title: "Tea house", body: "The one with the garden." });
    await h.call("PATCH", `/api/triage/backlog/${full.json.id}`, { title: "Garden tea house" }, { triage: true });
    expect(await row(full.json.id)).toEqual({ title: "Garden tea house", body: "The one with the garden." });
  });

  it("keeps nothing when the title does not change, or came from the link's page", async () => {
    const same = await h.call("POST", "/api/backlog", { type: "idea", title: "Night market" });
    await h.call("POST", "/api/triage/ack", { backlog: [{ id: same.json.id, status: "done", title: "Night market" }] }, { triage: true });
    await h.call("PATCH", `/api/triage/backlog/${same.json.id}`, { type: "experience" }, { triage: true });
    expect((await row(same.json.id))?.body).toBeNull();
    const link = await h.call("POST", "/api/backlog", { type: "link", title: "A page's own title", url: "https://example.com/a", preview_title: "A page's own title" });
    await h.call("PATCH", `/api/triage/backlog/${link.json.id}`, { title: "Riverside walk" }, { triage: true });
    expect(await row(link.json.id)).toEqual({ title: "Riverside walk", body: null });
  });
});
