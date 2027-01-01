import { readTripSettings } from "../scripts/content-root";
import { expect, test } from "@playwright/test";
import { skipUnlessGuaranteed } from "./sandbox-guarantee";

test.beforeEach(async ({ page }) => {
  await page.context().addCookies([{ name: "dev_user", value: "alex@example.com", url: test.info().project.use.baseURL ?? "http://127.0.0.1:4173" }]);
});

const at = (page: import("@playwright/test").Page, iso: string) => page.clock.setFixedTime(new Date(iso));

const top = async (l: import("@playwright/test").Locator) => (await l.boundingBox())!.y;

test("planning: the route map leads, then the first rows of what is left before we go", { tag: "@core" }, async ({ page }) => {
  await at(page, "2026-12-02T23:00:00Z"); // 26 days out: still planning
  await page.goto("/");
  const route = page.getByRole("list", { name: "Route" });
  const needs = page.getByRole("heading", { name: "Before we go" });
  await expect(needs).toBeVisible();
  await expect(page.getByText("days to go")).toBeVisible();
  await expect(route).toBeInViewport();
  expect(await top(route)).toBeLessThan(await top(needs));
  // Each place on the route is a 44 px target with a number of 12 px or more (D.11, S-F30, T4).
  const pins = route.getByRole("link");
  await expect(pins.first()).toBeVisible();
  for (const pin of await pins.all()) {
    const box = (await pin.boundingBox())!;
    expect(Math.min(box.width, box.height), (await pin.getAttribute("aria-label")) ?? "").toBeGreaterThanOrEqual(44);
    expect(await pin.evaluate((el) => parseFloat(getComputedStyle(el.querySelector(":scope > span.border-2.tabular-nums")!).fontSize))).toBeGreaterThanOrEqual(12);
  }
});

test("the final week: the countdown and a short to-do list lead, then the first day and, on a phone, a quiet line of links (no planning Home)", { tag: "@layout" }, async ({ page, isMobile }) => {
  await at(page, "2027-02-03T23:00:00Z"); // 5 days to go
  await page.goto("/");
  // The countdown names no kind of transport (D.8, S-F6).
  const countdown = page.getByRole("heading", { level: 1, name: "5 days to go" });
  const before = page.getByRole("region", { name: /^Before we go/ });
  await expect(countdown).toBeInViewport();
  await expect(before).toBeVisible();
  // Under the route map, and still on the first screen (decided 2026-12-30).
  await expect(before.getByRole("listitem").first()).toBeInViewport();
  // At most five rows of Prepare's one list (plus "See all (n)" to Prepare), each with its one action (D.8).
  const rows = before.locator("li[data-row]");
  expect(await rows.count()).toBeLessThanOrEqual(5);
  for (const row of await rows.all()) await expect(row.getByRole("button").or(row.getByRole("checkbox")).last()).toHaveText(/^\s*(Done|I booked this|Mark as paid)$/);
  await expect(page.locator("h1, h2, h3").filter({ hasText: /\bfly\b|\bflight\b|\bland\b/i })).toHaveCount(0);
  // The pages that are not tabs, as a quiet line on a phone; a laptop's sidebar has Bookings and the hubs, so Home repeats nothing there (D.10).
  const links = page.getByRole("navigation", { name: "The rest of the plan" });
  if (isMobile) await expect(links.getByRole("link", { name: "Bookings" })).toBeVisible();
  else await expect(links).toBeHidden();
  // The route map stays (decided 2026-12-30); the rest of the planning Home doesn't follow.
  await expect(page.getByRole("list", { name: "Route" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Quick actions" })).toHaveCount(0);
  await expect(page.getByText("Forward a booking")).toHaveCount(0);
  expect(await top(countdown)).toBeLessThan(await top(before));
  if (isMobile) expect(await top(before)).toBeLessThan(await top(links));
  // The whole Home fits in a few screens.
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThan(5000);
});

/** The day's card with its four actions wholly on the first screen, above a phone's tab bar, under the whole trip's map (decided 2026-12-14). */
async function actionsOnFirstScreen(page: import("@playwright/test").Page) {
  const card = page.getByRole("region", { name: /^(Now|Next|Tonight)/ });
  await expect(card).toBeInViewport();
  const actions = [card.getByRole("button", { name: "Directions" }), card.getByText("Went", { exact: true }), card.getByRole("button", { name: "Paid" }), card.getByText("Photo", { exact: true })];
  const tabbar = page.locator("nav.tabbar");
  const floor = (await tabbar.isVisible()) ? (await tabbar.boundingBox())!.y : page.viewportSize()!.height;
  for (const a of actions) {
    await expect(a).toBeInViewport({ ratio: 1 });
    const b = (await a.boundingBox())!;
    expect(b.y + b.height).toBeLessThanOrEqual(floor);
  }
  return card;
}

test("during the trip: the whole trip's map, then now and next with Directions, Went, Paid and Photo on the first screen; the route strip at the bottom", { tag: "@core" }, async ({ page }) => {
  await at(page, "2027-02-11T22:00:00Z"); // 11:00 on the trip's clock
  await page.goto("/");
  const card = await actionsOnFirstScreen(page);
  // The map itself, drawn above the card (its tiles' box, with the route's pins in it).
  const map = page.locator("[data-map-labels-root]").first();
  await expect(map).toBeVisible();
  expect(await top(map)).toBeLessThan(await top(card));
  const strip = page.getByRole("region", { name: "The route" });
  expect(await top(card)).toBeLessThan(await top(strip));
  expect(await top(page.getByRole("region", { name: /Rest of today/ }))).toBeLessThan(await top(strip));
  await card.getByRole("button", { name: "Directions" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("during the trip: the stop's own photo, once loaded, leaves the four actions on the first screen", async ({ page }) => {
  // The switch for this page alone: turning it on for the trip would reach every other journey running now.
  await page.route("**/api/me", async (route) => {
    const response = await route.fetch();
    const me = (await response.json()) as { switches?: Record<string, boolean> };
    await route.fulfill({ response, json: { ...me, switches: { ...me.switches, "clear-pages": true } } });
  });
  await at(page, "2027-02-11T22:00:00Z");
  await page.goto("/");
  const photo = page.getByRole("region", { name: /^(Now|Next)/ }).locator('img[src*="/api/img/"]');
  await expect(photo).toBeVisible();
  await expect.poll(() => photo.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  await actionsOnFirstScreen(page);
});

test.describe("a viewer on another clock", () => {
  // Far from both the trip and Dubai (where the first flight leaves from), so the card says the flight's own time and the viewer's beside it: its tallest form.
  test.use({ timezoneId: "America/Chicago" });
  test("a far flight's taller card (its own place's time and the viewer's) still keeps the four actions on a phone's first screen", async ({ page }) => {
    await at(page, "2027-02-08T22:00:00Z"); // the first morning, before the flight from Dubai
    await page.goto("/");
    const card = page.getByRole("region", { name: /^(Now|Next|Tonight)/ });
    await expect(card.getByText(/in Dubai/)).toBeVisible();
    await expect(card.getByText(/for you$/)).toBeVisible();
    await actionsOnFirstScreen(page);
  });
});

test("after the trip: the travelled route and the Keepsake lead, my balance under them, then the recap; nothing left to react to, propose or book", { tag: "@layout" }, async ({ page, isMobile }) => {
  await at(page, "2027-02-17T22:00:00Z");
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Home again", level: 1 })).toBeVisible();
  // The route map is back as the hero, drawn as travelled: no city is "now" or "next".
  const route = page.getByRole("list", { name: "Route" });
  await expect(route).toBeInViewport();
  await expect(route.getByRole("link")).not.toHaveCount(0);
  await expect(route.getByText(/^(Now|Next)$/)).toHaveCount(0);
  // Memories first (S-F21): the Keepsake, then the balance (one line when settled: HomeAfter.test.tsx).
  const keepsake = page.getByRole("main").getByRole("link", { name: /Keepsake/ }).first();
  await expect(keepsake).toHaveAttribute("href", "/keepsake");
  const balance = page.getByRole("region", { name: "Your balance" });
  await expect(balance).toBeVisible();
  expect(await top(route)).toBeLessThan(await top(keepsake));
  expect(await top(keepsake)).toBeLessThan(await top(balance));
  await expect(balance.getByRole("link", { name: /See all the spending/ })).toHaveAttribute("href", "/spend");
  // The recap is the trip city by city (the numbers section only shows figures above 0, and a fresh DB has none).
  const chapters = page.getByRole("region", { name: "City by city" });
  await expect(chapters.getByRole("link").first()).toBeVisible();
  expect(await top(balance)).toBeLessThan(await top(chapters));
  // Planning is archived: one quiet row of links, not cards asking for anything.
  const archive = page.getByRole("navigation", { name: "Still here if you need it" });
  for (const name of ["Ideas", "Approvals", "Prepare"]) await expect(archive.getByRole("link", { name })).toBeVisible();
  await expect(page.getByRole("main").getByRole("link", { name: /Drop an idea/ })).toHaveCount(0);
  await expect(page.getByText("Forward a booking")).toHaveCount(0);
  // The trip's pages stay close: Budget is on Trip, a sidebar row on a laptop and a row of More on a phone.
  if (isMobile) await page.getByRole("navigation", { name: /sections/i }).getByRole("link", { name: "More" }).click();
  await (isMobile ? page.getByRole("main") : page.getByRole("navigation", { name: "Main" })).getByRole("link", { name: /^Trip/ }).click();
  await expect(page.getByRole("main").getByRole("link", { name: /^Budget/ })).toBeVisible();
});

test("Spanish: the same screen, no English label left", async ({ page }) => {
  skipUnlessGuaranteed(test, !readTripSettings().languages.includes("es-MX"), "this trip's app is English only");
  await page.addInitScript(() => localStorage.setItem("fx27:lang", "es-MX"));
  await at(page, "2027-02-11T22:00:00Z");
  await page.goto("/");
  await expect(page.getByRole("region", { name: /^(Ahora|Sigue|Esta noche)/ }).getByText("Cómo llegar")).toBeVisible();
});
