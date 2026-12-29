/// <reference lib="dom" />
/**
 * F14 on the built artifact: the headers every kind of response carries, and the app working under the
 * enforced policy on Chromium and WebKit. A CSP violation anywhere in a test fails it, unless the test
 * caused that violation on purpose.
 *
 * Tiles are stubbed so a release can't be blocked by OpenFreeMap being down; a stubbed request still
 * has to pass the CSP first. SMOKE_REAL_TILES=1 uses the real provider instead.
 */
import { readdirSync, readFileSync } from "node:fs";
import { cutOffByLeaving } from "../../e2e/cut-off";
import { join } from "node:path";
import type { BrowserContext, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { readTripSettings } from "../content-root";
import { SECOND_TRIP_HOST } from "../trip-seed";
import { asUser, GATED_URL, LOCAL_URL, OUTSIDER, PORT, TRAVELER } from "./fixtures";
import { PRIMARY_LOOK } from "./test-look";

test.setTimeout(60_000);

const CSP = "content-security-policy";
const built = (path: string) => readFileSync(join(import.meta.dirname, "..", "..", "dist", "client", path), "utf8");
const signIn = (context: BrowserContext) => context.addCookies([{ name: "dev_user", value: TRAVELER, url: LOCAL_URL }]);

type Violation = { directive: string; blocked: string; sample: string };
declare global {
  interface Window {
    __violations: Violation[];
    __pwned?: boolean;
  }
}

/** Every CSP violation the page reports, as events and as console errors. */
async function watch(page: Page, opts: { cutOffsAllowed?: boolean } = {}) {
  const seen = { console: [] as string[], errors: [] as string[] };
  page.on("console", (m) => {
    if (/content security policy/i.test(m.text())) seen.console.push(m.text());
  });
  // A load the next step cuts off is not the page's fault (WebKit reports it as a page error): the same rule as the journeys' (e2e/cut-off.ts).
  // Only a test that reloads or goes to another page while requests may be in flight says so (`cutOffsAllowed`); everywhere else every page error counts.
  page.on("pageerror", (e) => {
    if (!(opts.cutOffsAllowed && cutOffByLeaving(e.message))) seen.errors.push(e.message);
  });
  await page.addInitScript(() => {
    window.__violations = [];
    document.addEventListener("securitypolicyviolation", (e) => window.__violations.push({ directive: e.effectiveDirective, blocked: e.blockedURI, sample: e.sample }));
  });
  return {
    violations: () => page.evaluate(() => window.__violations),
    expectClean: async () => {
      expect(await page.evaluate(() => window.__violations)).toEqual([]);
      expect(seen.console).toEqual([]);
      expect(seen.errors).toEqual([]);
    },
  };
}

const STYLE = {
  version: 8,
  name: "smoke",
  sources: { tiles: { type: "vector", tiles: ["https://tiles.openfreemap.org/planet/{z}/{x}/{y}.pbf"], maxzoom: 14 } },
  glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
  layers: [{ id: "bg", type: "background", paint: { "background-color": "#bada55" } }],
};

async function stubTiles(context: BrowserContext) {
  if (process.env.SMOKE_REAL_TILES) return;
  await context.route("https://tiles.openfreemap.org/**", (route) =>
    new URL(route.request().url()).pathname.startsWith("/styles/")
      ? route.fulfill({ json: STYLE, headers: { "access-control-allow-origin": "*" } })
      : route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*" } }),
  );
}

test.describe("response headers", () => {
  const parse = (value: string) => Object.fromEntries(value.split(/;\s*/).map((d) => [d.split(" ")[0], d.split(" ").slice(1).join(" ")]));

  test("the app shell: enforced nonce policy, no unsafe-inline script or style", async ({ request }) => {
    for (const path of ["/", "/index.html", "/itinerary", "/no-such-page", "/%E0%A4%A"]) {
      const res = await request.get(path, asUser(TRAVELER));
      expect(res.status(), path).toBe(200);
      const h = res.headers();
      const d = parse(h[CSP]);
      expect(d["default-src"], path).toBe("'none'");
      expect(d["script-src"]).toMatch(/^'self' 'nonce-[A-Za-z0-9+/]{22}=='$/);
      expect(d["style-src"]).toMatch(/^'self' 'nonce-[A-Za-z0-9+/]{22}=='$/);
      expect(h[CSP]).not.toMatch(/unsafe-|sha256-/);
      expect(h["cache-control"]).toBe("private, no-store");
      expect(d["script-src-attr"]).toBe("'none'");
      expect(d["style-src-attr"]).toBe("'none'");
      expect(d["frame-ancestors"]).toBe("'none'");
      expect(d["base-uri"]).toBe("'none'");
      expect(d["object-src"]).toBe("'none'");
      expect(d["frame-src"]).toBe("https://www.tiktok.com");
      expect(h["x-content-type-options"]).toBe("nosniff");
      expect(h["referrer-policy"]).toBe("same-origin");
      expect(h["x-frame-options"]).toBe("DENY");
    }
  });

  test("every inline block and Vite tag in the served page carries this response's nonce, and each response has its own", async ({ request }) => {
    const first = await request.get("/", asUser(TRAVELER));
    const second = await request.get("/", asUser(TRAVELER));
    const html = await first.text();
    const nonce = parse(first.headers()[CSP])["script-src"].match(/'nonce-([^']+)'/)?.[1];
    expect(nonce).toBeTruthy();
    expect(parse(second.headers()[CSP])["script-src"]).not.toContain(nonce as string);
    const tags = [...html.matchAll(/<(script|style)\b[^>]*>/g)].map((m) => m[0]);
    expect(tags.length).toBeGreaterThanOrEqual(4);
    for (const tag of tags) expect(tag, tag).toContain(`nonce="${nonce}"`);
    expect(html).not.toContain("__CSP_NONCE__");
    expect(html).not.toMatch(/\son[a-z]+=["']/);
    // The built file itself: only placeholders and the page's own two inline blocks, nothing with a fixed nonce or hash.
    expect(built("index.html")).not.toMatch(/nonce="(?!__CSP_NONCE__)/);
  });

  test("error responses are locked and can't be framed", async ({ request }) => {
    const answers = [
      await request.get(`${GATED_URL}/`), // 401: no session
      await request.get(`${LOCAL_URL}/content/private.json`, asUser(TRAVELER)), // 404: never served
      await request.get(`${LOCAL_URL}/api/no-such-route`, asUser(TRAVELER)), // API 404
      await request.get(`${LOCAL_URL}/api/me`, asUser(OUTSIDER)), // API 403
      await request.get(`${GATED_URL}/api/me`), // API 401
    ];
    for (const res of answers) {
      expect(res.status(), res.url()).toBeGreaterThanOrEqual(400);
      const h = res.headers();
      expect(parse(h[CSP])["default-src"], res.url()).toBe("'none'");
      expect(parse(h[CSP])["frame-ancestors"], res.url()).toBe("'none'");
      expect(h["x-content-type-options"], res.url()).toBe("nosniff");
    }
  });

  test("the not-on-this-trip page runs only its own nonce'd script, no inline handler, and calls only this origin", async ({ request }) => {
    const res = await request.get(`${LOCAL_URL}/`, { ...asUser(OUTSIDER), headers: { ...asUser(OUTSIDER).headers, "sec-fetch-mode": "navigate" } });
    expect(res.status()).toBe(403);
    const d = parse(res.headers()[CSP]);
    expect(d["default-src"]).toBe("'none'");
    expect(d["script-src"]).toMatch(/^'nonce-[^']+'$/);
    expect(d["script-src-attr"]).toBe("'none'");
    expect(d["connect-src"]).toBe("'self'");
    expect(d["frame-ancestors"]).toBe("'none'");
    expect(await res.text()).not.toMatch(/\son[a-z]+=["']/);
  });

  test("the service worker and static scripts carry no document policy", async ({ request }) => {
    for (const path of ["/sw.js", "/registerSW.js", "/sw-log.js", "/sw-content-migrate.js", "/sw-push.js", "/sw-share.js"]) {
      const res = await request.get(path, asUser(TRAVELER));
      expect(res.status(), path).toBe(200);
      expect(res.headers()[CSP], path).toBeUndefined();
      expect(res.headers()["x-content-type-options"], path).toBe("nosniff");
    }
  });

  test("a ticket keeps its own sandbox, nosniff and no-store", async ({ request }) => {
    const target = JSON.parse(built("content/content.json")).hotels[0].id;
    const made = await request.post(`/api/attachments?target_id=${target}&filename=t.pdf`, { ...asUser(TRAVELER), headers: { ...asUser(TRAVELER).headers, "content-type": "application/pdf" }, data: Buffer.from("%PDF-1.4 smoke") });
    expect(made.status()).toBe(201);
    const res = await request.get(`/api/attachments/${(await made.json()).id}`, asUser(TRAVELER));
    expect(res.status()).toBe(200);
    expect(res.headers()[CSP]).toBe("sandbox");
    expect(res.headers()["x-content-type-options"]).toBe("nosniff");
    expect(res.headers()["cache-control"]).toBe("private, no-store");
    expect(res.headers()["content-type"]).toBe("application/pdf");
  });
});

test.describe("the app under the enforced policy", () => {
  // Home's hero map fetches a style too, and WebKit reports a failed or reload-cancelled cross-origin fetch as a page error.
  test.beforeEach(async ({ context }) => Promise.all([signIn(context), stubTiles(context)]));

  test("the main pages load with no violation", async ({ page }) => {
    const csp = await watch(page, { cutOffsAllowed: true });
    for (const path of ["/", "/itinerary", "/itinerary/2026-11-08", "/journal", "/bookings", "/budget", "/spend", "/decisions", "/prepare", "/hotels", "/food", "/backlog", "/family", "/itinerary/overview"]) {
      await page.goto(path);
      await expect(page.locator("#root > *").first(), path).toBeVisible();
      await page.waitForLoadState("networkidle");
      await csp.expectClean();
    }
  });

  test("theme: the bootstrap runs before the app, and a saved choice wins", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    const csp = await watch(page, { cutOffsAllowed: true });
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", PRIMARY_LOOK.darkThemeColor);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor)).toBe(PRIMARY_LOOK.darkPaper);
    await page.evaluate((key) => localStorage.setItem(key, "light"), `${readTripSettings().storagePrefix}:theme`);
    // WebKit reports a fetch the reload cancels as a page error ("… due to access control checks").
    await page.waitForLoadState("networkidle");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await csp.expectClean();
  });

  test("no font is inlined in the built stylesheets: each stays a file a trip downloads only when its look names it", () => {
    const css = readdirSync(join(import.meta.dirname, "..", "..", "dist", "client", "assets")).filter((f) => f.endsWith(".css"));
    expect(css.length).toBeGreaterThan(0);
    for (const f of css) expect(built(`assets/${f}`), f).not.toMatch(/data:font\//);
  });

  test("fonts load from this origin, and only the ones this trip's theme names", async ({ page }) => {
    const csp = await watch(page);
    const fontFiles: string[] = [];
    page.on("request", (r) => {
      if (/\.woff2?$/.test(new URL(r.url()).pathname)) fontFiles.push(r.url());
    });
    await page.goto("/itinerary");
    await page.locator("h1").first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    const loaded = () => page.evaluate(() => [...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family.replaceAll('"', "")));
    await expect.poll(loaded).toEqual(expect.arrayContaining(PRIMARY_LOOK.families));
    // The fixture trip's own look names one heading and one body font (fixtures/trips/<primary>/theme.json). The build carries every other
    // font a look may name too, but their files are never asked for.
    const families = await loaded();
    for (const other of PRIMARY_LOOK.otherFamilies) expect(families).not.toContain(other);
    expect(fontFiles.length).toBeGreaterThan(0);
    for (const f of fontFiles) {
      expect(new URL(f).origin, f).toBe(new URL(LOCAL_URL).origin);
      const name = new URL(f).pathname.split("/").pop() ?? "";
      expect(PRIMARY_LOOK.fileStems.some((stem) => name.startsWith(`${stem}-`)), `a font this trip does not use was downloaded: ${name}`).toBe(true);
    }
    await csp.expectClean();
  });

  test("a dialog opens", async ({ page }) => {
    const csp = await watch(page);
    await page.goto("/hotels");
    await page.locator("main button, main a[href*='#']").first().waitFor();
    await page.goto("/hotels#lx-graca-flats");
    await expect(page.getByRole("dialog").first()).toBeVisible({ timeout: 15_000 });
    await csp.expectClean();
  });

  test("the TikTok embed loads, and only TikTok may be framed", async ({ page, context, browserName }) => {
    const title = `CSP smoke video ${browserName}`;
    const made = await page.request.post("/api/backlog", { ...asUser(TRAVELER), data: { type: "tiktok", title, url: "https://www.tiktok.com/@smoke/video/7000000000000000001" } });
    expect(made.status()).toBe(201);
    await context.route("https://www.tiktok.com/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>stub</title>" }));
    const csp = await watch(page);
    await page.goto("/backlog");
    await page.getByText(title).first().click();
    await page.getByRole("dialog").getByRole("button", { name: /TikTok/ }).click();
    const frame = page.locator('iframe[src^="https://www.tiktok.com/embed/v2/"]');
    await expect(frame).toBeVisible();
    await expect.poll(() => page.frames().some((f) => f.url().startsWith("https://www.tiktok.com/embed/v2/"))).toBe(true);
    await csp.expectClean();

    await page.evaluate(() => {
      const f = document.createElement("iframe");
      f.src = "https://example.com/";
      document.body.append(f);
    });
    await expect.poll(csp.violations).toContainEqual(expect.objectContaining({ directive: "frame-src" }));
  });

  test("injected inline handlers and scripts don't run", async ({ page }) => {
    const csp = await watch(page);
    await page.goto("/");
    await page.locator("#root > *").first().waitFor();
    await page.evaluate(() => {
      document.body.insertAdjacentHTML("beforeend", `<img id="evil" src="/icons/nope.png" onerror="window.__pwned=true"><div id="evil2" onclick="window.__pwned=true">x</div>`);
      const s = document.createElement("script");
      s.textContent = "window.__pwned=true";
      document.body.append(s);
    });
    await page.locator("#evil2").click();
    // Violations are reported as events after the refusal: wait for them rather than for a fixed time.
    await expect.poll(async () => (await csp.violations()).map((v) => v.directive), { timeout: 10_000 }).toEqual(expect.arrayContaining([expect.stringMatching(/^script-src/)]));
    expect(await page.evaluate(() => window.__pwned)).toBeUndefined();
  });

  test("an injected nonce-less style or style attribute is refused, a nonce'd one is the page's own", async ({ page }) => {
    const csp = await watch(page);
    await page.goto("/");
    await page.locator("#root > *").first().waitFor();
    await page.evaluate(() => {
      const st = document.createElement("style");
      st.textContent = "body{outline:5px solid red}";
      document.head.append(st);
      document.body.insertAdjacentHTML("beforeend", `<p id="attr" style="color:red">x</p>`);
    });
    await expect.poll(async () => (await csp.violations()).map((v) => v.directive), { timeout: 10_000 }).toEqual(expect.arrayContaining(["style-src-elem", "style-src-attr"]));
    expect(await page.evaluate(() => getComputedStyle(document.body).outlineStyle)).not.toBe("solid");
    // With the nonce the browser gives the page's own style element, the same injection is allowed: the policy is the nonce, nothing looser.
    const ran = await page.evaluate(() => {
      const nonce = (document.querySelector("style[nonce]") as HTMLStyleElement).nonce;
      const s = document.createElement("script");
      s.nonce = nonce;
      s.textContent = "window.__pwned = true";
      document.body.append(s);
      return window.__pwned === true;
    });
    expect(ran).toBe(true);
  });

  test("the app sets styles from script (React, MapLibre) without any violation: the CSSOM is not governed by style-src-attr", async ({ page }) => {
    const csp = await watch(page);
    await page.goto("/");
    await page.locator("#root > *").first().waitFor();
    await page.evaluate(() => {
      document.documentElement.style.setProperty("--probe", "1");
      document.body.style.outlineOffset = "1px";
    });
    expect(await page.evaluate(() => document.documentElement.style.getPropertyValue("--probe"))).toBe("1");
    await csp.expectClean();
  });

  test.describe("without the service worker in the way", () => {
    test.use({ serviceWorkers: "block" });

    test("a poisoned plan page can render, but its handler can't run (F04)", async ({ page, context }) => {
      await context.route("**/content/pages.json", async (route) => {
        const res = await route.fetch();
        const pages = await res.json();
        for (const p of pages) p.html = `<p id="poisoned">x<img src="/icons/nope.png" onerror="window.__pwned=true"></p>${p.html}`;
        await route.fulfill({ response: res, json: pages });
      });
      const csp = await watch(page);
      await page.goto("/itinerary/overview");
      await expect(page.locator("#poisoned")).toBeAttached({ timeout: 15_000 });
      // The handler is refused once the image has failed: wait for that refusal, not a fixed time.
      await expect.poll(async () => (await csp.violations()).map((v) => v.directive), { timeout: 10_000 }).toEqual(expect.arrayContaining([expect.stringMatching(/^script-src/)]));
      expect(await page.evaluate(() => window.__pwned)).toBeUndefined();
    });

    test("the map renders: style, MapLibre worker and canvas", async ({ page, context }) => {
      await stubTiles(context);
      const csp = await watch(page);
      const styleRequests: string[] = [];
      page.on("request", (r) => {
        if (r.url().includes("tiles.openfreemap.org/styles/")) styleRequests.push(r.url());
      });
      const workers: string[] = [];
      page.on("worker", (w) => workers.push(w.url()));
      await page.goto("/map");
      const canvas = page.locator("canvas.maplibregl-canvas");
      await expect(canvas).toBeVisible({ timeout: 30_000 });
      await expect(page.locator(".maplibregl-map .skeleton")).toHaveCount(0, { timeout: 30_000 });
      expect(styleRequests.length).toBeGreaterThan(0);
      await expect.poll(() => workers.some((u) => /maplibre-gl-worker/.test(u))).toBe(true);
      expect(await canvas.evaluate((c: HTMLCanvasElement) => c.width > 0 && c.height > 0)).toBe(true);
      await csp.expectClean();
    });
  });
});

test.describe("service worker", () => {
  test.beforeEach(async ({ context }) => signIn(context));

  test("it registers under the policy, and its cached shell keeps the policy", async ({ page, browserName }) => {
    const csp = await watch(page);
    await page.goto("/");
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 20_000 }).toBe(true);
    await page.reload();
    await page.locator("#root > *").first().waitFor();
    const header = await page.evaluate(async () => {
      for (const name of await caches.keys()) {
        const cached = await (await caches.open(name)).match("/", { ignoreSearch: true });
        if (cached) return cached.headers.get("content-security-policy");
      }
      return null;
    });
    expect(header).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/]{22}=='/);
    expect(header).not.toMatch(/unsafe-|sha256-/);
    await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", `<img src="/icons/nope.png" onerror="window.__pwned=true">`));
    // The handler is refused only once the image has failed, which on a busy runner can take longer than any fixed
    // wait (WebKit, CI 2026-11-24): wait for the refusal itself. Once it's reported, the handler has had its chance.
    await expect
      .poll(async () => (await csp.violations()).map((v) => v.directive).join(" "), { message: browserName, timeout: 10_000 })
      .toMatch(/script-src/);
    expect(await page.evaluate(() => window.__pwned)).toBeUndefined();
  });
});

test.describe("two trips from one build (roadmap 1.4)", () => {
  const SECOND = `http://${SECOND_TRIP_HOST}:${PORT}`;
  const scriptOf = (html: string) => html.match(/<script[^>]*type="module"[^>]*src="([^"]+)"|<script[^>]*src="([^"]+)"[^>]*type="module"/)?.slice(1).find(Boolean);

  test("a second hostname is a second trip in the other gallery look, from the same files, under the same policy", async ({ browser, request }) => {
    const [ctxA, ctxB] = await Promise.all([browser.newContext(), browser.newContext()]);
    try {
      await Promise.all([ctxA.addCookies([{ name: "dev_user", value: TRAVELER, url: LOCAL_URL }]), ctxB.addCookies([{ name: "dev_user", value: TRAVELER, url: SECOND }]), stubTiles(ctxA), stubTiles(ctxB)]);
      const [a, b] = await Promise.all([ctxA.newPage(), ctxB.newPage()]);
      const [cspA, cspB] = await Promise.all([watch(a), watch(b)]);
      await Promise.all([a.goto(`${LOCAL_URL}/itinerary`), b.goto(`${SECOND}/itinerary`)]);
      await Promise.all([a.locator("h1").first().waitFor(), b.locator("h1").first().waitFor()]);
      await Promise.all([a.evaluate(() => document.fonts.ready), b.evaluate(() => document.fonts.ready)]);

      const look = (p: Page) =>
        p.evaluate(() => {
          const root = getComputedStyle(document.documentElement);
          const h1 = getComputedStyle(document.querySelector("h1") as Element);
          return {
            title: document.title,
            accent: root.getPropertyValue("--accent").trim(),
            paper: getComputedStyle(document.body).backgroundColor,
            heading: h1.fontFamily,
            loaded: [...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family.replaceAll('"', "")),
            backdrop: root.getPropertyValue("--backdrop-image").trim(),
            themeColor: document.querySelector('meta[name="theme-color"]')?.getAttribute("content"),
          };
        });
      const [la, lb] = await Promise.all([look(a), look(b)]);
      expect(la.title).toContain(readTripSettings().shortName);
      expect(lb.title).toContain("Second 28");
      expect(la).toMatchObject({ accent: PRIMARY_LOOK.accent, paper: PRIMARY_LOOK.paper, themeColor: PRIMARY_LOOK.themeColor });
      // The primary's own backdrop tile travels in the page as a data URL; the second trip's is the built-in lattice file.
      expect(la.backdrop).toContain(PRIMARY_LOOK.ownBackdrop ? "data:image/svg+xml" : "/motifs/");
      expect(lb).toMatchObject({ accent: "#c8372d", paper: "rgb(247, 243, 234)", themeColor: "#f7f3ea", backdrop: 'url("/motifs/lattice.svg")' });
      expect(la.heading).toContain(PRIMARY_LOOK.heading.replace(/ Variable$/, ""));
      expect(lb.heading).toContain("Newsreader");
      expect(la.loaded).toEqual(expect.arrayContaining(PRIMARY_LOOK.families));
      expect(lb.loaded).toEqual(expect.arrayContaining(["Newsreader Variable", "Inter Variable"]));
      expect(la.loaded).not.toContain("Newsreader Variable");
      expect(lb.loaded.filter((f: string) => (PRIMARY_LOOK.families as readonly string[]).includes(f) && f !== "Inter Variable")).toEqual([]);

      // Same build: the same hashed script. Different per-trip files: manifest and icon.
      const [ha, hb] = await Promise.all([ctxA.request.get(`${LOCAL_URL}/`), ctxB.request.get(`${SECOND}/`)]);
      expect(scriptOf(await ha.text())).toBeTruthy();
      expect(scriptOf(await ha.text())).toBe(scriptOf(await hb.text()));
      const [ma, mb] = await Promise.all([ctxA.request.get(`${LOCAL_URL}/manifest.webmanifest`), ctxB.request.get(`${SECOND}/manifest.webmanifest`)]);
      expect(await ma.json()).toMatchObject({ short_name: readTripSettings().shortName, theme_color: PRIMARY_LOOK.accent });
      expect(await mb.json()).toMatchObject({ name: "Second Fixture 2028", short_name: "Second 28", theme_color: "#c8372d" });
      const [ia, ib] = await Promise.all([request.get(`${LOCAL_URL}/icons/icon.svg`), request.get(`${SECOND}/icons/icon.svg`)]);
      expect(await ia.text()).not.toBe(await ib.text());
      const pa = await request.get(`${LOCAL_URL}/icons/apple-touch-icon.png`);
      expect((await pa.body()).subarray(1, 4).toString()).toBe("PNG");

      await Promise.all([cspA.expectClean(), cspB.expectClean()]);
    } finally {
      await Promise.all([ctxA.close(), ctxB.close()]);
    }
  });
});
