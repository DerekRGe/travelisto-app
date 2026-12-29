import { expect, test } from "@playwright/test";

// View as family: the app loads as one role, with the family plan and screens.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("fx27:view-as-family", "1"));
});

/** The photo credit corner needs a photo to credit. e2e/prepare.ts puts a generated one into the local R2 (and the generated .e2e/trip/data/images.csv names it), so a run without it is broken, not skippable. */
const expectPhotos = async (page: import("@playwright/test").Page) => expect((await page.request.get("/api/img/4db92b8684d7-f.webp")).ok(), "the test photo e2e/prepare.ts seeds is missing from the local R2").toBe(true);

const search = (page: import("@playwright/test").Page) => page.getByRole("button", { name: /search/i }).locator("visible=true").first();

test("search: a suggested city opens its chapter, not a travelers' page", async ({ page }) => {
  await page.goto("/");
  await search(page).click();
  await page.getByRole("option", { name: "Lisbon", exact: true }).click();
  await expect(page).toHaveURL(/\/itinerary#lisbon$/);
  await expect(page.getByText("Just for the travelers")).toHaveCount(0);
  await expect(page.locator("#lisbon")).toBeInViewport();
});

test("search: a typed place opens the day it's on", async ({ page }) => {
  await page.goto("/");
  await search(page).click();
  await page.getByRole("combobox").fill("riverside walk");
  await page.getByRole("option").first().click();
  await expect(page).toHaveURL(/\/itinerary\/2027-02-\d\d/);
  await expect(page.getByText("Just for the travelers")).toHaveCount(0);
});

test("an old traveler link lands on the family page for the same place", async ({ page }) => {
  await page.goto("/destinations/lisbon");
  await expect(page).toHaveURL(/\/itinerary#lisbon$/);
  await expect(page.getByText("Just for the travelers")).toHaveCount(0);
});

test("a city that isn't in the family plan says so instead of opening something empty", async ({ page }) => {
  await page.goto("/destinations/wintervale");
  await expect(page.getByText("Just for the travelers")).toBeVisible();
});

test("a failed plan shows Retry, and Retry recovers", async ({ page }) => {
  let block = true;
  await page.route("**/content/family.json", (route) => (block ? route.abort() : route.continue()));
  await page.goto("/itinerary/2027-02-12");
  await expect(page.getByRole("alert")).toBeVisible();
  block = false;
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.locator("h1")).toBeVisible();
});

test("photos that can't load fold away and leave the titles", async ({ page }) => {
  await page.route("**/api/img/**", (route) => route.abort());
  await page.goto("/itinerary");
  await expect(page.locator(".photo-collapse.is-gone").first()).toBeAttached();
  await expect(page.locator("h2", { hasText: "Lisbon" }).first()).toBeVisible();
});

test("map: a pin's details open the itinerary, not a travelers' page", async ({ page }) => {
  await page.goto("/map");
  const browse = page.locator("summary").filter({ hasText: /\d/ }).first();
  await browse.focus();
  await page.keyboard.press("Enter");
  await browse.locator("xpath=following-sibling::ul//button").first().click();
  await page.getByRole("button", { name: "See details" }).first().click();
  await expect(page).toHaveURL(/\/itinerary/);
  await expect(page.getByText("Just for the travelers")).toHaveCount(0);
});

test("keyboard: search opens with the shortcut and arrows move the highlight", { tag: "@laptop" }, async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("main")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  const input = page.getByRole("combobox");
  await expect(input).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator('[role=option][aria-selected=true]')).toHaveCount(1);
});

test("a deep link stays on its chapter when failed photos fold away above it", async ({ page }) => {
  // Slow failures: the photos fold after the scroll to the chapter has finished.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/api/img/**", async (route) => {
    await new Promise((done) => setTimeout(done, 800));
    await route.abort();
  });
  // A later chapter: the photos that fold are in the chapters above it, which is what moves it. (The first chapter has nothing above it to fold.)
  await page.goto("/itinerary#porto");
  const target = page.locator("#porto");
  await expect(target).toBeAttached();
  await expect(page.locator("#lisbon .photo-collapse.is-gone").first()).toBeAttached();
  await page.waitForTimeout(1500);
  const top = await target.evaluate((el) => el.getBoundingClientRect().top);
  expect(top).toBeGreaterThanOrEqual(0);
  expect(top).toBeLessThan(160);
});

test("a city plate's photo credit opens without leaving the page", async ({ page }) => {
  await expectPhotos(page);
  await page.goto("/itinerary");
  const plate = page.locator("#lisbon .plate");
  await plate.getByLabel("Photo credit").click();
  await expect(plate.locator("details p")).toContainText("Photo:");
  await expect(page).toHaveURL(/\/itinerary$/);
});

test("a city photo's credit is readable, and Days keeps one list of credits", async ({ page }) => {
  await expectPhotos(page);
  await page.goto("/itinerary");
  const corner = page.locator(".plate summary").first();
  await expect(corner).toBeVisible();
  await corner.scrollIntoViewIfNeeded();
  await corner.click();
  const panel = page.locator(".plate details[open] > div").first();
  await expect(panel).toBeVisible();
  const box = (await panel.boundingBox())!;
  expect(box.width).toBeGreaterThan(200);
  const plate = (await page.locator(".plate").first().boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(plate.x);
  expect(box.x + box.width).toBeLessThanOrEqual(plate.x + plate.width);
  // At most: the list goes when none of the photos can load, and local dev has few.
  expect(await page.locator("main details > summary", { hasText: /^Photo credits?$/ }).count()).toBeLessThanOrEqual(1);
});
