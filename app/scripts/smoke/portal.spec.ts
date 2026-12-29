/// <reference lib="dom" />
/**
 * The portal host against the built artifact (roadmap 2.5): the second HTML entry is really in the build and the Worker really serves it
 * (the asset host's own handling of `/portal.html`, which a Worker test with a stand-in cannot show), it boots under its own policy with no
 * violation, it registers no service worker, and it shares no storage with a trip's address (storage is per origin: checked, not assumed).
 * Local mode names `portal.localhost` as the portal (fixtures.ts); a browser resolves `*.localhost` to this machine.
 */
import { expect, test } from "@playwright/test";
import { LOCAL_URL, PORT, TRAVELER } from "./fixtures";

const PORTAL = `http://portal.localhost:${PORT}`;
test.setTimeout(90_000);

test("the portal boots from the built shell: its trips load, nothing is blocked by the policy, and no service worker is registered", async ({ page, context }) => {
  await context.addCookies([{ name: "dev_user", value: TRAVELER, url: PORTAL }]);
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => {
    if (/content security policy|refused to/i.test(m.text())) problems.push(m.text());
  });
  const res = await page.goto(PORTAL);
  expect(res?.status()).toBe(200);
  const csp = res?.headers()["content-security-policy"] ?? "";
  expect(csp).toContain("worker-src 'none'");
  expect(csp).not.toMatch(/unsafe-(inline|eval)/);
  expect(res?.headers()["cache-control"]).toContain("no-store");
  await expect(page.getByRole("heading", { name: "Your trips", level: 1 })).toBeVisible();
  await expect(page.getByRole("region", { name: "My trips" }).getByRole("link").first()).toBeVisible();
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
  expect(await page.evaluate(async () => (await caches.keys()).length)).toBe(0);
  expect(problems).toEqual([]);
  // The page names no service worker and no trip's address.
  const html = await (await context.request.get(PORTAL)).text();
  expect(html).not.toMatch(/registerSW|sw\.js|manifest/);
});

test("the portal host serves its own files and nothing of a trip", async ({ context }) => {
  await context.addCookies([{ name: "dev_user", value: TRAVELER, url: PORTAL }]);
  const html = await (await context.request.get(PORTAL)).text();
  const script = /src="(\/assets\/portal-[^"]+\.js)"/.exec(html)?.[1];
  expect(script).toBeTruthy();
  expect((await context.request.get(`${PORTAL}${script}`)).status()).toBe(200);
  for (const path of ["/sw.js", "/registerSW.js", "/manifest.webmanifest", "/index.html", "/portal.html", "/content/content.json", "/itinerary"]) expect((await context.request.get(`${PORTAL}${path}`)).status(), path).toBe(404);
});

test("a trip's service worker, caches and storage are not visible from the portal, and the portal leaves none behind", async ({ browser }) => {
  const context = await browser.newContext();
  try {
    await context.addCookies([
      { name: "dev_user", value: TRAVELER, url: LOCAL_URL },
      { name: "dev_user", value: TRAVELER, url: PORTAL },
    ]);
    const trip = await context.newPage();
    await trip.goto(LOCAL_URL);
    await trip.evaluate(() => navigator.serviceWorker.ready);
    await trip.evaluate(() => localStorage.setItem("a-trip-key", "a trip's value"));
    expect(await trip.evaluate(async () => (await caches.keys()).length)).toBeGreaterThan(0); // the trip's own worker and caches exist

    const portal = await context.newPage();
    await portal.goto(PORTAL);
    await expect(portal.getByRole("heading", { name: "Your trips", level: 1 })).toBeVisible();
    const seen = await portal.evaluate(async () => ({
      workers: (await navigator.serviceWorker.getRegistrations()).length,
      caches: (await caches.keys()).length,
      keys: Object.keys(localStorage),
      controlled: !!navigator.serviceWorker.controller,
    }));
    expect(seen).toEqual({ workers: 0, caches: 0, keys: [], controlled: false });
  } finally {
    await context.close();
  }
});
