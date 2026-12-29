/**
 * A hand-attached address is confirmed, never attached (roadmap 4.4, docs/hosting/trip-addresses.md): the proof route a trip's hostname
 * answers before sign-in, the attacher that checks it, and the whole way from a new trip waiting on its address to a live one.
 * No request leaves the machine: the attacher's fetch is a fake that either routes to the Worker ("attached") or does not.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GALLERY } from "../src/shared/theme-presets";
import { confirmingAttacher } from "./address-proof";
import { createHarness, type Harness } from "./test-harness";
import { useHostnameAttacher as setAttacher } from "./trip-address";
import { clearTripCache } from "./trips";

const PORTAL = "travelisto.test";
let h: Harness;
const ALEX = { as: "alex@example.com", host: PORTAL }; // platform admin, holds trips.create
const BLAIR = { as: "blair@example.com", host: PORTAL }; // no grants

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  await h.db.prepare("DELETE FROM trips WHERE id<>'fixture'").run();
  clearTripCache();
  h.env.PORTAL_HOST = PORTAL;
});
afterEach(() => {
  h.env.PORTAL_HOST = undefined;
  setAttacher(null);
});

const form = (over: Record<string, unknown> = {}) => ({
  name: "Ridge Walk",
  shortName: "Ridge",
  address: "ridge-walk",
  where: { country: "Portugal", places: ["Lisbon"] },
  when: { kind: "dates", start: "2027-05-01", end: "2027-05-10" },
  timeZone: "Europe/Lisbon",
  currency: "EUR",
  languages: ["en"],
  people: [{ email: "dana@example.com", name: "Dana", role: "traveler" }],
  pace: "balanced",
  budget: "moderate",
  notes: "",
  theme: GALLERY[0].id,
  ...over,
});
const challenge = (n = 0) => `challenge-number-${String(n).padStart(4, "0")}-abcdef`;
const proofAt = (host: string, c = challenge()) => h.call("GET", `/api/address-proof?c=${c}`, undefined, { host });
const row = (id: string) => h.db.prepare("SELECT status, address_note FROM trips WHERE id=?").bind(id).first<{ status: string; address_note: string | null }>();

/** What the Worker does when the hostname IS attached to it: the fake fetch hands the request to the Worker. */
const attachedFetch = (seen: { url: string; init: RequestInit }[] = []) => async (url: string, init: RequestInit) => {
  seen.push({ url, init });
  const u = new URL(url);
  const r = await h.call("GET", u.pathname + u.search, undefined, { host: u.hostname });
  return new Response(r.text, { status: r.status, headers: { "content-type": "application/json" } });
};
/** A hostname nothing is attached to: the connection fails. */
const unattachedFetch = async () => {
  throw new TypeError("fetch failed");
};

/** A pending trip at ridge-walk.test (its attacher refuses). */
async function pendingTrip(over: Record<string, unknown> = {}, who = ALEX) {
  setAttacher({ attach: async () => ({ error: "not_configured" }) });
  const r = await h.call("POST", "/api/portal/trips", form(over), who);
  expect(r.status, r.text).toBe(201);
  expect(r.json.status).toBe("pending_address");
  setAttacher(null);
  return r.json.id as string;
}

describe("GET /api/address-proof", () => {
  it("answers on a pending trip's own hostname before anyone has signed in, with a proof and nothing about the trip", async () => {
    const id = await pendingTrip();
    const r = await proofAt("ridge-walk.test");
    expect(r.status, r.text).toBe(200);
    expect(Object.keys(r.json)).toEqual(["proof"]);
    expect(r.json.proof).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(r.text).not.toContain(id);
    expect(r.text).not.toContain("Ridge");
    expect(r.text).not.toContain("ridge-walk");
    expect((await proofAt("ridge-walk.test")).json.proof).toBe(r.json.proof); // the same challenge, the same proof
    expect((await proofAt("ridge-walk.test", challenge(1))).json.proof).not.toBe(r.json.proof);
  });

  it("is different for another trip and another hostname, so one trip's proof says nothing for another", async () => {
    await pendingTrip();
    const second = await h.call("POST", "/api/portal/trips", form({ address: "river-bend", name: "River Bend", people: [] }), ALEX);
    expect(second.status, second.text).toBe(201);
    expect((await proofAt("river-bend.test")).json.proof).not.toBe((await proofAt("ridge-walk.test")).json.proof);
  });

  it("is refused without a usable challenge", async () => {
    await pendingTrip();
    for (const path of ["/api/address-proof", "/api/address-proof?c=", "/api/address-proof?c=short", `/api/address-proof?c=${"a".repeat(65)}`, "/api/address-proof?c=has%20space-and-more-characters"]) {
      const r = await h.call("GET", path, undefined, { host: "ridge-walk.test" });
      expect(r.status, path).toBe(404);
      expect(r.json).toEqual({ error: "Not found" });
    }
  });

  it("is a bare 404 on a hostname that is no trip, and not a route of the portal host", async () => {
    const r = await proofAt("no-such-trip.test");
    expect(r.status).toBe(404);
    expect(r.text).toBe("Not found");
    const portal = await proofAt(PORTAL);
    expect(portal.status).toBe(404);
    expect(portal.json).toEqual({ error: "Not found" });
  });

  it("is rate limited per hostname", async () => {
    await pendingTrip();
    let last = 200;
    let ok = 0;
    for (let i = 0; i < 40; i++) {
      last = (await proofAt("ridge-walk.test", challenge(i))).status;
      if (last === 200) ok++;
    }
    expect(ok).toBe(30);
    expect(last).toBe(429);
    expect((await proofAt("trip.test")).status).toBe(200); // another hostname has its own allowance
  });

  it("cannot be answered without the deployment's secret", async () => {
    await pendingTrip();
    const dev = h.env.DEV_USER_EMAIL;
    h.env.DEV_USER_EMAIL = undefined; // no sign-in secret and no development shortcut
    try {
      expect((await proofAt("ridge-walk.test")).status).toBe(404);
    } finally {
      h.env.DEV_USER_EMAIL = dev;
    }
  });
});

describe("the confirming attacher", () => {
  const confirm = (fetchFn: Parameters<typeof confirmingAttacher>[1]) => confirmingAttacher(h.env, fetchFn);

  it("says ok only when the hostname answers with this deployment's proof for that trip, in one request and no redirect followed", async () => {
    await pendingTrip();
    const seen: { url: string; init: RequestInit }[] = [];
    expect(await confirm(attachedFetch(seen)).attach("ridge-walk.test")).toEqual({ ok: true });
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toMatch(/^https:\/\/ridge-walk\.test\/api\/address-proof\?c=[A-Za-z0-9_-]{32}$/);
    expect(seen[0].init).toMatchObject({ method: "GET", redirect: "manual" });
    expect(seen[0].init.signal).toBeInstanceOf(AbortSignal);
  });

  it("asks with a new challenge every time, so an answer cannot be replayed", async () => {
    await pendingTrip();
    const seen: { url: string; init: RequestInit }[] = [];
    const a = confirm(attachedFetch(seen));
    await a.attach("ridge-walk.test");
    await a.attach("ridge-walk.test");
    expect(new Set(seen.map((s) => s.url)).size).toBe(2);
  });

  it("refuses another app that answers 200 (an older trip app answers /api/health and more)", async () => {
    await pendingTrip();
    for (const body of ['{"ok":true}', '{"proof":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}', '{"proof":42}', "<!doctype html><title>other</title>", "not json", ""]) {
      const other = async () => new Response(body, { status: 200, headers: { "content-type": body.startsWith("{") ? "application/json" : "text/html" } });
      expect(await confirm(other).attach("ridge-walk.test"), body).toEqual({ error: "not_configured" });
    }
    for (const status of [404, 403, 500]) {
      expect(await confirm(async () => new Response("x", { status })).attach("ridge-walk.test"), String(status)).toEqual({ error: "not_configured" });
    }
  });

  it("does not follow a redirect, and a redirect is not a proof", async () => {
    await pendingTrip();
    const calls: string[] = [];
    const redirecting = async (url: string) => {
      calls.push(url);
      return new Response(null, { status: 302, headers: { location: "https://elsewhere.example/api/address-proof" } });
    };
    expect(await confirm(redirecting).attach("ridge-walk.test")).toEqual({ error: "not_configured" });
    expect(calls).toHaveLength(1);
  });

  it("refuses the proof of another trip's hostname", async () => {
    await pendingTrip();
    const second = await h.call("POST", "/api/portal/trips", form({ address: "river-bend", name: "River Bend", people: [] }), ALEX);
    expect(second.status, second.text).toBe(201);
    const wrongTrip = async (url: string) => {
      const u = new URL(url);
      const r = await h.call("GET", u.pathname + u.search, undefined, { host: "river-bend.test" });
      return new Response(r.text, { status: r.status, headers: { "content-type": "application/json" } });
    };
    expect(await confirm(wrongTrip).attach("ridge-walk.test")).toEqual({ error: "not_configured" });
  });

  it("answers unavailable when there is no connection or no answer in time, and not_configured for a hostname that is no trip", async () => {
    await pendingTrip();
    expect(await confirm(unattachedFetch).attach("ridge-walk.test")).toEqual({ error: "unavailable" });
    const timedOut = async () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    };
    expect(await confirm(timedOut).attach("ridge-walk.test")).toEqual({ error: "unavailable" });
    let asked = 0;
    expect(await confirm(async () => (asked++, new Response("{}"))).attach("no-such-trip.test")).toEqual({ error: "not_configured" });
    expect(asked).toBe(0); // a hostname the engine did not make is never asked
  });
});

describe("a new trip from the portal to a working address", () => {
  const count = () => h.mail.all().filter((m) => m.to === "dana@example.com").length;

  it("waits as pending, then the owner's retry confirms the attached address, makes it live and sends the waiting invitations", async () => {
    let attached = false;
    const world = async (url: string, init: RequestInit) => (attached ? attachedFetch()(url, init) : unattachedFetch());
    setAttacher(confirmingAttacher(h.env, world));
    const made = await h.call("POST", "/api/portal/trips", form(), ALEX);
    expect(made.status, made.text).toBe(201);
    expect(made.json).toMatchObject({ status: "pending_address", invited: [], notInvited: [] });
    const id = made.json.id as string;
    expect(await row(id)).toEqual({ status: "pending_address", address_note: "unavailable" });
    expect(count()).toBe(0);

    expect((await h.call("POST", `/api/portal/trips/${id}/address`, {}, ALEX)).json.status).toBe("pending_address");
    expect((await h.call("POST", `/api/portal/trips/${id}/address`, {}, BLAIR)).status).toBe(404); // not its owner

    attached = true; // the hostname is attached in the dashboard
    const done = await h.call("POST", `/api/portal/trips/${id}/address`, {}, ALEX);
    expect(done.json).toMatchObject({ status: "live", invited: [{ name: "Dana", emailed: true }] });
    expect(await row(id)).toEqual({ status: "live", address_note: null });
    expect(count()).toBe(1);
    expect((await h.call("POST", `/api/portal/trips/${id}/address`, {}, ALEX)).json).toMatchObject({ status: "live", invited: [] });
    expect(count()).toBe(1);
  });

  it("a platform admin sees it pending with its address and age, and can check it", async () => {
    const id = await pendingTrip();
    const listed = (await h.call("GET", "/api/admin/trips", undefined, ALEX)).json.trips.find((t: { id: string }) => t.id === id);
    expect(listed).toMatchObject({ hostname: "ridge-walk.test", status: "pending_address", address_note: "not_configured" });
    expect(Date.parse(listed.created_at)).toBeGreaterThan(Date.now() - 60_000);

    let attached = false;
    setAttacher(confirmingAttacher(h.env, async (url, init) => (attached ? attachedFetch()(url, init) : unattachedFetch())));
    expect((await h.call("POST", `/api/admin/trips/${id}/address/check`, {}, ALEX)).json).toMatchObject({ status: "pending_address", invited: [] });
    expect(count()).toBe(0);
    attached = true;
    const ok = await h.call("POST", `/api/admin/trips/${id}/address/check`, {}, ALEX);
    expect(ok.json).toMatchObject({ status: "live", invited: [{ name: "Dana", emailed: true }] });
    expect(await row(id)).toEqual({ status: "live", address_note: null });
    expect(count()).toBe(1);
  });

  it("an admin can mark it attached when the check cannot pass: live, invitations sent, the forced step logged with the admin's account id", async () => {
    const id = await pendingTrip();
    setAttacher(confirmingAttacher(h.env, unattachedFetch));
    expect((await h.call("POST", `/api/admin/trips/${id}/address/attached`, {}, ALEX)).status).toBe(400); // no confirmation
    expect((await h.call("POST", `/api/admin/trips/${id}/address/attached`, { confirm: false }, ALEX)).status).toBe(400);
    expect(await row(id)).toMatchObject({ status: "pending_address" });

    const r = await h.call("POST", `/api/admin/trips/${id}/address/attached`, { confirm: true }, ALEX);
    expect(r.status, r.text).toBe(200);
    expect(r.json).toMatchObject({ status: "live", invited: [{ name: "Dana", emailed: true }] });
    expect(await row(id)).toEqual({ status: "live", address_note: null });
    expect(count()).toBe(1);
    const lines = (await h.db.prepare("SELECT level, fields FROM log_lines WHERE event='trip.address_forced'").all<{ level: string; fields: string }>()).results;
    expect(lines).toHaveLength(1);
    expect(lines[0].level).toBe("warn");
    expect(JSON.parse(lines[0].fields)).toEqual({ trip: id, by: "seed-alex" });
    // A trip that is live already is not forced again, and nothing more is sent.
    await h.call("POST", `/api/admin/trips/${id}/address/attached`, { confirm: true }, ALEX);
    expect(count()).toBe(1);
    expect((await h.db.prepare("SELECT COUNT(*) AS n FROM log_lines WHERE event='trip.address_forced'").first<{ n: number }>())!.n).toBe(1);
  });

  it("is for a platform admin only, and a trip nobody made through the form is not found", async () => {
    const id = await pendingTrip();
    for (const path of [`/api/admin/trips/${id}/address/check`, `/api/admin/trips/${id}/address/attached`]) {
      expect((await h.call("POST", path, { confirm: true }, BLAIR)).status, path).toBe(403);
      expect((await h.call("POST", path, { confirm: true }, { as: "nobody-at-all@example.com", host: PORTAL })).status, path).toBe(401);
    }
    expect(await row(id)).toMatchObject({ status: "pending_address" });
    expect((await h.call("POST", "/api/admin/trips/fixture/address/check", {}, ALEX)).status).toBe(404);
    expect((await h.call("POST", "/api/admin/trips/trip-000000000000/address/check", {}, ALEX)).status).toBe(404);
  });
});
