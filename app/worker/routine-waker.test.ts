/**
 * Roadmap 5.15: a write that gives a trip waiting work wakes the routine once the quiet period ends, and a burst of writes is one
 * wake-up and one fire. The waker's Durable Object is stood in for by its own `nudge` over an in-memory alarm.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarness, type Harness } from "./test-harness";
import { type AlarmStore, nudge, wakeCheck } from "./routine-waker";
import { fireRoutine, QUIET_MS, waitingWork } from "./triage";

let h: Harness;
let alarm: number | null;
let alarmsSet: number;
let nudges: number;
const store: AlarmStore = {
  getAlarm: async () => alarm,
  setAlarm: async (at) => {
    alarm = at;
    alarmsSet++;
  },
};
const waker = { idFromName: (n: string) => n, get: () => ({ nudge: () => (nudges++, nudge(store)) }) };
const fires = () => vi.mocked(globalThis.fetch).mock.calls.filter(([u]) => String(u) === "https://routine.test/fire").length;

beforeAll(async () => {
  h = await createHarness();
  Object.assign(h.env, { ROUTINE_FIRE_URL: "https://routine.test/fire", ROUTINE_FIRE_TOKEN: "t", ROUTINE_WAKER: waker });
});
afterAll(async () => {
  Object.assign(h.env, { ROUTINE_FIRE_URL: undefined, ROUTINE_FIRE_TOKEN: undefined, ROUTINE_WAKER: undefined });
  await h.dispose();
});
beforeEach(async () => {
  alarm = null;
  alarmsSet = 0;
  nudges = 0;
  await h.db.prepare("DELETE FROM platform_meta").run();
  await h.tripDb.prepare("DELETE FROM meta WHERE key IN ('triage_dirty_at','triage_synced_through','triage_lock')").run();
  vi.restoreAllMocks();
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
});

describe("waking the routine on a write", () => {
  it("two writes close together set one wake-up and fire the routine once", async () => {
    const t0 = Date.now();
    expect((await h.call("POST", "/api/backlog", { type: "idea", title: "Night market" })).status).toBe(201);
    expect((await h.call("POST", "/api/backlog", { type: "idea", title: "Hot springs" })).status).toBe(201);
    expect(nudges).toBe(2);
    expect(alarmsSet).toBe(1);
    expect(alarm).toBeGreaterThanOrEqual(t0 + QUIET_MS);
    // Nothing is fired by the writes themselves.
    expect(fires()).toBe(0);

    // The wake-up: the second write is not quiet yet, so it looks again exactly when that write's quiet period ends, then fires once.
    const early = await wakeCheck(h.env, alarm!);
    const lastWrite = Date.parse((await h.tripDb.prepare("SELECT value FROM meta WHERE key='triage_dirty_at'").first<{ value: string }>())!.value);
    expect(early).toEqual({ result: "idle", next: lastWrite + QUIET_MS });
    expect(fires()).toBe(0);
    const woke = await wakeCheck(h.env, early.next!);
    expect(woke).toEqual({ result: "fired", next: null });
    expect(fires()).toBe(1);
    // The 5-minute timer right after finds the routine already woken.
    const timer = await h.inTrip(async () => fireRoutine(h.env, ["due"], early.next! + 1));
    expect(timer).toBe("waiting");
    expect(fires()).toBe(1);
  });

  it("a write during the quiet period moves the wake-up on instead of firing early", async () => {
    await h.call("POST", "/api/backlog", { type: "idea", title: "Ferry" });
    const first = alarm!;
    // A second write lands just before the alarm goes off: the trip is quiet again, so it looks again later.
    await h.tripDb.prepare("UPDATE meta SET value=? WHERE key='triage_dirty_at'").bind(new Date(first - 1000).toISOString()).run();
    const woke = await wakeCheck(h.env, first);
    expect(woke.result).toBe("idle");
    expect(woke.next).toBe(first - 1000 + QUIET_MS);
    expect(fires()).toBe(0);
    expect((await wakeCheck(h.env, woke.next!)).result).toBe("fired");
    expect(fires()).toBe(1);
  });

  it("a forwarded booking email nudges the waker", async () => {
    const CF = "mx.cloudflare.net";
    const auth = `${CF}; dkim=pass header.d=example.com; dmarc=pass header.from=example.com policy.dir=none; spf=pass smtp.mailfrom=x@example.com`;
    const raw = [
      "Received: from mail-sor-f41.google.com (mail-sor-f41.google.com [209.85.220.41]) by mx.cloudflare.net (Postfix) with ESMTPS id 4ab; Mon, 12 Oct 2026 01:02:03 +0000",
      `Authentication-Results: ${auth}`,
      "From: Alex <alex@example.com>",
      "Subject: Booking confirmed",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Your booking ref ABC123",
      "",
    ].join("\r\n");
    await h.tripDb.prepare("DELETE FROM inbound_email_ingests").run();
    const r = await h.email("alex@example.com", raw);
    expect(r.rejected).toBeNull();
    expect(nudges).toBe(1);
    expect(alarmsSet).toBe(1);
  });

  it("a trip that becomes due just after another trip's fire is looked at again when the gap ends", async () => {
    await h.call("POST", "/api/backlog", { type: "idea", title: "Glacier walk" });
    const due = alarm!;
    // The routine was woken a minute ago for another trip, before this one was ready.
    await h.db
      .prepare("INSERT INTO platform_meta (key,value,updated_at) VALUES ('routine_fired_at',?,?),('routine_fire_attempts','1',?)")
      .bind(new Date(due - 60_000).toISOString(), new Date().toISOString(), new Date().toISOString())
      .run();
    const woke = await wakeCheck(h.env, due);
    expect(woke.result).toBe("waiting");
    expect(woke.next).toBe(due - 60_000 + 15 * 60_000);
    expect(fires()).toBe(0);
    expect((await wakeCheck(h.env, woke.next!)).result).toBe("fired");
    expect(fires()).toBe(1);
  });

  it("a read never nudges the waker", async () => {
    await h.call("GET", "/api/backlog");
    expect(nudges).toBe(0);
  });

  it("the cron and a wake-up that read the same last fire fire only once", async () => {
    await h.call("POST", "/api/backlog", { type: "idea", title: "Lighthouse" });
    const t = alarm! + 1;
    const [a, b] = await Promise.all([fireRoutine(h.env, ["due"], t), fireRoutine(h.env, ["due"], t)]);
    expect([a, b].sort()).toEqual(["fired", "waiting"]);
    expect(fires()).toBe(1);
  });
});

describe("which assistant is woken (ASSISTANT, roadmap G.2)", () => {
  const state = async () => (await h.call("GET", "/api/state")).json.triage.enabled as boolean;
  const askedFor = () => vi.mocked(globalThis.fetch).mock.calls;

  afterEach(() => {
    h.env.ASSISTANT = undefined;
  });

  it.each([undefined, "", "claude", " Claude ", "cluade"])("%j: a write wakes Claude's routine with the request its address expects", async (assistant) => {
    h.env.ASSISTANT = assistant;
    await h.call("POST", "/api/backlog", { type: "idea", title: "Tram museum" });
    expect(nudges).toBe(1);
    expect(await state()).toBe(true);
    expect((await wakeCheck(h.env, alarm! + 1)).result).toBe("fired");
    expect(askedFor()).toEqual([
      [
        "https://routine.test/fire",
        {
          method: "POST",
          headers: { Authorization: "Bearer t", "anthropic-beta": "experimental-cc-routine-2026-04-01", "anthropic-version": "2023-06-01", "content-type": "application/json" },
          body: JSON.stringify({ text: "New work is waiting in the queue." }),
        },
      ],
    ]);
  });

  it("tells Claude's routine when it is woken for items stuck in an earlier run", async () => {
    expect(await h.inTrip(async () => fireRoutine(h.env, ["idle", "stuck", "due"]))).toBe("fired");
    expect(JSON.parse(String(askedFor()[0][1]?.body))).toEqual({ text: "Retry: some items have been stuck in triage for over 2 hours." });
  });

  it.each(["chatgpt", "gemini", "none", " NONE "])("%j: no wake-up is set and nothing is sent, even with Claude's address and token still there", async (assistant) => {
    h.env.ASSISTANT = assistant;
    expect((await h.call("POST", "/api/backlog", { type: "idea", title: "Tram museum" })).status).toBe(201);
    expect(nudges).toBe(0);
    expect(await state()).toBe(false);
    // Past its quiet period, so the timer (which reads the real clock) would wake Claude for it.
    await h.tripDb.prepare("UPDATE meta SET value=? WHERE key='triage_dirty_at'").bind(new Date(Date.now() - 2 * QUIET_MS).toISOString()).run();
    // An alarm set before the assistant was changed, and the 5-minute timer, find nothing to send and do not ask to look again.
    expect(await wakeCheck(h.env)).toEqual({ result: "off", next: null });
    await h.scheduled();
    expect(fires()).toBe(0);
    expect(await h.db.prepare("SELECT value FROM platform_meta WHERE key='routine_fired_at'").first()).toBeNull();
    // The work still waits in the queue for the assistant's own schedule.
    expect((await h.inTrip(() => waitingWork())).due).toBe(true);
    // The same tick for a copy that runs Claude does send one.
    h.env.ASSISTANT = undefined;
    await h.scheduled();
    expect(fires()).toBe(1);
  });

  it.each([{ ROUTINE_FIRE_URL: undefined }, { ROUTINE_FIRE_TOKEN: undefined }])("Claude without its address or its token: nothing is sent (%j)", async (missing) => {
    const kept = { ROUTINE_FIRE_URL: h.env.ROUTINE_FIRE_URL, ROUTINE_FIRE_TOKEN: h.env.ROUTINE_FIRE_TOKEN };
    Object.assign(h.env, missing);
    try {
      await h.call("POST", "/api/backlog", { type: "idea", title: "Tram museum" });
      expect(nudges).toBe(0);
      expect(await wakeCheck(h.env, Date.now() + QUIET_MS + 1000)).toEqual({ result: "off", next: null });
      expect(fires()).toBe(0);
    } finally {
      Object.assign(h.env, kept);
    }
  });
});
