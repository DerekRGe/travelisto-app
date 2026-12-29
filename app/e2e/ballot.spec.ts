import { expect, test } from "@playwright/test";
import { readTripSettings } from "../scripts/content-root";
import { skipUnlessGuaranteed } from "./sandbox-guarantee";

/**
 * A ballot is a short list (post-trip UX review U12): Home's "waiting for your reactions" row opens the ballot view of
 * its collection page (?ballot=<id>), which shows only that ballot's options under its question, close date and
 * result, with Show all back to the whole list. You react in an option's sheet, never on its card.
 */
test.beforeEach(async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: "dev_user", value: "casey@example.com", url: baseURL! }]);
});

test("Home opens one ballot's options only; Show all brings back the whole list", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-02T23:00:00Z")); // planning
  await page.goto("/");
  const link = page.locator("main a[href*='ballot=']").first();
  // The row appears once the plan has loaded; counting at once would skip a trip that has a ballot. Only a trip with none waits out the time.
  await link.waitFor({ state: "attached", timeout: 10_000 }).catch(() => undefined);
  skipUnlessGuaranteed(test, (await link.count()) === 0, "no ballot waits for Casey in this data");
  await link.click();
  await expect(page).toHaveURL(/[?&]ballot=/);
  const header = page.locator("[data-ballot-view]");
  await expect(header.getByRole("heading", { level: 2 })).toHaveText(/\?$/);
  await expect(header).toContainText(new RegExp(`Closes .*\\(${readTripSettings().country} time\\)`));
  const cards = page.locator("main article");
  const n = await cards.count();
  expect(n).toBeGreaterThanOrEqual(2);
  expect(n).toBeLessThanOrEqual(5);
  // No buttons on the cards: an option's sheet has the reaction toggles (the ballot's facts stay in this header).
  await expect(cards.getByRole("button", { name: /^Top pick: \S/ })).toHaveCount(0);
  await cards.first().locator("h3 button").click();
  await expect(page.locator("dialog[open]").getByRole("group", { name: /^Reactions to \S/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog[open]")).toHaveCount(0);

  await header.getByRole("button", { name: "Show all" }).click();
  await expect(page).not.toHaveURL(/ballot=/);
  await expect(page.locator("[data-ballot-view]")).toHaveCount(0);
  expect(await page.locator("main article").count()).toBeGreaterThan(n);
});
