import { expect, test, type Locator, type Page } from "@playwright/test";

/** Food's "Dishes to try": one row above the list opens a sheet of dishes by city; a dish opens its restaurant. */

const dialog = (page: Page) => page.locator("dialog[open]");

/** A real pointer click (a scripted .click() can hide native <dialog> races). */
async function tap(page: Page, loc: Locator) {
  await loc.scrollIntoViewIfNeeded();
  const box = await loc.boundingBox();
  if (!box) throw new Error("not visible");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

test("dishes row opens the dish sheet; a dish opens its restaurant, Back closes it", async ({ page }) => {
  await page.goto("/food");
  const row = page.getByRole("button", { name: /^Dishes to try/ });
  await expect(row).toContainText(/across \d+ cities/);

  await tap(page, row);
  await expect(dialog(page)).toHaveCount(1);
  await expect(dialog(page).getByRole("region", { name: "Lisbon" })).toBeVisible();
  await tap(page, dialog(page).getByRole("button", { name: /^Grilled sardines/ }));

  // Only the restaurant's sheet is open now, and it is in the URL.
  await expect(page).toHaveURL(/#lx-fish-grill$/);
  await expect(dialog(page)).toHaveCount(1);
  await expect(dialog(page).getByRole("heading").first()).not.toHaveText("Dishes to try");
  await page.goBack();
  await expect(dialog(page)).toHaveCount(0);
});

test("dishes row follows the city filter", async ({ page }) => {
  await page.goto("/food?city=sintra");
  await expect(page.getByRole("button", { name: /^Dishes to try/ })).toContainText("in Sintra");
  // The map view has no dishes row.
  await page.goto("/food?view=map");
  await expect(page.getByRole("button", { name: /^Dishes to try/ })).toHaveCount(0);
});
