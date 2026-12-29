import { readFileSync } from "node:fs";
import { join } from "node:path";
import { contentRoot } from "../scripts/content-root";
import { expect, type Page, test } from "@playwright/test";

/**
 * The Map page on a trip day (post-trip review: "what's near us that we could add"). The page's clock is set to
 * 10 Feb (Lisbon: the Belém riverside walk, lunch nearby) and the browser's location to the
 * quay. Adding a stop is refused by the dev worker outside the real today and tomorrow, so the add itself is covered by
 * unit tests; here the button is only found.
 */
const DAY = "2027-02-10";
const QUAY = { latitude: 38.6929, longitude: -9.216 }; // the Belém riverside, Lisbon

test.use({ geolocation: QUAY, permissions: ["geolocation"] });

test.beforeEach(async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: "dev_user", value: "alex@example.com", url: baseURL! }]);
  await page.clock.setFixedTime(new Date(`${DAY}T10:00:00+00:00`)); // 10:00 on the trip's clock (Lisbon, UTC+0 in February)
});

const dayPicker = (page: Page) => page.getByRole("combobox", { name: "Show on the map" });
const list = (page: Page) => page.getByRole("region", { name: /^Near / });

test("opens on today, picks another day, and lays Food over it", { tag: "@core" }, async ({ page }) => {
  await page.goto("/map");
  await expect(dayPicker(page)).toHaveValue(DAY);
  // The day's stops come first in the list, numbered as on the Day page.
  await expect(list(page).getByRole("button").filter({ hasText: "Stop 1" }).first()).toBeVisible();

  // Food over the day: every restaurant in the area not already on it, in the list as well as on the map.
  const food = page.getByRole("group", { name: "Show nearby" }).getByRole("button", { name: /^Food/ });
  await food.click();
  await expect(food).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/layers=food/);
  const options = list(page).getByRole("button", { expanded: false }).filter({ hasNotText: /^\d|Overnight|Stop \d/ });
  await expect.poll(() => options.count()).toBeGreaterThan(1);

  // A row opens with the pin card's actions; today can be changed at once.
  await options.first().click();
  const open = list(page).locator("li").filter({ has: page.getByRole("button", { expanded: true }) });
  await expect(open.getByRole("button", { name: "Directions" })).toBeVisible();
  await expect(open.getByRole("button", { name: "Add to this day" })).toBeVisible();

  // Another day keeps the overlay in the URL; a later day only offers a suggestion.
  await dayPicker(page).selectOption("2027-02-13");
  await expect(page).toHaveURL(/date=2027-02-13/);
  await expect(page).toHaveURL(/layers=food/);

  // Whole trip: back to the layer chips.
  await dayPicker(page).selectOption("trip");
  await expect(page).toHaveURL(/date=trip/);
  await expect(page.getByRole("group", { name: "Layers" })).toBeVisible();
});

test("follows my location and sorts the list by distance from me", async ({ page }) => {
  await page.goto(`/map?date=${DAY}&layers=food`);
  await expect(list(page)).toContainText("Near the plan");
  await list(page).getByRole("button", { name: "Use my location" }).click();
  await expect(list(page)).toContainText("Near you");
  await expect(list(page)).toContainText("Nearest to you first.");
  // Distances are shown on each row now, the stops' too.
  await expect.poll(() => list(page).getByText(/\d+(\.\d)? (m|km)$/).count()).toBeGreaterThan(1);
  await list(page).getByRole("button", { name: "Stop using my location" }).click();
  await expect(list(page)).toContainText("Near the plan");
});

test("the Day page's map opens the Map page on that day", async ({ page }) => {
  await page.goto(`/itinerary/${DAY}`);
  await page.locator("summary").filter({ hasText: "Show map" }).click();
  await page.getByRole("link", { name: "Open in Map" }).click();
  await expect(page).toHaveURL(new RegExp(`/map\\?date=${DAY}`));
  await expect(dayPicker(page)).toHaveValue(DAY);
});

const SHOP_DAY = "2027-02-13"; // the day before the market is already a stop (14 Feb), so the map offers it
const MARKET = { latitude: 38.996, longitude: -8.096 };
const HAS_SHOPS = readFileSync(join(contentRoot(), "data", "shopping.csv"), "utf8").trim().split("\n").length > 1;

test("adding a shop from the map never makes a timed single stop: it goes into a shopping block", async ({ page }) => {
  test.skip(!HAS_SHOPS, "this trip has no shopping rows yet");
  // The fixture trip's one shop is the craft market in Porto, already a stop on 14 Feb: be in Porto the day before, where the map offers it.
  await page.context().setGeolocation(MARKET);
  await page.clock.setFixedTime(new Date(`${SHOP_DAY}T10:00:00+13:00`));
  await page.goto(`/map?date=${SHOP_DAY}&layers=shopping`);
  const options = list(page).getByRole("button", { expanded: false }).filter({ hasNotText: /^\d|Overnight|Stop \d/ });
  await expect.poll(() => options.count()).toBeGreaterThan(0);
  await options.first().click();
  const open = list(page).locator("li").filter({ has: page.getByRole("button", { expanded: true }) });
  const sent = page.waitForRequest((r) => r.url().endsWith("/api/stops/edits") && r.method() === "POST");
  await open.getByRole("button", { name: "Add to this day" }).click();
  const edit = (await sent).postDataJSON();
  if (edit.action === "add") expect(edit).toMatchObject({ kind: "shopping", time: expect.stringMatching(/^\d\d:\d\d$/), end_time: expect.stringMatching(/^\d\d:\d\d$/), refs: [expect.any(String)] });
  else expect(edit).toMatchObject({ action: "block", member: "in" });
});
