/**
 * Real sign-in, end to end, with NO dev header: the emailed code through Better Auth, the session cookie on the parent domain,
 * invitation-only, the per-address cap, a failed send, and the rules that keep the development shortcuts out of a real deployment.
 * The mail service is a stub of Resend's HTTP API (the harness refuses every other outside request).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readTripSettings } from "../scripts/content-root";
import { createInvitation } from "./accounts";
import { cookiePolicy, createAuth, originAllowed } from "./auth-instance";
import { type Browser, browser, lastCode, resendStub, type Sent } from "./test-browser";
import { createHarness, type Harness } from "./test-harness";

const PARENT = "example.test";
const PORTAL = `travelisto.${PARENT}`;
const A = `trip-a.${PARENT}`;
const B = `trip-b.${PARENT}`;
const SEND = "/api/auth/email-otp/send-verification-otp";
const VERIFY = "/api/auth/sign-in/email-otp";
const SESSION_COOKIE = /^__Secure-better-auth\.session_token$/;

let h: Harness;
let sent: Sent[];

beforeAll(async () => {
  h = await createHarness();
  await h.addTrip("trip-a", A, readTripSettings(), undefined, { members: false });
  await h.addTrip("trip-b", B, readTripSettings(), undefined, { members: false });
});
afterAll(() => h.dispose());

beforeEach(async () => {
  await h.reset();
  sent = [];
  // A real deployment's shape: a cookie domain, a portal host, a mail key, no development shortcuts.
  Object.assign(h.env, { COOKIE_DOMAIN: PARENT, PORTAL_HOST: PORTAL, BETTER_AUTH_SECRET: "test-only-secret-0123456789-abcdefghijklmnop", RESEND_API_KEY: "re_test_key", SIGN_IN_FROM: "Travelisto <signin@mail.example.test>", DEV_USER_EMAIL: undefined });
  vi.spyOn(globalThis, "fetch").mockImplementation(resendStub(sent) as typeof fetch);
});

const invite = (email: string, over: Partial<Parameters<typeof createInvitation>[1]> = {}) =>
  createInvitation(h.env, { tripId: "trip-a", email, role: "follower", displayName: "Dana", invitedBy: "seed-alex", ...over });

async function signIn(b: Browser, email: string, host = PORTAL) {
  expect((await b.call("POST", SEND, { email, type: "sign-in" }, { host })).status).toBe(200);
  const code = lastCode(sent, email);
  expect(code, "a code was emailed").toMatch(/^\d{6}$/);
  return b.call("POST", VERIFY, { email, otp: code }, { host });
}

describe("sign-in by emailed code", () => {
  it("an invited address gets a code, signs in, and the one cookie works at the portal and at both trip addresses", async () => {
    const made = await invite("dana@example.com");
    expect(made.ok).toBe(true);
    const b = browser(h);
    const res = await signIn(b, "Dana@Example.com");
    expect(res.status).toBe(200);
    // The cookie: parent domain, __Secure-, HttpOnly, Secure, SameSite=Lax.
    const c = res.setCookies.find((x) => SESSION_COOKIE.test(x.name))!;
    expect(c, res.setCookies.map((x) => x.name).join()).toBeDefined();
    expect(c.attrs).toMatchObject({ domain: PARENT, secure: true, httponly: true, samesite: "Lax", path: "/" });
    // The email was sent through Resend with the key and the configured From, and names no trip.
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: "dana@example.com", from: "Travelisto <signin@mail.example.test>", authorization: "Bearer re_test_key" });
    // The code leads the subject, and both bodies go out holding the same code.
    const code = lastCode(sent, "dana@example.com")!;
    expect(sent[0].subject).toBe(`${code} is your Travelisto code`);
    expect(sent[0].html).toContain(`>${code}</td>`);

    // Accepting the invitation at trip A (the link's host) makes her a follower there.
    if (!made.ok) throw new Error("unreachable");
    const accepted = await b.call("POST", `/api/invitations/${made.token}/accept`, {}, { host: A });
    expect(accepted.status, accepted.text).toBe(200);
    expect(accepted.json).toMatchObject({ ok: true, role: "follower", name: "Dana", hostname: A });
    const me = await b.call("GET", "/api/me", undefined, { host: A });
    expect(me.status).toBe(200);
    expect(me.json).toMatchObject({ name: "Dana", email: "dana@example.com", role: "family" });
    // The same cookie is recognised at the second hostname and the portal: she is a stranger at B (403 not_on_trip, not 401).
    const other = await b.call("GET", "/api/me", undefined, { host: B });
    expect(other.status).toBe(403);
    expect(other.json.code).toBe("not_on_trip");
    const trips = await b.call("GET", "/api/portal/trips", undefined, { host: PORTAL });
    expect(trips.status).toBe(200);
    expect(trips.json.trips.map((t: { id: string; role: string }) => [t.id, t.role])).toEqual([["trip-a", "follower"]]);
    // Nobody signed in: 401, so the 403 above really did come from the session.
    expect((await browser(h).call("GET", "/api/me", undefined, { host: A })).status).toBe(401);
  });

  it("a tampered, unsigned or foreign-signed cookie is refused", async () => {
    await invite("dana@example.com");
    const b = browser(h);
    await signIn(b, "dana@example.com");
    expect((await b.call("GET", "/api/portal/trips", undefined, { host: PORTAL })).status).toBe(200);
    b.tamper(SESSION_COOKIE);
    expect((await b.call("GET", "/api/portal/trips", undefined, { host: PORTAL })).status).toBe(401);
    const bare = browser(h);
    bare.jar.push({ name: "__Secure-better-auth.session_token", value: "notasignedtoken", domain: PARENT, host: PORTAL, secure: true });
    expect((await bare.call("GET", "/api/portal/trips", undefined, { host: PORTAL })).status).toBe(401);
  });

  it("refuses a request from a foreign origin, a look-alike and the bare parent domain, and no code is sent", async () => {
    await invite("dana@example.com");
    const b = browser(h);
    for (const origin of ["https://evil.example.org", `https://${A}.evil.example.org`, `https://${PARENT}`]) {
      const r = await b.call("POST", SEND, { email: "dana@example.com", type: "sign-in" }, { host: PORTAL, origin });
      expect(r.status, origin).toBe(403);
    }
    expect(sent).toHaveLength(0);
    // And a signed-in session survives a cross-site sign-out attempt.
    await signIn(b, "dana@example.com");
    expect((await b.call("POST", "/api/auth/sign-out", {}, { host: A, origin: "https://evil.example.org" })).status).toBe(403);
    expect((await b.call("GET", "/api/portal/trips", undefined, { host: PORTAL })).status).toBe(200);
  });

  it("an address with no account and no invitation gets no code, no rows, and an answer identical to an invited one", async () => {
    await invite("dana@example.com");
    const b = browser(h);
    const invited = await b.call("POST", SEND, { email: "dana@example.com", type: "sign-in" }, { host: PORTAL });
    const stranger = await b.call("POST", SEND, { email: "nobody@example.com", type: "sign-in" }, { host: PORTAL });
    expect(stranger.status).toBe(invited.status);
    expect(stranger.text).toBe(invited.text);
    expect(sent.map((m) => m.to)).toEqual(["dana@example.com"]);
    const rows = async (sql: string) => (await h.db.prepare(sql).first<{ n: number }>())!.n;
    expect(await rows(`SELECT COUNT(*) AS n FROM "user" WHERE email='nobody@example.com'`)).toBe(0);
    expect(await rows(`SELECT COUNT(*) AS n FROM verification WHERE identifier LIKE '%nobody%'`)).toBe(0);
    // Guessing a code for the uninvited address creates nothing either.
    const guess = await b.call("POST", VERIFY, { email: "nobody@example.com", otp: "123456" }, { host: PORTAL });
    expect(guess.status).toBe(400);
    expect(await rows(`SELECT COUNT(*) AS n FROM "user" WHERE email='nobody@example.com'`)).toBe(0);
  });

  it("the account rule holds even if a code were minted another way: no pending invitation, no user row", async () => {
    const auth = createAuth(h.env, new Request(`https://${PORTAL}/api/auth/ok`), "test-only-secret-0123456789-abcdefghijklmnop");
    await expect(auth.api.signInEmailOTP({ body: { email: "ghost@example.com", otp: "000000" } })).rejects.toBeDefined();
    const n = (await h.db.prepare(`SELECT COUNT(*) AS n FROM "user" WHERE email='ghost@example.com'`).first<{ n: number }>())!.n;
    expect(n).toBe(0);
    // Straight at the library's own creation path with no invitation: refused by the hook (403), nothing stored.
    const ctx = await auth.$context;
    await expect(ctx.internalAdapter.createUser({ email: "ghost@example.com", name: "Ghost", emailVerified: true }, undefined as never)).rejects.toMatchObject({ status: "FORBIDDEN" });
    expect((await h.db.prepare(`SELECT COUNT(*) AS n FROM "user" WHERE email='ghost@example.com'`).first<{ n: number }>())!.n).toBe(0);
  });

  it("a wrong code is refused, three wrong tries kill the code, an expired code and a used code are refused", async () => {
    await invite("dana@example.com");
    const b = browser(h);
    await b.call("POST", SEND, { email: "dana@example.com", type: "sign-in" }, { host: PORTAL });
    const code = lastCode(sent, "dana@example.com")!;
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 3; i++) {
      const r = await b.call("POST", VERIFY, { email: "dana@example.com", otp: wrong }, { host: PORTAL, ip: `198.51.100.${i + 1}` });
      expect(r.status).toBe(400);
      expect(r.json.code).toBe("INVALID_OTP");
    }
    const dead = await b.call("POST", VERIFY, { email: "dana@example.com", otp: code }, { host: PORTAL, ip: "198.51.100.9" });
    expect(dead.status).toBe(403);
    expect(dead.json.code).toBe("TOO_MANY_ATTEMPTS");

    // Expired: a fresh code whose stored expiry has passed.
    await b.call("POST", SEND, { email: "dana@example.com", type: "sign-in" }, { host: PORTAL, ip: "198.51.100.20" });
    const code2 = lastCode(sent, "dana@example.com")!;
    await h.db.prepare("UPDATE verification SET expiresAt=?").bind(new Date(Date.now() - 1000).toISOString()).run();
    const late = await b.call("POST", VERIFY, { email: "dana@example.com", otp: code2 }, { host: PORTAL, ip: "198.51.100.21" });
    expect(late.status).toBe(400);
    expect(late.json.code).toBe("OTP_EXPIRED");

    // Single use: the same good code twice.
    await b.call("POST", SEND, { email: "dana@example.com", type: "sign-in" }, { host: PORTAL, ip: "198.51.100.30" });
    const code3 = lastCode(sent, "dana@example.com")!;
    expect((await b.call("POST", VERIFY, { email: "dana@example.com", otp: code3 }, { host: PORTAL, ip: "198.51.100.31" })).status).toBe(200);
    const again = await browser(h).call("POST", VERIFY, { email: "dana@example.com", otp: code3 }, { host: PORTAL, ip: "198.51.100.32" });
    expect(again.status).toBe(400);
  }, 20_000); // ten sign-in requests in a row: about 5 s on this machine, more on a loaded one

  it("caps code requests per address, and answers a capped request exactly like any other", { timeout: 40_000 }, async () => {
    await invite("dana@example.com");
    const b = browser(h);
    const answers: { status: number; text: string }[] = [];
    // A different client address each time, so the per-address limiter (3 a minute) is not what stops it.
    for (let i = 0; i < 7; i++) {
      const r = await b.call("POST", SEND, { email: "dana@example.com", type: "sign-in" }, { host: PORTAL, ip: `203.0.113.${100 + i}` });
      answers.push({ status: r.status, text: r.text });
    }
    expect(new Set(answers.map((a) => `${a.status}:${a.text}`)).size).toBe(1); // the sixth and seventh look like the first
    expect(sent).toHaveLength(5); // five went out, then nothing more in the hour
    // An uninvited address is counted the same and answers the same.
    for (let i = 0; i < 7; i++) {
      const r = await b.call("POST", SEND, { email: "nobody@example.com", type: "sign-in" }, { host: PORTAL, ip: `203.0.113.${120 + i}` });
      expect(`${r.status}:${r.text}`).toBe(`${answers[0].status}:${answers[0].text}`);
    }
    // The limiter's table holds a hash, never the address.
    const keys = (await h.db.prepare("SELECT key FROM api_rate_limits WHERE key LIKE 'code:%'").all<{ key: string }>()).results.map((r) => r.key);
    expect(keys.length).toBe(2);
    expect(keys.join()).not.toMatch(/example\.com/);
  });

  it("limits the library's own per-address rate (the fourth request in a minute from one client)", async () => {
    await invite("dana@example.com");
    const b = browser(h);
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await b.call("POST", SEND, { email: `x${i}@example.com`, type: "sign-in" }, { host: PORTAL, ip: "203.0.113.55" })).status);
    expect(statuses).toEqual([200, 200, 200, 429]);
  });

  it("when the mail service refuses or cannot be reached the person is told, never shown success", async () => {
    await invite("dana@example.com");
    const b = browser(h);
    for (const respond of [() => new Response("rate limited", { status: 429 }), () => new Response("boom", { status: 500 }), () => Promise.reject(new TypeError("network down"))]) {
      vi.spyOn(globalThis, "fetch").mockImplementation(resendStub(sent, respond as () => Response) as typeof fetch);
      const r = await b.call("POST", SEND, { email: "dana@example.com", type: "sign-in" }, { host: PORTAL, ip: `203.0.113.${200 + Math.floor(Math.random() * 50)}` });
      expect(r.status).toBe(503);
      expect(r.json.code).toBe("SEND_FAILED");
    }
    expect(sent).toHaveLength(0);
  });

  it("serves only the four routes the sign-in page and the app use", async () => {
    const b = browser(h);
    for (const [m, p] of [["POST", "/api/auth/sign-up/email"], ["POST", "/api/auth/sign-in/email"], ["POST", "/api/auth/forget-password/email-otp"], ["POST", "/api/auth/email-otp/reset-password"], ["GET", "/api/auth/sign-in/magic-link"], ["POST", "/api/auth/change-email"]] as const)
      expect((await b.call(m, p, m === "POST" ? {} : undefined, { host: PORTAL })).status, p).toBe(404);
  });

  it("sign-out ends the session at once, and removing a member ends their access on the very next request", async () => {
    await invite("dana@example.com");
    const made = await invite("erin@example.com", { displayName: "Erin" });
    const b = browser(h);
    const e = browser(h);
    await signIn(b, "dana@example.com");
    await signIn(e, "erin@example.com");
    if (!made.ok) throw new Error("unreachable");
    expect((await e.call("POST", `/api/invitations/${made.token}/accept`, {}, { host: A })).status).toBe(200);
    expect((await e.call("GET", "/api/me", undefined, { host: A })).status).toBe(200);
    await h.db.prepare("DELETE FROM trip_members WHERE display_name='Erin'").run();
    expect((await e.call("GET", "/api/me", undefined, { host: A })).status).toBe(403); // a valid session, no membership
    expect((await b.call("POST", "/api/auth/sign-out", {}, { host: PORTAL })).status).toBe(200);
    expect((await b.call("GET", "/api/portal/trips", undefined, { host: PORTAL })).status).toBe(401);
    expect((await h.db.prepare("SELECT COUNT(*) AS n FROM session").first<{ n: number }>())!.n).toBe(1); // only Erin's remains
  });

  it("without BETTER_AUTH_SECRET (outside development) sign-in answers 503 and no session is accepted", async () => {
    h.env.BETTER_AUTH_SECRET = undefined;
    const r = await browser(h).call("POST", SEND, { email: "dana@example.com", type: "sign-in" }, { host: PORTAL });
    expect(r.status).toBe(503);
    expect(sent).toHaveLength(0);
  });
});

describe("the cookie", () => {
  const env = (over: Record<string, string | undefined>) => over as { COOKIE_DOMAIN?: string };
  it("a deployment (a cookie domain) always gets a Secure cookie on the parent domain, whatever the request's scheme", () => {
    for (const scheme of ["https", "http"]) {
      expect(cookiePolicy(env({ COOKIE_DOMAIN: PARENT }), new URL(`${scheme}://${A}/`))).toEqual({ secure: true, domain: PARENT });
      expect(cookiePolicy(env({ COOKIE_DOMAIN: `.${PARENT.toUpperCase()}` }), new URL(`${scheme}://${PORTAL}/`))).toEqual({ secure: true, domain: PARENT });
    }
  });
  it("a host outside the cookie domain gets a host-only cookie, still Secure", () => {
    expect(cookiePolicy(env({ COOKIE_DOMAIN: PARENT }), new URL("https://trip.elsewhere.test/"))).toEqual({ secure: true, domain: undefined });
    expect(cookiePolicy(env({ COOKIE_DOMAIN: PARENT }), new URL(`https://not${PARENT}/`))).toEqual({ secure: true, domain: undefined });
  });
  it("only plain http with no cookie domain (this machine) gets a non-Secure cookie", () => {
    expect(cookiePolicy(env({}), new URL("http://127.0.0.1:4173/"))).toEqual({ secure: false, domain: undefined });
    expect(cookiePolicy(env({}), new URL("https://trip.example.test/"))).toEqual({ secure: true, domain: undefined });
  });
  it("a production-shaped request never receives a non-Secure session cookie (checked on the real response)", async () => {
    await invite("dana@example.com");
    for (const scheme of ["https", "http"] as const) {
      const b = browser(h);
      await b.call("POST", SEND, { email: "dana@example.com", type: "sign-in" }, { host: PORTAL, scheme, ip: `203.0.113.${scheme === "https" ? 61 : 62}` });
      const r = await b.call("POST", VERIFY, { email: "dana@example.com", otp: lastCode(sent, "dana@example.com") }, { host: PORTAL, scheme, ip: `203.0.113.${scheme === "https" ? 63 : 64}` });
      expect(r.status).toBe(200);
      const cookies = r.setCookies.filter((c) => /session_token/.test(c.name));
      expect(cookies.length).toBeGreaterThan(0);
      for (const c of cookies) expect(c.attrs.secure, c.raw).toBe(true);
    }
  });
  it("building the library per request is cheap", () => {
    const req = new Request(`https://${PORTAL}/api/auth/ok`);
    createAuth(h.env, req, "x".repeat(40)); // warm
    const t0 = performance.now();
    for (let i = 0; i < 50; i++) createAuth(h.env, req, "x".repeat(40));
    const each = (performance.now() - t0) / 50;
    console.info(`createAuth: ${each.toFixed(2)} ms per instance (Node, 50 runs)`);
    expect(each).toBeLessThan(25);
  });
});

describe("the development shortcuts are closed in a deployment", () => {
  it("the dev header, the dev cookie and the dev mail route are ignored when a cookie domain is set, and on a public hostname", async () => {
    h.env.DEV_USER_EMAIL = "alex@example.com";
    // Cookie domain set: closed.
    expect((await h.call("GET", "/api/me", undefined, { host: A, as: "alex@example.com" })).status).toBe(401);
    expect((await h.call("GET", "/api/dev/mail", undefined, { host: A })).status).toBe(404);
    // No cookie domain, but a public hostname: closed too.
    h.env.COOKIE_DOMAIN = undefined;
    await h.addTrip("public-trip", "plan.example.com", readTripSettings());
    const open = await h.call("GET", "/api/me", undefined, { host: "plan.example.com", scheme: "https", as: "alex@example.com" });
    expect(open.status).toBe(401);
    expect((await h.call("GET", "/api/dev/mail", undefined, { host: "plan.example.com", scheme: "https" })).status).toBe(404);
    expect((await h.call("GET", "/content/content.json", undefined, { host: "plan.example.com", scheme: "https", headers: { "x-dev-user": "alex@example.com" } })).status).toBe(401);
    // Local development (loopback, no cookie domain, the variable set): open.
    h.env.DEV_USER_EMAIL = "alex@example.com";
    expect((await h.call("GET", "/api/me", undefined, { host: "trip.test", as: "alex@example.com" })).status).toBe(200);
    expect((await h.call("GET", "/api/dev/mail", undefined, { host: "trip.test" })).status).toBe(200);
  });
});

describe("the sign-in routes' own origin rule (behind the one in worker/same-origin.ts)", () => {
  it("knows this address, the portal and the parent domain's https subdomains, and nothing else", () => {
    const env = { COOKIE_DOMAIN: PARENT, PORTAL_HOST: PORTAL };
    const at = new URL(`https://${A}/api/auth/sign-out`);
    for (const o of [null, `https://${A}`, `https://${PORTAL}`, `https://${B}`]) expect(originAllowed(env, at, o), String(o)).toBe(true);
    for (const o of ["https://evil.example.org", `https://${A}.evil.example.org`, `http://${B}`, `https://${PARENT}`, "null"]) expect(originAllowed(env, at, o), o).toBe(false);
  });
});
