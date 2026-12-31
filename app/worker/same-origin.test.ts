/** A write another origin's page sends goes nowhere, on every route of both `/api` apps (worker/same-origin.ts), and plain http reaches no route. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readTripSettings } from "../scripts/content-root";
import { createInvitation } from "./accounts";
import { app, portalApp } from "./api-apps";
import { crossOriginWrite } from "./same-origin";
import { browser, lastCode, resendStub, type Browser, type Sent } from "./test-browser";
import { createHarness, type Harness } from "./test-harness";

const PARENT = "example.test";
const TRIP = `trip-a.${PARENT}`;
const PORTAL = `travelisto.${PARENT}`;
const SIBLING = `https://other.${PARENT}`;
let h: Harness;
let owner: Browser;

beforeAll(async () => {
  h = await createHarness();
  await h.addTrip("trip-a", TRIP, { ...readTripSettings(), name: "Alpha Trip" }, undefined, { members: false });
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  const sent: Sent[] = [];
  Object.assign(h.env, { COOKIE_DOMAIN: PARENT, PORTAL_HOST: PORTAL, BETTER_AUTH_SECRET: "test-only-secret-0123456789-abcdefghijklmnop", RESEND_API_KEY: "re_test_key", SIGN_IN_FROM: "Travelisto <a@mail.example.test>", DEV_USER_EMAIL: undefined });
  vi.spyOn(globalThis, "fetch").mockImplementation(resendStub(sent) as typeof fetch);
  const made = await createInvitation(h.env, { tripId: "trip-a", email: "dana@example.com", role: "owner", displayName: "Dana", invitedBy: "seed-alex" });
  if (!made.ok) throw new Error("invitation");
  owner = browser(h);
  await owner.call("POST", "/api/auth/email-otp/send-verification-otp", { email: "dana@example.com", type: "sign-in" }, { host: PORTAL });
  expect((await owner.call("POST", "/api/auth/sign-in/email-otp", { email: "dana@example.com", otp: lastCode(sent, "dana@example.com") }, { host: PORTAL })).status).toBe(200);
  expect((await owner.call("POST", `/api/invitations/${made.token}/accept`, {}, { host: TRIP })).status).toBe(200);
});

const writes = (a: typeof app) => {
  const seen = new Map(a.routes.filter((r) => !["GET", "ALL", "HEAD"].includes(r.method)).map((r) => [`${r.method} ${r.path}`, r]));
  return [...seen.values()].map((r) => [r.method, r.path.replace(/:\w+(\{[^}]*\})?/g, "x").replace("*", "sign-out")] as const);
};

describe("a write from another origin", () => {
  it("is refused on every route of the trip's app and the portal's, with the owner's own cookie", { timeout: 60_000 }, async () => {
    for (const [a, host] of [[app, TRIP], [portalApp, PORTAL]] as const) {
      const all = writes(a);
      expect(all.length).toBeGreaterThan(10);
      for (const [m, p] of all) {
        const r = await owner.call(m, p, undefined, { host, origin: SIBLING });
        expect([r.status, r.json?.code], `${m} ${host}${p}`).toEqual([403, "INVALID_ORIGIN"]);
      }
    }
  });

  it("changes nothing: the booking address and the plan's versions stay as they were", async () => {
    const token = () => h.db.prepare("SELECT booking_token AS t FROM trips WHERE id='trip-a'").first<{ t: string | null }>();
    const before = await token();
    for (const origin of [SIBLING, "https://evil.example.org", `https://${PORTAL}`, `http://${TRIP}`, "null"]) for (const p of ["/api/booking-address/rotate", "/api/plan/publish"]) expect((await owner.call("POST", p, undefined, { host: TRIP, origin })).status, `${origin} ${p}`).toBe(403);
    expect(await token()).toEqual(before);
    expect((await h.tripDbFor("trip-a").prepare("SELECT COUNT(*) AS n FROM plan_versions").first<{ n: number }>())!.n).toBe(0);
    // The same requests from the trip's own page work.
    expect((await owner.call("POST", "/api/booking-address/rotate", undefined, { host: TRIP })).status).toBe(200);
  });
});

describe("crossOriginWrite", () => {
  const on = (method: string, headers: Record<string, string> = {}) => crossOriginWrite(new Request("https://trip.example.com/api/x", { method, headers }));
  it("judges a request with no Origin by Sec-Fetch-Site, and lets a command-line client through", () => {
    expect(on("POST")).toBe(false);
    expect(on("POST", { "sec-fetch-site": "same-origin" })).toBe(false);
    expect(on("POST", { "sec-fetch-site": "same-site" })).toBe(true);
    expect(on("DELETE", { "sec-fetch-site": "cross-site" })).toBe(true);
  });
  it("needs the exact origin, and leaves reads alone", () => {
    expect(on("POST", { origin: "https://trip.example.com" })).toBe(false);
    expect(on("POST", { origin: "https://trip.example.com:8443" })).toBe(true);
    expect(on("GET", { origin: "https://other.example.com" })).toBe(false);
  });
});

it("plain http to a deployed address never reaches the trip lookup or a route", async () => {
  await h.addTrip("public-trip", "trip.example.com", readTripSettings());
  const token = () => h.db.prepare("SELECT booking_token AS t FROM trips WHERE id='public-trip'").first();
  const before = await token();
  const w = await h.call("POST", "/api/booking-address/rotate", undefined, { host: "trip.example.com", scheme: "http" });
  expect([w.status, w.json]).toEqual([403, { error: "Use https" }]);
  expect(await token()).toEqual(before);
  const r = await h.call("GET", "/itinerary", undefined, { host: "trip.example.com", scheme: "http" });
  expect([r.status, r.headers.get("location")]).toEqual([301, "https://trip.example.com/itinerary"]);
  expect((await h.call("GET", "/", undefined, { host: "trip.example.com", scheme: "https" })).headers.get("strict-transport-security")).toBeTruthy();
});
