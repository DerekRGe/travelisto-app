import { expect, test, type Locator, type Page } from "@playwright/test";

/** The Explore filter bar: one Filter button opens a sheet; active filters show as removable chips. Currency lives in the user menu. */

const dialog = (page: Page) => page.locator("dialog[open]");

/** A real pointer click (a scripted .click() can hide native <dialog> races). */
async function tap(page: Page, loc: Locator) {
  await loc.scrollIntoViewIfNeeded();
  const box = await loc.boundingBox();
  if (!box) throw new Error("not visible");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

test("filter sheet: pick a city, a chip appears, removing it clears the filter", async ({ page }) => {
  await page.goto("/experiences");
  await expect(page.locator("main article").first()).toBeVisible();
  // No currency switch on the page any more, and no chip row while nothing is filtered.
  await expect(page.locator('main [aria-label="Show prices in"]')).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Active filters" })).toHaveCount(0);
  // With every city showing, the list is grouped under city headings.
  await expect(page.locator("main section h2").first()).toBeVisible();

  await tap(page, page.getByRole("button", { name: "Filter", exact: true }));
  await expect(dialog(page)).toBeVisible();
  const cities = dialog(page).getByRole("group", { name: "City" });
  await tap(page, cities.getByRole("button", { name: /^Sintra/ }));
  // Applies at once (URL state), before Done.
  await expect(page).toHaveURL(/[?&]city=sintra/);
  await expect(cities.getByRole("button", { name: /^Sintra/ })).toHaveAttribute("aria-pressed", "true");
  await tap(page, dialog(page).getByRole("button", { name: /^Done/ }));
  await expect(dialog(page)).toHaveCount(0);

  await expect(page.getByRole("button", { name: "Filter, 1 active" })).toBeVisible();
  const chip = page.getByRole("button", { name: "Remove filter: Sintra" });
  await expect(chip).toBeVisible();
  // Every card left is in Sintra: its heading, and none for other cities.
  await expect(page.locator("main section h2")).toHaveCount(1);
  await expect(page.locator("main section h2")).toContainText("Sintra");

  await tap(page, chip);
  await expect(page).not.toHaveURL(/city=/);
  await expect(page.getByRole("group", { name: "Active filters" })).toHaveCount(0);
});

test("type filter and Clear all", async ({ page }) => {
  await page.goto("/experiences?kind=sight&city=sintra");
  await expect(page.getByRole("button", { name: "Filter, 2 active" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove filter: Sights" })).toBeVisible();
  await tap(page, page.getByRole("button", { name: "Filter, 2 active" }));
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).getByRole("group", { name: "Type" }).getByRole("button", { name: /^Sights/ })).toHaveAttribute("aria-pressed", "true");
  await tap(page, dialog(page).getByRole("button", { name: "Clear all" }));
  await expect(page).not.toHaveURL(/kind=|city=/);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Filter", exact: true })).toBeVisible();
});

test("a deep link clears a filter that would hide its item", async ({ page }) => {
  // A restaurant in Sintra, opened while the list is filtered to Lisbon.
  await page.goto("/food?city=lisbon#si-village-bakery");
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).getByRole("heading", { level: 2 })).toContainText(/Padaria da Vila/i);
  await expect(page).not.toHaveURL(/city=/);
  await expect(page.locator('article[id="si-village-bakery"]')).toBeAttached();
});

test("the map is an icon toggle in the bar", async ({ page }) => {
  await page.goto("/experiences");
  await expect(page.locator("main article").first()).toBeVisible();
  const map = page.getByRole("button", { name: "Map", exact: true });
  await expect(map).toHaveAttribute("aria-pressed", "false");
  await tap(page, map);
  await expect(page).toHaveURL(/view=map/);
  await expect(map).toHaveAttribute("aria-pressed", "true");
  await tap(page, map);
  await expect(page).not.toHaveURL(/view=map/);
});

/**
 * The app offers another currency only once the trip's database holds exchange rates, and it gets them when a spend or a booking is
 * saved (or from the cron, which a test server never runs). So this journey saves a spend and removes it first. It used to pass only
 * because a money journey had run before it on the same database; with a database per worker (e2e/servers.ts) nothing promises that.
 */
async function storeRates(page: Page) {
  const headers = { "x-dev-user": "alex@example.com" };
  const id = `ex-${Math.random().toString(36).slice(2, 14).padEnd(6, "0")}`;
  const made = await page.request.put(`/api/expenses/${id}`, { headers, data: { kind: "expense", paid_by: "Alex", amount: 1, currency: "EUR", description: `Rates for the currency journey ${Date.now()}`, category: "food", date: "2027-02-09", split: ["Alex"] } });
  expect(made.status()).toBe(200);
  const state = await (await page.request.get("/api/state", { headers })).json();
  const row = state.expenses.find((e: { id: string }) => e.id === id);
  expect((await page.request.delete(`/api/expenses/${id}`, { headers: { ...headers, "x-expense-base-version": String(row.version) } })).status()).toBe(200);
  expect(Object.keys(state.fx_latest?.rates ?? {}), "the rate service answered, so the database holds rates").not.toEqual([]);
}

test("currency is set on the Settings page and applies everywhere", async ({ page }) => {
  await storeRates(page);
  await page.goto("/food");
  await expect(page.locator("main article").first()).toBeVisible();
  // Phones: the avatar in the header. Laptops: the person's pill at the foot of the sidebar. Both open the Settings page.
  await tap(page, page.getByRole("link", { name: /Settings/ }).locator("visible=true").first());
  await expect(page).toHaveURL(/\/settings$/);
  // The list says the currency in force; "Display & language" holds the choice (a page of its own on a phone, the panel beside the list on a laptop).
  await tap(page, page.locator("main").getByRole("link", { name: /Display & language/ }));
  await expect(page).toHaveURL(/\/settings\/display$/);
  // One choice of several: a radio group (the shared Segmented control).
  const cur = page.locator("main").getByRole("radiogroup", { name: "Show prices in" });
  await tap(page, cur.getByRole("radio", { name: "US Dollar" }));
  await expect(cur.getByRole("radio", { name: "US Dollar" })).toBeChecked();
  await expect(cur.getByRole("radio", { checked: true })).toHaveCount(1);
  await page.goBack();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByTestId("settings-summary-display").locator("visible=true")).toContainText("USD");
  await page.goBack();
  await expect(page).toHaveURL(/\/food$/);
  await expect(page.locator("main article").filter({ hasText: "US$" }).first()).toBeVisible();
  // Stored per person (this device): still USD after a reload, and on another page too.
  await page.reload();
  await expect(page.locator("main article").filter({ hasText: "US$" }).first()).toBeVisible();
  await page.goto("/experiences");
  await expect(page.locator("main article").filter({ hasText: "US$" }).first()).toBeVisible();
});

test("next steps through the cards in the order shown, across city headings", async ({ page }) => {
  // One column on a phone: DOM order is the display order.
  // One Next per card: a long list (37 places to eat) outruns the 30 s default on CI runners.
  test.slow();
  await page.goto("/food");
  await expect(page.locator("main article").first()).toBeVisible();
  // Each city's options under "Other options" come next in the order, so open them all first.
  const closed = page.locator("main details:not([open]) > summary").filter({ hasText: "Other options" });
  while ((await closed.count()) > 0) await closed.first().click();
  const ids = await page.locator("main article").evaluateAll((els) => els.map((e) => e.id));
  expect(await page.locator("main section h2").count()).toBeGreaterThan(1);
  await tap(page, page.locator(`article[id="${ids[0]}"] button`).first());
  await expect(dialog(page)).toBeVisible();
  expect(ids.slice(1)).not.toHaveLength(0);
  for (const id of ids.slice(1)) {
    // The address changes a moment before the sheet redraws, so a Next pressed in that gap still belongs to the card
    // before and goes nowhere. Nobody taps that fast: press again only while the address hasn't moved.
    await expect(async () => {
      if (!page.url().endsWith(`#${id}`)) await dialog(page).getByRole("button", { name: "Next", exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`#${id}$`), { timeout: 2000 });
    }).toPass();
  }
  await expect(dialog(page).getByRole("button", { name: "Next", exact: true })).toBeDisabled();
});
