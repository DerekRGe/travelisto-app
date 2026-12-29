/**
 * Architecture §10, the isolation check for accounts: a member of trip A, signed in for real (a valid session cookie, no dev
 * header), who asks for trip B's address is refused on EVERY class of request (API, files, content, manifest, pages), and trip
 * B's database is never even addressed. The same check against real Durable Objects is worker/trip-db/isolation.test.ts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readTripSettings } from "../scripts/content-root";
import { createInvitation } from "./accounts";
import { browser, lastCode, resendStub, type Browser, type Sent } from "./test-browser";
import { createHarness, type Harness } from "./test-harness";

const PARENT = "example.test";
const A = `trip-a.${PARENT}`;
const B = `trip-b.${PARENT}`;
const PORTAL = `travelisto.${PARENT}`;
let h: Harness;
let sent: Sent[];

beforeAll(async () => {
  h = await createHarness();
  await h.addTrip("trip-a", A, { ...readTripSettings(), name: "Alpha Trip" }, undefined, { members: false });
  await h.addTrip("trip-b", B, { ...readTripSettings(), name: "Beta Trip" }, undefined, { members: false });
});
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  sent = [];
  Object.assign(h.env, { COOKIE_DOMAIN: PARENT, PORTAL_HOST: PORTAL, BETTER_AUTH_SECRET: "test-only-secret-0123456789-abcdefghijklmnop", RESEND_API_KEY: "re_test_key", SIGN_IN_FROM: "Travelisto <a@mail.example.test>", DEV_USER_EMAIL: undefined });
  vi.spyOn(globalThis, "fetch").mockImplementation(resendStub(sent) as typeof fetch);
});

/** Dana: a real sign-in with a code, then a member of trip A only (as a given role). */
async function danaOfA(role: "owner" | "traveler" | "follower"): Promise<Browser> {
  const made = await createInvitation(h.env, { tripId: "trip-a", email: "dana@example.com", role, displayName: "Dana", invitedBy: "seed-alex" });
  if (!made.ok) throw new Error("invitation");
  const b = browser(h);
  await b.call("POST", "/api/auth/email-otp/send-verification-otp", { email: "dana@example.com", type: "sign-in" }, { host: PORTAL });
  expect((await b.call("POST", "/api/auth/sign-in/email-otp", { email: "dana@example.com", otp: lastCode(sent, "dana@example.com") }, { host: PORTAL })).status).toBe(200);
  expect((await b.call("POST", `/api/invitations/${made.token}/accept`, {}, { host: A })).status).toBe(200);
  return b;
}

// One representative of each class of request a trip address serves (the icons are public on purpose: they carry only colours and the seal's letters).
const API: [string, string, unknown?][] = [
  ["GET", "/api/me"],
  ["GET", "/api/state"],
  ["GET", "/api/plan/private"],
  ["GET", "/api/plan/draft"],
  ["PUT", "/api/plan/items/planted-at-the-wrong-trip", { kind: "place", data: { id: "planted-at-the-wrong-trip" } }],
  ["PUT", "/api/plan/source", {}],
  ["POST", "/api/plan/check", {}],
  ["POST", "/api/plan/publish", {}],
  ["GET", "/api/plan/versions"],
  ["GET", "/api/plan/versions/1"],
  ["GET", "/api/plan/versions/1/files/source"],
  ["GET", "/api/plan/changes?version=draft"],
  ["POST", "/api/plan/versions/1/restore", { discard: true }],
  ["POST", "/api/plan/draft/reset", {}],
  ["GET", "/api/family"],
  ["GET", "/api/journal"],
  ["GET", "/api/trip/settings"],
  ["GET", "/api/trip/members"],
  ["GET", "/api/trip/invitations"],
  ["GET", "/api/trip/documents"],
  ["PATCH", "/api/trip/documents/planted-at-the-wrong-trip", { topic: null }],
  ["POST", "/api/backlog", { type: "idea", title: "Planted at the wrong trip" }],
  ["POST", "/api/trip/invitations", { email: "x@example.com", role: "follower", name: "X" }],
  ["PUT", "/api/group-rules", { proposal_rule: "majority" }],
  ["PUT", "/api/bookings/party", { item_id: "planted-at-the-wrong-trip", traveler_ids: ["planted"] }],
  ["GET", "/api/notify"],
  ["GET", "/api/catalogue/places?q=a"],
  ["GET", "/api/catalogue/places/cp-0123456789"],
  ["POST", "/api/catalogue/places", { kind: "sight", name_en: "Planted", lat: 1, lng: 1 }],
  ["POST", "/api/availability", { date: "2027-02-11", start: "09:00", end: "17:00", reason: "Planted at the wrong trip" }],
  // An owner of A entering hours for one of B's travelers (decided 2026-12-09): refused like every other write.
  ["POST", "/api/availability", { date: "2027-02-11", start: "09:00", end: "17:00", reason: "Planted for someone", user_id: "seed-blair" }],
  ["PATCH", "/api/availability/av-plantedatwrongtrip", { end: "12:00" }],
  ["DELETE", "/api/availability/av-plantedatwrongtrip"],
  ["POST", "/api/photo-requests", { item_id: "planted-at-the-wrong-trip", reason: "Planted at the wrong trip" }],
  ["DELETE", "/api/photo-requests/pr-plantedatwrongtrip"],
];
const FILES: [string, string][] = [
  ["GET", "/api/attachments/anything"],
  ["GET", "/api/img/abcdef012345-t.webp"],
  ["GET", "/api/journal/photos/anything"],
  ["GET", "/api/trip/documents/anything/files/en/v/1"],
];
const CONTENT = ["/content/content.json", "/content/family.json", "/content/pages.json", "/content/es-MX/content.json", "/content/private.json"];
const PAGES = ["/", "/index.html", "/itinerary", "/manifest.webmanifest", "/sw.js"];

describe("a member of trip A, with a valid session, at trip B's address", () => {
  for (const role of ["owner", "traveler", "follower"] as const) {
    it(`as ${role}: refused on every route class, no database of B addressed, nothing written there`, { timeout: process.env.CI ? 180_000 : 60_000 }, async () => {
      const b = await danaOfA(role);
      // The session really is valid, and really is a member of A.
      expect((await b.call("GET", "/api/me", undefined, { host: A })).status).toBe(200);
      const before = h.tripDbsTouched().filter((id) => id === "trip-b");

      for (const [m, p, body] of API) {
        const r = await b.call(m, p, body, { host: B });
        expect(r.status, `${m} ${p}`).toBe(403);
        expect(r.text, `${m} ${p}`).not.toContain("Beta Trip");
      }
      for (const [m, p] of FILES) expect((await b.call(m, p, undefined, { host: B })).status, `${m} ${p}`).toBe(403);
      for (const p of CONTENT) expect((await b.call("GET", p, undefined, { host: B })).status, p).toBeOneOf([403, 404]); // private.json is never served as a file at all
      for (const p of PAGES) {
        const r = await b.call("GET", p, undefined, { host: B, headers: { "sec-fetch-mode": "navigate", accept: "text/html" } });
        expect(r.status, p).toBe(403);
        expect(r.text, p).not.toContain("Beta Trip");
        expect(r.text, p).not.toContain(readTripSettings().shortName);
      }
      // The same request without a session is a 401, so the 403s above are the membership check and nothing else.
      expect((await browser(h).call("GET", "/api/me", undefined, { host: B })).status).toBe(401);

      // Trip B's database was never opened for any of it, and nothing of B changed.
      expect(h.tripDbsTouched().filter((id) => id === "trip-b")).toEqual(before);
      expect(h.tripDbsTouched()).not.toContain("trip-b");
      expect((await h.tripDbFor("trip-b").prepare("SELECT COUNT(*) AS n FROM backlog").first<{ n: number }>())!.n).toBe(0);
    });
  }

  it("A's own address still works for the same cookie, and the portal lists only A", async () => {
    const b = await danaOfA("traveler");
    expect((await b.call("GET", "/api/state", undefined, { host: A })).status).toBe(200);
    const trips = await b.call("GET", "/api/portal/trips", undefined, { host: PORTAL });
    expect(trips.json.trips.map((t: { id: string }) => t.id)).toEqual(["trip-a"]);
    expect(trips.text).not.toContain("Beta Trip");
    expect(trips.text).not.toContain(B);
  });

  it("a member who is added to B afterwards gets in at once, and one who is removed is out at once", async () => {
    const b = await danaOfA("follower");
    expect((await b.call("GET", "/api/me", undefined, { host: B })).status).toBe(403);
    await h.db.prepare("INSERT INTO trip_members (trip_id,user_id,role,display_name,created_at) SELECT 'trip-b', id, 'traveler', 'Dana', 't' FROM \"user\" WHERE email='dana@example.com'").run();
    expect((await b.call("GET", "/api/me", undefined, { host: B })).json).toMatchObject({ name: "Dana", role: "traveler" });
    await h.db.prepare("DELETE FROM trip_members WHERE trip_id='trip-b'").run();
    expect((await b.call("GET", "/api/me", undefined, { host: B })).status).toBe(403);
  });
});
