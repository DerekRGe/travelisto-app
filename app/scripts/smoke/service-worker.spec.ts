/// <reference lib="dom" />
/**
 * F02 against the real built service worker: Cache Storage, Workbox rules, activate. Each test gets its own
 * browser context, so its own service worker and caches.
 *
 * Playwright can't install a truly older worker from the built app, so an upgrade is simulated by planting
 * the old shared cache's real entries, then unregistering and reloading: the built worker activates over them.
 */
import type { BrowserContext, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { readTripSettings } from "../content-root";
import { FAMILY, LOCAL_URL, TRAVELER, TRAVELER_2 } from "./fixtures";
import { PRIMARY_LOOK } from "./test-look";

process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = "1";
test.setTimeout(90_000);

const signIn = (context: BrowserContext, email: string) => context.addCookies([{ name: "dev_user", value: email, url: LOCAL_URL }]);

async function boot(page: Page) {
  await page.goto("/");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 20_000 }).toBe(true);
}
const urls = (page: Page, cache: string) => page.evaluate(async (c) => ((await caches.has(c)) ? (await (await caches.open(c)).keys()).map((r) => new URL(r.url).pathname).sort() : null), cache);
const has = (page: Page, cache: string) => page.evaluate((c) => caches.has(c), cache);
const read = (page: Page, url: string) => page.evaluate(async (u) => { const r = await fetch(u); return { status: r.status, text: await r.text() }; }, url);
const reloadApp = async (page: Page) => { await page.reload(); await page.evaluate(() => navigator.serviceWorker.ready); };

/** The app itself is on the page: src/main.tsx's "could not be loaded" box fills #root too, but has no navigation. */
const expectApp = (page: Page) => expect(page.getByRole("navigation").filter({ visible: true }).first()).toBeVisible();

/** The old worker's cache, with its real entries; `vary` as the worker sent it for a family member's substituted file. */
async function plantOldCache(page: Page, entries: { url: string; body: string; family?: boolean }[]) {
  await page.evaluate(async (list) => {
    const old = await caches.open("content");
    for (const e of list) await old.put(e.url, new Response(e.body, { headers: { "content-type": "application/json", ...(e.family ? { vary: "Cookie", "cache-control": "private, no-cache" } : {}) } }));
  }, entries);
}
/** The new worker activates over whatever is there now, as on a phone updating. */
async function upgrade(page: Page) {
  await page.evaluate(async () => {
    for (const c of ["content-traveler", "content-family"]) await caches.delete(c);
    await (await navigator.serviceWorker.getRegistration())?.unregister();
  });
  await plantOldCacheGuard(page);
  await page.reload();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 20_000 }).toBe(true);
}
const plantOldCacheGuard = async (page: Page) => expect(await has(page, "content")).toBe(true);

test("traveler: the plan goes to the traveler cache only, and a family file never reaches it", async ({ page, context }) => {
  await signIn(context, TRAVELER);
  await boot(page);
  await reloadApp(page);
  await expect.poll(() => urls(page, "content-traveler"), { timeout: 20_000 }).toContain("/content/content.json");
  await expect.poll(() => urls(page, "content-traveler")).toContain("/content/pages.json");
  expect(await has(page, "content")).toBe(false);
  expect(await urls(page, "content-family")).toBeNull();
});

test("family: the family file is kept offline; no traveler cache is ever written", async ({ page, context }) => {
  await signIn(context, FAMILY);
  await boot(page);
  await reloadApp(page);
  await expect.poll(() => urls(page, "content-family"), { timeout: 20_000 }).toContain("/content/family.json");
  expect(await urls(page, "content-traveler")).toBeNull();
  // A request an old client would make still gets family data, and isn't kept under the traveler name.
  const substituted = await read(page, "/content/content.json");
  expect(substituted.status).toBe(200);
  await page.waitForTimeout(500);
  expect(await urls(page, "content-traveler")).toBeNull();

  await context.setOffline(true);
  await page.reload();
  await expectApp(page);
  expect((await read(page, "/content/family.json")).status).toBe(200);
  await expect.poll(() => page.evaluate(async () => (await fetch("/content/content.json").catch(() => null))?.ok ?? false)).toBe(false);
});

test("offline reload: a traveler keeps the plan; a role change leaves only the family copy", async ({ page, context }) => {
  await signIn(context, TRAVELER);
  await boot(page);
  await reloadApp(page);
  await expect.poll(() => urls(page, "content-traveler"), { timeout: 20_000 }).toContain("/content/pages.json");

  await context.setOffline(true);
  await page.reload();
  await expectApp(page);
  // The trip's settings came from the copy the last online start saved (src/boot.ts): the page is named for the trip.
  await expect(page).toHaveTitle(readTripSettings().shortName);
  // The page itself came from the service worker's copy of the last online load: still in the trip's own look (roadmap 1.4), not the neutral default.
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim())).toBe(PRIMARY_LOOK.accent);
  expect((await read(page, "/content/pages.json")).status).toBe(200);
  await context.setOffline(false);

  await signIn(context, FAMILY);
  await page.reload();
  await expect.poll(() => has(page, "content-traveler"), { timeout: 20_000 }).toBe(false);
  await expect.poll(() => urls(page, "content-family"), { timeout: 20_000 }).toContain("/content/family.json");
});

test("traveler to another traveler: the first account's copy is cleared, then the new one saves its own", async ({ page, context }) => {
  await signIn(context, TRAVELER);
  await boot(page);
  await reloadApp(page);
  await expect.poll(() => urls(page, "content-traveler"), { timeout: 20_000 }).toContain("/content/content.json");
  await page.evaluate(async () => (await caches.open("content-traveler")).put("/content/content.json", new Response('{"marker":"from-first"}', { headers: { "content-type": "application/json" } })));

  await signIn(context, TRAVELER_2);
  await page.reload();
  await expect.poll(async () => (await read(page, "/content/content.json")).text, { timeout: 20_000 }).not.toContain("from-first");
  await expect.poll(() => page.evaluate(async () => (await (await caches.open("content-traveler")).match("/content/content.json"))?.text()), { timeout: 20_000 }).not.toContain("from-first");
});

test("slow network: after the 4 second timeout a traveler gets the saved plan", async ({ page, context }) => {
  await signIn(context, TRAVELER);
  await boot(page);
  await reloadApp(page);
  await expect.poll(() => urls(page, "content-traveler"), { timeout: 20_000 }).toContain("/content/pages.json");
  await page.evaluate(async () => (await caches.open("content-traveler")).put("/content/pages.json", new Response('[{"slug":"saved-copy"}]', { headers: { "content-type": "application/json" } })));
  await context.route("**/content/pages.json", async (route) => {
    await new Promise((r) => setTimeout(r, 7000));
    await route.continue().catch(() => {});
  });
  const started = Date.now();
  expect((await read(page, "/content/pages.json")).text).toContain("saved-copy");
  expect(Date.now() - started).toBeLessThan(6500);
  await context.unroute("**/content/pages.json");
});

test("an answer that was on its way when the plan was cleared isn't kept", async ({ page, context }) => {
  await signIn(context, TRAVELER);
  await boot(page);
  await reloadApp(page);
  await expect.poll(() => urls(page, "content-traveler"), { timeout: 20_000 }).toContain("/content/pages.json");
  await page.evaluate(async () => {
    await (await caches.open("content-cleared")).put("/cleared", new Response(String(Date.now() + 60_000)));
    await caches.delete("content-traveler");
  });
  await read(page, "/content/pages.json");
  await page.waitForTimeout(500);
  expect(await urls(page, "content-traveler")).toBeNull();
});

test.describe("upgrade from the old shared cache", () => {
  test("a traveler's offline plan survives, offline, and the old cache is gone", async ({ page, context }) => {
    await signIn(context, TRAVELER);
    await boot(page);
    await plantOldCache(page, [
      { url: "/content/content.json", body: '{"generatedAt":"old-traveler"}' },
      { url: "/content/pages.json", body: '[{"slug":"old-traveler-page"}]' },
    ]);
    // The app fetches a fresh plan as soon as it starts, and a fresh network copy is rightly kept over the old cache's.
    // Which one won used to depend on how long the worker took to install (it precached every font and the page; since
    // roadmap 1.4 it precaches far less), so the network is held back until the move has been checked: this test is
    // about the old copy surviving the move.
    await context.route("**/content/*.json", (route) => route.abort());
    await upgrade(page);
    await expect.poll(() => has(page, "content"), { timeout: 20_000 }).toBe(false);
    expect(await urls(page, "content-traveler")).toEqual(expect.arrayContaining(["/content/content.json", "/content/pages.json"]));
    await context.unroute("**/content/*.json");

    await context.setOffline(true);
    expect((await read(page, "/content/pages.json")).text).toContain("old-traveler-page");
  });

  test("an activate killed part way: the next start finishes the move and nothing is lost", async ({ page, context }) => {
    await signIn(context, TRAVELER);
    await boot(page);
    await reloadApp(page);
    await expect.poll(() => urls(page, "content-traveler"), { timeout: 20_000 }).toContain("/content/content.json");
    // The app fetches a known traveler's guides once the plan has loaded (content.ts, warmPages). Wait for that copy
    // to be saved before removing it, or a fetch still on its way saves a fresh one after the removal (CI, 2026-11-24).
    // A fresh network copy is newer than the old cache's and is rightly kept; this test is about the old copy.
    await expect.poll(() => urls(page, "content-traveler"), { timeout: 20_000 }).toContain("/content/pages.json");
    // content.json made it across; pages.json is still only in the old cache.
    await page.evaluate(() => caches.open("content-traveler").then((c) => c.delete("/content/pages.json")));
    await plantOldCache(page, [
      { url: "/content/content.json", body: '{"generatedAt":"old"}' },
      { url: "/content/pages.json", body: '[{"slug":"only-in-old-cache"}]' },
    ]);
    await context.setOffline(true);
    expect(await urls(page, "content-traveler")).not.toContain("/content/pages.json");
    await page.reload();
    await expect.poll(() => has(page, "content"), { timeout: 20_000 }).toBe(false);
    expect((await read(page, "/content/pages.json")).text).toContain("only-in-old-cache");
  });

  test("a family member's substituted file moves to the family cache; nothing reaches the traveler cache", async ({ page, context }) => {
    await signIn(context, FAMILY);
    await boot(page);
    await plantOldCache(page, [
      { url: "/content/content.json", body: '{"generatedAt":"old-family"}', family: true },
      { url: "/content/pages.json", body: "[]", family: true },
    ]);
    await upgrade(page);
    await expect.poll(() => has(page, "content"), { timeout: 20_000 }).toBe(false);
    await expect.poll(() => urls(page, "content-family")).toContain("/content/family.json");
    expect(await urls(page, "content-traveler")).toBeNull();

    await context.setOffline(true);
    expect((await read(page, "/content/family.json")).text).toContain("old-family");
  });
});

test("View as family reads and writes the family cache and leaves the traveler's offline copy alone", async ({ page, context }) => {
  await signIn(context, TRAVELER);
  await boot(page);
  await reloadApp(page);
  await expect.poll(() => urls(page, "content-traveler"), { timeout: 20_000 }).toContain("/content/pages.json");
  await page.evaluate(() => localStorage.setItem("fx27:view-as-family", "1"));
  await page.reload();
  await expect.poll(() => urls(page, "content-family"), { timeout: 20_000 }).toContain("/content/family.json");
  expect(await urls(page, "content-traveler")).toEqual(expect.arrayContaining(["/content/pages.json"]));

  await context.setOffline(true);
  expect((await read(page, "/content/pages.json")).status).toBe(200);
});
