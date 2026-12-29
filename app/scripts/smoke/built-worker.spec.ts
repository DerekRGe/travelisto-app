import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { withDoneDetours } from "../../src/shared/family-plan";
import { asUser, FAMILY, GATED_URL, LOCAL_URL, OUTSIDER, TRAVELER } from "./fixtures";

const built = (path: string) => readFileSync(join(import.meta.dirname, "..", "..", "dist", "client", path), "utf8");

test.describe("startup", () => {
  test("health answers without a login, on both configurations", async ({ request }) => {
    for (const base of [LOCAL_URL, GATED_URL]) {
      const res = await request.get(`${base}/api/health`);
      expect(res.status()).toBe(200);
      // The build's short commit (8 hex characters; `dev` for a build with no commit): the deploy's live check matches it (A.3).
      expect(await res.json()).toEqual({ ok: true, version: expect.stringMatching(/^([0-9a-f]{8}|dev)$/) });
    }
  });

  test("the page and the manifest are not precached: they belong to a trip and to one response", () => {
    // 1.4: the shell is rewritten per request (nonce, theme) and the manifest is built per trip, so the precache must
    // pin neither (and no icon either: they are the trip's too). Before, the shell was precached under a CSP-version tag.
    const precache = built("sw.js");
    expect(precache).not.toMatch(/url:"index\.html"/);
    expect(precache).not.toMatch(/manifest\.webmanifest/);
    expect(precache).not.toMatch(/url:"icons\//);
    expect(precache).not.toMatch(/url:"[^"]*\.woff2?"/);
    // Q.18: the worker's own importScripts files are not fetched a second time at install (the zone's rate limit counts them).
    expect(precache).not.toMatch(/url:"(assets\/)?sw-[\w-]+\.js"/);
    // Q.18: the browser re-checks the worker's imported scripts on every page load. Each is imported from /assets/ under a
    // hashed name (the zone's rate limit skips that path), and Workbox's own code is inside sw.js, not a second root file.
    const imported = [...precache.matchAll(/importScripts\(([^)]*)\)/g)].flatMap((m) => [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]));
    expect(imported).toHaveLength(5);
    for (const url of imported) {
      expect(url).toMatch(/^assets\/sw-[a-z-]+-[0-9a-f]{8}\.js$/);
      expect(built(url).length).toBeGreaterThan(0);
    }
    // No precached page answering navigations. Workbox's code is inside sw.js (Q.18), so the method's own definition is
    // there; what must be absent is a call to it with a page's address.
    expect(precache).not.toMatch(/NavigationRoute|createHandlerBoundToURL\(["'`]/);
    const html = built("index.html");
    expect(html).toContain('nonce="__CSP_NONCE__"');
    expect(html).toContain('<meta property="csp-nonce"');
    expect(html).not.toContain("csp-version");
  });

  test("the app's own scripts and styles are precached, so it starts offline", () => {
    // H.14a: the list comes from workbox-build's `glob`. When its `minimatch` was one it does not support, the glob matched nothing,
    // the build still passed, and the precache held 2 files instead of 93. If this fails after a package change, look at `glob` in
    // `npm ls glob minimatch` and at "overrides" in package.json.
    const precached = new Set([...built("sw.js").matchAll(/url:"([^"]+)"/g)].map((m) => m[1]));
    // Every built script and style, so a chunk imported at startup counts as much as one the page links. Left out on purpose
    // (vite.config.ts globIgnores): the worker's own sw-*.js files.
    const files = readdirSync(join(import.meta.dirname, "..", "..", "dist", "client"), { recursive: true, encoding: "utf8" });
    const app = files.filter((f) => /\.(js|css)$/.test(f) && !/^content\//.test(f) && !/(^|\/)sw(-[^/]*)?\.js$/.test(f));
    expect(app.some((f) => /^assets\/app-main-/.test(f))).toBe(true);
    expect(app.filter((f) => !precached.has(f))).toEqual([]);
  });

  test("a traveler is served the built shell and the app boots in a browser", async ({ page, context }) => {
    await context.addCookies([{ name: "dev_user", value: TRAVELER, url: LOCAL_URL }]);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const res = await page.goto("/");
    expect(res?.status()).toBe(200);
    expect(await res?.text()).toContain('<div id="root">');
    await expect(page.locator("#root > *").first()).toBeVisible();
    expect(errors).toEqual([]);
  });
});

test.describe("production gate (a cookie domain is set: no development shortcut is open)", () => {
  for (const path of ["/", "/content/content.json", "/content/family.json", "/sw.js"]) {
    test(`no session: ${path} is refused`, async ({ request }) => {
      expect((await request.get(`${GATED_URL}${path}`)).status()).toBe(401);
    });
  }

  test("no session: the API is refused", async ({ request }) => {
    for (const path of ["/api/me", "/api/state", "/api/plan/private"]) {
      expect((await request.get(`${GATED_URL}${path}`)).status(), path).toBe(401);
    }
  });

  test("the local dev identity is ignored", async ({ request }) => {
    expect((await request.get(`${GATED_URL}/api/me`, asUser(TRAVELER))).status()).toBe(401);
    expect((await request.get(`${GATED_URL}/`, { headers: { Cookie: `dev_user=${TRAVELER}` } })).status()).toBe(401);
  });

  test("a forged session cookie is refused, and so is the dev mail reader", async ({ request }) => {
    const headers = { Cookie: "__Secure-better-auth.session_token=forged.AAAA; better-auth.session_token=forged.AAAA" };
    expect((await request.get(`${GATED_URL}/api/me`, { headers })).status()).toBe(401);
    expect((await request.get(`${GATED_URL}/content/content.json`, { headers })).status()).toBe(401);
    expect((await request.get(`${GATED_URL}/api/dev/mail`)).status()).toBe(404);
  });

  test("the public icons stay reachable (the sign-in page needs them)", async ({ request }) => {
    expect((await request.get(`${GATED_URL}/icons/icon-192.png`)).status()).toBe(200);
  });
});

test.describe("accounts", () => {
  test("someone not on the list gets neither the app nor the API", async ({ request }) => {
    for (const opts of [{}, asUser(OUTSIDER)]) {
      expect((await request.get(`${LOCAL_URL}/api/me`, opts)).status()).toBe(403);
      expect((await request.get(`${LOCAL_URL}/`, opts)).status()).toBe(403);
      expect((await request.get(`${LOCAL_URL}/content/content.json`, opts)).status()).toBe(403);
    }
  });

  test("private.json is never served as a file, under any spelling", async ({ request }) => {
    for (const path of ["/content/private.json", "/content//PRIVATE.json", "/content/%70rivate.json"]) {
      expect((await request.get(`${LOCAL_URL}${path}`, asUser(TRAVELER))).status(), path).toBe(404);
    }
  });

  test("traveler: full plan, private plan and the people API", async ({ request }) => {
    const me = await request.get(`${LOCAL_URL}/api/me`, asUser(TRAVELER));
    expect(await me.json()).toMatchObject({ name: "Alex", role: "traveler" });
    const content = await request.get(`${LOCAL_URL}/content/content.json`, asUser(TRAVELER));
    expect(content.status()).toBe(200);
    expect(await content.text()).toBe(built("content/content.json"));
    const pages = await request.get(`${LOCAL_URL}/content/pages.json`, asUser(TRAVELER));
    expect(await pages.text()).toBe(built("content/pages.json"));
    expect((await request.get(`${LOCAL_URL}/api/plan/private`, asUser(TRAVELER))).status()).toBe(200);
    expect((await request.get(`${LOCAL_URL}/api/state`, asUser(TRAVELER))).status()).toBe(200);
  });

  test("family: family plan only, and no people API", async ({ request }) => {
    const me = await request.get(`${LOCAL_URL}/api/me`, asUser(FAMILY));
    expect(await me.json()).toMatchObject({ name: "Mum", role: "family" });
    // The same URL a traveler asks for, answered from the family file.
    const content = await request.get(`${LOCAL_URL}/content/content.json`, asUser(FAMILY));
    expect(content.status()).toBe(200);
    // Served from the family file, minus the optional stops nobody has marked Went (and their keys).
    expect(await content.json()).toEqual(withDoneDetours(JSON.parse(built("content/family.json")), new Set()));
    expect(await content.text()).not.toBe(built("content/content.json"));
    // The family file itself is filtered the same way (it is what the family app asks for).
    const own = await request.get(`${LOCAL_URL}/content/family.json`, asUser(FAMILY));
    expect(await own.json()).toEqual(withDoneDetours(JSON.parse(built("content/family.json")), new Set()));
    const pages = await request.get(`${LOCAL_URL}/content/pages.json`, asUser(FAMILY));
    expect(await pages.json()).toEqual([]);
    for (const path of ["/api/plan/private", "/api/state", "/api/bookings", "/api/expenses"]) {
      expect((await request.get(`${LOCAL_URL}${path}`, asUser(FAMILY))).status(), path).toBe(403);
    }
  });
});
