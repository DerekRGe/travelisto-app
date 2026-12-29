/**
 * The sign-in check (Turnstile, decided 2026-12-06): a code request without a token Cloudflare accepts for this hostname is refused
 * before Better Auth runs, so nothing is written (neither rate-limit table counts it) and no mail goes out. Off until both keys are
 * set; siteverify that cannot answer fails closed. Siteverify and the mail service are stubs: the harness refuses every other
 * outside request.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readTripSettings } from "../scripts/content-root";
import { createInvitation } from "./accounts";
import { browser, lastCode, resendStub, type Sent } from "./test-browser";
import { createHarness, type Harness } from "./test-harness";

const PARENT = "example.test";
const PORTAL = `travelisto.${PARENT}`;
const A = `trip-a.${PARENT}`;
const SEND = "/api/auth/email-otp/send-verification-otp";
const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const KEYS = { TURNSTILE_SITE_KEY: "test-site-key", TURNSTILE_SECRET: "test-only-turnstile-secret" };

let h: Harness;
let sent: Sent[];
/** What siteverify was asked, and how it answers this test. */
let asked: URLSearchParams[];
let siteverify: (form: URLSearchParams) => Response | Promise<Response>;

beforeAll(async () => {
  h = await createHarness();
  await h.addTrip("trip-a", A, readTripSettings(), undefined, { members: false });
});
afterAll(() => h.dispose());

beforeEach(async () => {
  await h.reset();
  sent = [];
  asked = [];
  siteverify = (f) => Response.json({ success: f.get("response") === "good-token", hostname: PORTAL, "error-codes": [] });
  Object.assign(h.env, {
    COOKIE_DOMAIN: PARENT,
    PORTAL_HOST: PORTAL,
    BETTER_AUTH_SECRET: "test-only-secret-0123456789-abcdefghijklmnop",
    RESEND_API_KEY: "re_test_key",
    SIGN_IN_FROM: "Travelisto <signin@mail.example.test>",
    DEV_USER_EMAIL: undefined,
    TURNSTILE_SITE_KEY: undefined,
    TURNSTILE_SECRET: undefined,
  });
  const mail = resendStub(sent);
  vi.spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === SITEVERIFY) {
      const form = new URLSearchParams(init?.body instanceof URLSearchParams ? init.body : String(init?.body ?? ""));
      asked.push(form);
      return siteverify(form);
    }
    return mail(input, init);
  }) as typeof fetch);
});

const invite = (email: string) => createInvitation(h.env, { tripId: "trip-a", email, role: "follower", displayName: "Dana", invitedBy: "seed-alex" });
const count = async (sql: string) => (await h.db.prepare(sql).first<{ n: number }>())!.n;
/** Nothing a code request writes: the per-address cap's rows, Better Auth's limiter rows, a stored code. */
async function nothingWritten() {
  expect(await count("SELECT COUNT(*) AS n FROM api_rate_limits WHERE key LIKE 'code:%'"), "per-address cap rows").toBe(0);
  expect(await count('SELECT COUNT(*) AS n FROM "rateLimit"'), "Better Auth limiter rows").toBe(0);
  expect(await count("SELECT COUNT(*) AS n FROM verification"), "stored codes").toBe(0);
  expect(sent, "mail sent").toHaveLength(0);
}

describe("the sign-in check on a code request", () => {
  it("(a) with the keys unset, a code request with no token works as before", async () => {
    await invite("dana@example.com");
    const r = await browser(h).call("POST", SEND, { email: "dana@example.com", type: "sign-in" }, { host: PORTAL, ip: "203.0.113.1" });
    expect(r.status, r.text).toBe(200);
    expect(lastCode(sent, "dana@example.com")).toMatch(/^\d{6}$/);
    expect(asked).toHaveLength(0);
    // What a request that gets through writes: the rows the refused requests below must not.
    expect(await count("SELECT COUNT(*) AS n FROM api_rate_limits WHERE key LIKE 'code:%'")).toBeGreaterThan(0);
    expect(await count('SELECT COUNT(*) AS n FROM "rateLimit"')).toBeGreaterThan(0);
  });

  it("(a) with only one of the two keys set, the check is still off", async () => {
    await invite("dana@example.com");
    for (const half of [{ TURNSTILE_SITE_KEY: KEYS.TURNSTILE_SITE_KEY }, { TURNSTILE_SECRET: KEYS.TURNSTILE_SECRET }]) {
      Object.assign(h.env, { TURNSTILE_SITE_KEY: undefined, TURNSTILE_SECRET: undefined, ...half });
      const r = await browser(h).call("POST", SEND, { email: "dana@example.com", type: "sign-in" }, { host: PORTAL, ip: `203.0.113.${Object.keys(half)[0].length}` });
      expect(r.status, JSON.stringify(half)).toBe(200);
    }
    expect(asked).toHaveLength(0);
    expect(sent).toHaveLength(2);
  });

  it("(b) on, a request with no token is refused 403 CHALLENGE_FAILED, and nothing is written or mailed", async () => {
    Object.assign(h.env, KEYS);
    await invite("dana@example.com");
    const r = await browser(h).call("POST", SEND, { email: "dana@example.com", type: "sign-in" }, { host: PORTAL, ip: "203.0.113.2" });
    expect(r.status).toBe(403);
    expect(r.json.code).toBe("CHALLENGE_FAILED");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(asked, "no token: siteverify is not even asked").toHaveLength(0);
    await nothingWritten();
  });

  it("(c) on, a token siteverify rejects is refused 403, and nothing is written or mailed", async () => {
    Object.assign(h.env, KEYS);
    await invite("dana@example.com");
    const r = await browser(h).call("POST", SEND, { email: "dana@example.com", type: "sign-in", turnstileToken: "bad-token" }, { host: PORTAL, ip: "203.0.113.3" });
    expect(r.status).toBe(403);
    expect(r.json.code).toBe("CHALLENGE_FAILED");
    expect(asked).toHaveLength(1);
    await nothingWritten();
  });

  it("(d) on, a valid token goes on as before: the invited address is mailed its code, and siteverify was asked properly", async () => {
    Object.assign(h.env, KEYS);
    await invite("dana@example.com");
    const r = await browser(h).call("POST", SEND, { email: "dana@example.com", type: "sign-in", turnstileToken: "good-token" }, { host: PORTAL, ip: "203.0.113.4" });
    expect(r.status, r.text).toBe(200);
    expect(r.json).toEqual({ success: true });
    expect(lastCode(sent, "dana@example.com")).toMatch(/^\d{6}$/);
    expect(asked).toHaveLength(1);
    expect(Object.fromEntries(asked[0])).toEqual({ secret: KEYS.TURNSTILE_SECRET, response: "good-token", remoteip: "203.0.113.4" });
  });

  it("(e) on, siteverify unreachable, timing out or failing: 503 CHALLENGE_UNAVAILABLE (fail closed), nothing written", async () => {
    Object.assign(h.env, KEYS);
    await invite("dana@example.com");
    const failures: (() => Response | Promise<Response>)[] = [
      () => Promise.reject(new TypeError("network down")),
      () => Promise.reject(new DOMException("The operation timed out.", "TimeoutError")),
      () => new Response("boom", { status: 502 }),
      () => Response.json({ success: false, "error-codes": ["invalid-input-secret"] }),
    ];
    for (const [i, fail] of failures.entries()) {
      siteverify = fail;
      const r = await browser(h).call("POST", SEND, { email: "dana@example.com", type: "sign-in", turnstileToken: "good-token" }, { host: PORTAL, ip: `203.0.113.${10 + i}` });
      expect(r.status, `failure ${i}`).toBe(503);
      expect(r.json.code).toBe("CHALLENGE_UNAVAILABLE");
    }
    await nothingWritten();
  });

  it("(f) on, a token solved on another hostname is refused 403, nothing written", async () => {
    Object.assign(h.env, KEYS);
    await invite("dana@example.com");
    siteverify = () => Response.json({ success: true, hostname: "elsewhere.example.org", "error-codes": [] });
    const r = await browser(h).call("POST", SEND, { email: "dana@example.com", type: "sign-in", turnstileToken: "good-token" }, { host: PORTAL, ip: "203.0.113.20" });
    expect(r.status).toBe(403);
    expect(r.json.code).toBe("CHALLENGE_FAILED");
    await nothingWritten();
  });

  it("on, the code itself (the verify route) is not gated", async () => {
    Object.assign(h.env, KEYS);
    const r = await browser(h).call("POST", "/api/auth/sign-in/email-otp", { email: "dana@example.com", otp: "123456" }, { host: PORTAL, ip: "203.0.113.21" });
    expect(r.json?.code).not.toBe("CHALLENGE_FAILED");
    expect(asked).toHaveLength(0);
  });
});

describe("(g) the sign-in page", () => {
  const CHALLENGES = "https://challenges.cloudflare.com";
  const page = () => browser(h).call("GET", "/api/sign-in", undefined, { host: PORTAL });

  it("off: no widget script, no site key, and the policy allows nothing from Cloudflare's challenge address", async () => {
    const r = await page();
    expect(r.status).toBe(200);
    expect(r.text).not.toContain(CHALLENGES);
    expect(r.headers.get("content-security-policy")).not.toContain(CHALLENGES);
    expect(r.text).not.toContain("test-site-key");
  });

  it("on: the widget script with the page's nonce, the site key, and script-src and frame-src for that address only", async () => {
    Object.assign(h.env, KEYS);
    const r = await page();
    expect(r.status).toBe(200);
    const csp = r.headers.get("content-security-policy")!;
    const nonce = csp.match(/'nonce-([^']+)'/)![1];
    expect(r.text).toContain(`<script nonce="${nonce}" src="${CHALLENGES}/turnstile/v0/api.js?render=explicit" async defer></script>`);
    expect(r.text).toContain('"siteKey":"test-site-key"');
    expect(r.text).not.toContain(KEYS.TURNSTILE_SECRET);
    const directive = (name: string) => csp.split(";").map((d) => d.trim()).find((d) => d.startsWith(`${name} `)) ?? "";
    expect(directive("script-src")).toContain(CHALLENGES);
    expect(directive("frame-src")).toBe(`frame-src ${CHALLENGES}`);
    expect(directive("connect-src")).not.toContain(CHALLENGES);
    expect(directive("default-src")).toBe("default-src 'none'");
    expect(r.text).toContain('<div id="challenge" class="challenge"></div>');
  });

  it("the page's own script parses, with the check on and off", async () => {
    for (const on of [false, true]) {
      Object.assign(h.env, on ? KEYS : { TURNSTILE_SITE_KEY: undefined, TURNSTILE_SECRET: undefined });
      const scripts = [...(await page()).text.matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
      expect(scripts.length, `on=${on}`).toBe(1);
      expect(() => new Function(scripts[0]), `on=${on}`).not.toThrow();
    }
  });
});
