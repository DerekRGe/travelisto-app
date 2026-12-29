/**
 * The admin section's People routes (roadmap U.5b), through the real Worker in the Node harness: a platform admin who is not a member of a
 * trip changes a member's role, removes a member (softly), and invites to it, yet is still refused the trip's content; the last owner and
 * the last platform admin cannot be removed or turned off, also by two requests at once; a turned-off account cannot sign in and its
 * session stops working, and its rows stay; a sign-in that races with turning the account off gets no session that works (Q.1).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readTripSettings } from "../scripts/content-root";
import { type Browser, browser, lastCode, resendStub, type Sent } from "./test-browser";
import { ADMIN_TOKEN, createHarness, type Harness } from "./test-harness";

let h: Harness;
const PORTAL = "portal.test";
const SOLO = { id: "solo-people", host: "solo-people.test" };
const ADMIN = "alex@example.com"; // platform admin; not a member of SOLO

// A trip under the cookie's parent domain, so one real sign-in at the portal is also presented to a trip (roadmap Q.1).
const RACE = { id: "race-people", host: "race.example.test" };

beforeAll(async () => {
  h = await createHarness();
  await h.addTrip(SOLO.id, SOLO.host, { ...readTripSettings(), name: "Solo People" }, undefined, { members: false });
  await h.addTrip(RACE.id, RACE.host, { ...readTripSettings(), name: "Race People" }, undefined, { members: false });
}, 60_000);
afterAll(() => h?.dispose());
beforeEach(async () => {
  await h.reset();
  h.env.PORTAL_HOST = PORTAL;
  // SOLO: Blair owns it, Casey travels on it. Alex, the platform admin, is not on it.
  await h.db.batch(
    [
      ["Blair", "owner"],
      ["Casey", "traveler"],
    ].map(([name, role]) => h.db.prepare("INSERT INTO trip_members (trip_id,user_id,role,display_name,created_at) VALUES (?,?,?,?,?)").bind(SOLO.id, h.id(name), role, name, "2026-01-01T00:00:00.000Z")),
  );
});

const admin = (method: string, path: string, body?: unknown) => h.call(method, `/api/admin${path}`, body, { as: ADMIN, host: PORTAL });
const roleOn = async (name: string) => (await h.db.prepare("SELECT role, left_at FROM trip_members WHERE trip_id=? AND user_id=?").bind(SOLO.id, h.id(name)).first<{ role: string; left_at: string | null }>()) ?? null;
const CONTENT: [string, string][] = [
  ["GET", "/api/plan/draft"],
  ["GET", "/api/state"],
  ["GET", "/api/journal"],
  ["GET", "/api/img/x.jpg"],
];

describe("a platform admin and a trip's people", () => {
  it("changes a member's role on a trip it is not on, recorded with who, and still gets 403 from that trip's plan routes", async () => {
    const r = await admin("PATCH", `/trips/${SOLO.id}/members/${h.id("Casey")}`, { role: "follower" });
    expect(r.status, r.text).toBe(200);
    expect((await roleOn("Casey"))?.role).toBe("follower");
    expect((await h.db.prepare("SELECT actor, action, trip_id, target_id FROM admin_changes").all()).results).toEqual([{ actor: h.id("Alex"), action: "member_role", trip_id: SOLO.id, target_id: h.id("Casey") }]);
    for (const [m, p] of CONTENT) expect((await h.call(m, p, undefined, { as: ADMIN, host: SOLO.host })).status, `${m} ${p}`).toBe(403);
    expect((await admin("PATCH", `/trips/${SOLO.id}/members/${h.id("Mum")}`, { role: "owner" })).status).toBe(404); // not on this trip
  });

  it("removes a member softly: the row stays with left_at, and their next request is refused", async () => {
    expect((await h.call("GET", "/api/trip/settings", undefined, { as: "casey@example.com", host: SOLO.host })).status).toBe(200);
    expect((await admin("DELETE", `/trips/${SOLO.id}/members/${h.id("Casey")}`)).status).toBe(200);
    expect((await roleOn("Casey"))?.left_at).toEqual(expect.any(String));
    expect((await h.call("GET", "/api/trip/settings", undefined, { as: "casey@example.com", host: SOLO.host })).status).toBe(403);
  });

  it("invites an address to a trip, as an owner would, with the link at the trip's own address", async () => {
    h.mail.clear();
    const r = await admin("POST", `/trips/${SOLO.id}/invitations`, { email: "dana@example.com", role: "traveler", name: "Dana" });
    expect(r.status, r.text).toBe(200);
    expect(h.mail.link("dana@example.com")?.link).toMatch(new RegExp(`^http://${SOLO.host}/invite/`));
    expect(await h.db.prepare("SELECT role, invited_by FROM invitations WHERE trip_id=? AND email=?").bind(SOLO.id, "dana@example.com").first()).toEqual({ role: "traveler", invited_by: h.id("Alex") });
    expect((await admin("POST", `/trips/${SOLO.id}/invitations`, { email: "casey@example.com", role: "follower", name: "Casey" })).status).toBe(409); // already on it
  });

  it("lists every account with its grants, its trips and its role on each", async () => {
    const r = await admin("GET", "/people");
    const blair = r.json.accounts.find((a: { id: string }) => a.id === h.id("Blair"));
    expect(blair.trips).toEqual(expect.arrayContaining([{ trip_id: SOLO.id, trip_name: "Solo People", role: "owner" }]));
    expect(blair.off).toBe(false);
    expect(r.json.trips).toEqual(expect.arrayContaining([{ id: SOLO.id, name: "Solo People" }]));
    expect((await h.call("GET", "/api/admin/people", undefined, { as: "blair@example.com", host: PORTAL })).status).toBe(403);
  });
});

describe("the last owner and the last platform admin", () => {
  it("a trip's last owner cannot lose the role, be removed or be turned off", async () => {
    expect((await admin("PATCH", `/trips/${SOLO.id}/members/${h.id("Blair")}`, { role: "traveler" })).status).toBe(409);
    expect((await admin("DELETE", `/trips/${SOLO.id}/members/${h.id("Blair")}`)).status).toBe(409);
    const off = await admin("POST", `/accounts/${h.id("Blair")}/off`);
    expect(off.status).toBe(409);
    expect(off.json.code).toBe("last_owner");
    expect((await roleOn("Blair"))).toEqual({ role: "owner", left_at: null });
  });

  it("of two owners removed at once, exactly one is removed", async () => {
    await admin("PATCH", `/trips/${SOLO.id}/members/${h.id("Casey")}`, { role: "owner" });
    const [a, b] = await Promise.all([admin("DELETE", `/trips/${SOLO.id}/members/${h.id("Blair")}`), admin("DELETE", `/trips/${SOLO.id}/members/${h.id("Casey")}`)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const owners = await h.db.prepare("SELECT COUNT(*) AS n FROM trip_members WHERE trip_id=? AND role='owner' AND left_at IS NULL").bind(SOLO.id).first<{ n: number }>();
    expect(owners?.n).toBe(1);
  });

  it("an owner whose account is off does not count: the other owner is then the last one", async () => {
    await admin("PATCH", `/trips/${SOLO.id}/members/${h.id("Casey")}`, { role: "owner" });
    expect((await admin("POST", `/accounts/${h.id("Casey")}/off`)).status).toBe(200);
    expect((await admin("DELETE", `/trips/${SOLO.id}/members/${h.id("Blair")}`)).status).toBe(409);
    expect((await admin("POST", `/accounts/${h.id("Blair")}/off`)).status).toBe(409);
  });

  it("the last platform admin cannot be turned off or lose the grant, also by two requests at once", async () => {
    expect((await admin("POST", `/accounts/${h.id("Alex")}/off`)).json.code).toBe("last_admin");
    expect((await admin("DELETE", `/accounts/${h.id("Alex")}/grants?grant=platform.admin`)).status).toBe(409);
    // A second admin: then exactly one of two "turn off" requests at once may pass.
    await admin("PUT", `/accounts/${h.id("Casey")}/grants`, { grant: "platform.admin" });
    // Alex also owns the fixture trip alone: give it a second owner, so only the admin rule is in play.
    await h.db.prepare("UPDATE trip_members SET role='owner' WHERE trip_id='fixture' AND user_id=?").bind(h.id("Blair")).run();
    const token = { host: PORTAL, headers: { authorization: `Bearer ${ADMIN_TOKEN}` } };
    const [a, b] = await Promise.all([h.call("POST", `/api/admin/accounts/${h.id("Alex")}/off`, {}, token), h.call("POST", `/api/admin/accounts/${h.id("Casey")}/off`, {}, token)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const on = await h.db.prepare(`SELECT COUNT(*) AS n FROM account_grants WHERE "grant"='platform.admin' AND user_id NOT IN (SELECT user_id FROM account_disabled)`).first<{ n: number }>();
    expect(on?.n).toBe(1);
  });
});

describe("an account turned off", () => {
  let sent: Sent[];
  beforeEach(() => {
    sent = [];
    Object.assign(h.env, { COOKIE_DOMAIN: "example.test", PORTAL_HOST: "travelisto.example.test", BETTER_AUTH_SECRET: "test-only-secret-0123456789-abcdefghijklmnop", RESEND_API_KEY: "re_test_key", SIGN_IN_FROM: "Travelisto <a@mail.example.test>", DEV_USER_EMAIL: undefined });
    vi.spyOn(globalThis, "fetch").mockImplementation(resendStub(sent) as typeof fetch);
  });
  const restore = () => Object.assign(h.env, { COOKIE_DOMAIN: undefined, PORTAL_HOST: PORTAL, DEV_USER_EMAIL: ADMIN });
  const asOperator = (path: string) => h.call("POST", `/api/admin${path}`, {}, { host: "travelisto.example.test", scheme: "https", headers: { authorization: `Bearer ${ADMIN_TOKEN}` } });

  it("cannot sign in, its session stops working, and its rows stay", async () => {
    try {
      const PORTAL_HOST = "travelisto.example.test";
      const b = browser(h);
      await b.call("POST", "/api/auth/email-otp/send-verification-otp", { email: "casey@example.com", type: "sign-in" }, { host: PORTAL_HOST });
      expect((await b.call("POST", "/api/auth/sign-in/email-otp", { email: "casey@example.com", otp: lastCode(sent, "casey@example.com") }, { host: PORTAL_HOST })).status).toBe(200);
      expect((await b.call("GET", "/api/portal/trips", undefined, { host: PORTAL_HOST })).status).toBe(200);

      expect((await asOperator(`/accounts/${h.id("Casey")}/off`)).status).toBe(200);
      // The session it had stops working at once.
      expect((await b.call("GET", "/api/portal/trips", undefined, { host: PORTAL_HOST })).status).toBe(401);
      // No new code is sent (the answer is the one any address gets), and a code from before cannot start a session.
      const before = sent.length;
      const again = await b.call("POST", "/api/auth/email-otp/send-verification-otp", { email: "casey@example.com", type: "sign-in" }, { host: PORTAL_HOST });
      expect(again.status).toBe(200);
      expect(sent.length).toBe(before);
      // Its memberships and grants stay, by account id.
      expect((await roleOn("Casey"))?.left_at).toBeNull();
      expect(await h.db.prepare('SELECT id FROM "user" WHERE id=?').bind(h.id("Casey")).first()).toEqual({ id: h.id("Casey") });

      // On again: it can sign in.
      expect((await asOperator(`/accounts/${h.id("Casey")}/on`)).status).toBe(200);
      await b.call("POST", "/api/auth/email-otp/send-verification-otp", { email: "casey@example.com", type: "sign-in" }, { host: PORTAL_HOST });
      expect(sent.length).toBe(before + 1);
      expect((await b.call("POST", "/api/auth/sign-in/email-otp", { email: "casey@example.com", otp: lastCode(sent, "casey@example.com") }, { host: PORTAL_HOST })).status).toBe(200);
      expect((await h.db.prepare("SELECT action, actor FROM admin_changes ORDER BY at").all()).results).toEqual([
        { action: "account_off", actor: "admin-token" },
        { action: "account_on", actor: "admin-token" },
      ]);
    } finally {
      restore();
    }
  });

  it("a code asked for before it was turned off cannot sign it in", async () => {
    try {
      const PORTAL_HOST = "travelisto.example.test";
      const b = browser(h);
      await b.call("POST", "/api/auth/email-otp/send-verification-otp", { email: "casey@example.com", type: "sign-in" }, { host: PORTAL_HOST });
      const code = lastCode(sent, "casey@example.com");
      expect((await asOperator(`/accounts/${h.id("Casey")}/off`)).status).toBe(200);
      const r = await b.call("POST", "/api/auth/sign-in/email-otp", { email: "casey@example.com", otp: code }, { host: PORTAL_HOST });
      expect(r.status).toBe(403);
      expect((await b.call("GET", "/api/portal/trips", undefined, { host: PORTAL_HOST })).status).toBe(401);
    } finally {
      restore();
    }
  });
});

/**
 * Roadmap Q.1 (audit N1): a sign-in that passed the account check, then wrote its session after the account was turned off. Turning off
 * ends the sessions that exist; one written a moment later must not work either, on the portal, on a trip or in the admin section.
 * The sign-in is held at its session INSERT (no sleeps): the account is turned off meanwhile, then it carries on.
 */
describe("a sign-in that races with turning the account off", () => {
  let sent: Sent[];
  const PORTAL_HOST = "travelisto.example.test";
  beforeEach(async () => {
    sent = [];
    Object.assign(h.env, { COOKIE_DOMAIN: "example.test", PORTAL_HOST, BETTER_AUTH_SECRET: "test-only-secret-0123456789-abcdefghijklmnop", RESEND_API_KEY: "re_test_key", SIGN_IN_FROM: "Travelisto <a@mail.example.test>", DEV_USER_EMAIL: undefined });
    vi.spyOn(globalThis, "fetch").mockImplementation(resendStub(sent) as typeof fetch);
    // RACE: Blair owns it; Casey and Alex (the platform admin) travel on it.
    await h.db.batch(
      [
        ["Blair", "owner"],
        ["Casey", "traveler"],
        ["Alex", "traveler"],
      ].map(([name, role]) => h.db.prepare("INSERT INTO trip_members (trip_id,user_id,role,display_name,created_at) VALUES (?,?,?,?,?)").bind(RACE.id, h.id(name), role, name, "2026-01-01T00:00:00.000Z")),
    );
  });
  const restore = () => Object.assign(h.env, { COOKIE_DOMAIN: undefined, PORTAL_HOST: PORTAL, DEV_USER_EMAIL: ADMIN });
  const asOperator = (path: string) => h.call("POST", `/api/admin${path}`, {}, { host: PORTAL_HOST, scheme: "https", headers: { authorization: `Bearer ${ADMIN_TOKEN}` } });
  const sessionsOf = async (name: string) => (await h.db.prepare('SELECT COUNT(*) AS n FROM session WHERE "userId"=?').bind(h.id(name)).first<{ n: number }>())?.n;
  /** What a cookie gets: the portal's list, a trip's settings, the admin section and the library's own session answer. */
  const reach = async (b: Browser) => ({
    portal: (await b.call("GET", "/api/portal/trips", undefined, { host: PORTAL_HOST })).status,
    trip: (await b.call("GET", "/api/trip/settings", undefined, { host: RACE.host })).status,
    admin: (await b.call("GET", "/api/admin/people", undefined, { host: PORTAL_HOST })).status,
    session: (await b.call("GET", "/api/auth/get-session", undefined, { host: PORTAL_HOST })).json ?? null,
  });
  const signIn = async (b: Browser, email: string) => {
    await b.call("POST", "/api/auth/email-otp/send-verification-otp", { email, type: "sign-in" }, { host: PORTAL_HOST });
    return b.call("POST", "/api/auth/sign-in/email-otp", { email, otp: lastCode(sent, email) }, { host: PORTAL_HOST });
  };
  /** Ask for a code, start the sign-in, hold it at its session INSERT, run `meanwhile`, let it go, and return its answer. */
  const racedSignIn = async (b: Browser, email: string, meanwhile: () => Promise<void>) => {
    await b.call("POST", "/api/auth/email-otp/send-verification-otp", { email, type: "sign-in" }, { host: PORTAL_HOST });
    const held = h.hold(/insert into "session"/i);
    const pending = b.call("POST", "/api/auth/sign-in/email-otp", { email, otp: lastCode(sent, email) }, { host: PORTAL_HOST });
    await held.reached;
    await meanwhile();
    held.release();
    return pending;
  };

  it("a session written after the account was turned off works nowhere, and turning it on again needs a fresh sign-in", async () => {
    try {
      const b = browser(h);
      const r = await racedSignIn(b, "casey@example.com", async () => {
        expect((await asOperator(`/accounts/${h.id("Casey")}/off`)).status).toBe(200);
      });
      // Whatever the sign-in answered, the cookie it may have set opens nothing.
      expect(await reach(b)).toEqual({ portal: 401, trip: 401, admin: 401, session: null });
      expect([r.status, r.json?.code], r.text).toEqual([403, "ACCOUNT_OFF"]);
      expect(await sessionsOf("Casey")).toBe(0);

      // On again (the documented policy: the person signs in afresh). The raced cookie stays refused; a new sign-in works.
      expect((await asOperator(`/accounts/${h.id("Casey")}/on`)).status).toBe(200);
      expect(await reach(b)).toEqual({ portal: 401, trip: 401, admin: 401, session: null });
      const fresh = browser(h);
      expect((await signIn(fresh, "casey@example.com")).status).toBe(200);
      expect(await reach(fresh)).toMatchObject({ portal: 200, trip: 200, admin: 403 });
    } finally {
      restore();
    }
  });

  it("a platform admin turned off while another admin's account stays on: its raced session reaches no admin, portal or trip route", async () => {
    try {
      // A second admin whose account stays on, and a second owner for the fixture trip Alex owns, so turning Alex off is allowed.
      await h.db.prepare(`INSERT INTO account_grants (user_id,"grant",max_trips,granted_by,created_at) VALUES (?,'platform.admin',NULL,NULL,?) ON CONFLICT DO NOTHING`).bind(h.id("Casey"), "2026-01-01T00:00:00.000Z").run();
      await h.db.prepare("UPDATE trip_members SET role='owner' WHERE trip_id='fixture' AND user_id=?").bind(h.id("Blair")).run();

      const b = browser(h);
      const r = await racedSignIn(b, ADMIN, async () => {
        expect((await asOperator(`/accounts/${h.id("Alex")}/off`)).status).toBe(200);
      });
      expect(await reach(b)).toEqual({ portal: 401, trip: 401, admin: 401, session: null });
      expect([r.status, r.json?.code], r.text).toEqual([403, "ACCOUNT_OFF"]);
      expect(await sessionsOf("Alex")).toBe(0);
      // The other admin is still an admin whose account is on, and still gets in.
      const on = await h.db.prepare(`SELECT user_id FROM account_grants WHERE "grant"='platform.admin' AND user_id NOT IN (SELECT user_id FROM account_disabled)`).all<{ user_id: string }>();
      expect(on.results.map((x) => x.user_id)).toEqual([h.id("Casey")]);
      const other = browser(h);
      expect((await signIn(other, "casey@example.com")).status).toBe(200);
      expect((await reach(other)).admin).toBe(200);
    } finally {
      restore();
    }
  });

  it("a session row that outlived the turn-off is refused where it is presented, and stays ended when the account is turned on", async () => {
    try {
      const b = browser(h);
      expect((await signIn(b, "casey@example.com")).status).toBe(200);
      expect(await reach(b)).toMatchObject({ portal: 200, trip: 200 });
      // The account goes off without its sessions being ended: the state a raced session leaves, whatever made it.
      await h.db.prepare("INSERT INTO account_disabled (user_id, disabled_at, disabled_by) VALUES (?,?,?)").bind(h.id("Casey"), "2026-01-01T00:00:00.000Z", "test").run();
      expect(await sessionsOf("Casey")).toBe(1);
      expect(await reach(b)).toEqual({ portal: 401, trip: 401, admin: 401, session: null });
      // On again: that session does not come back to life.
      expect((await asOperator(`/accounts/${h.id("Casey")}/on`)).status).toBe(200);
      expect(await sessionsOf("Casey")).toBe(0);
      expect(await reach(b)).toEqual({ portal: 401, trip: 401, admin: 401, session: null });
    } finally {
      restore();
    }
  });
});
