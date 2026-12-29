import { expect, test } from "@playwright/test";
import { readTripSettings } from "../scripts/content-root";
import { setAccountLanguage } from "./account-language";
import { wideElements } from "./overflow";
import { skipUnlessGuaranteed } from "./sandbox-guarantee";

// The app in Mexican Spanish (docs/spanish-plan.md). The language is saved on the account through the API and read back (e2e/account-language.ts),
// and each test puts the old one back, so the English tests that run after it on the same server are not changed. An English-only trip skips it.
skipUnlessGuaranteed(test, !readTripSettings().languages.includes("es-MX"), "this trip's app is English only");
let restore: (() => Promise<void>) | undefined;
test.beforeEach(async ({ page }) => {
  restore = await setAccountLanguage(page, "es-MX");
});
test.afterEach(async () => {
  await restore?.();
  restore = undefined;
});

// Spanish runs longer than English: nothing may push the page sideways on a phone. No `@layout` tag: the phone is the narrow screen
// this guards, so the sweep runs there only (roadmap T.3).
const routes = ["/", "/itinerary", `/itinerary/${readTripSettings().dates.start}`, "/transport", "/hotels", "/food", "/experiences", "/map", "/prepare", "/budget", "/spend", "/bookings", "/backlog", "/people", "/plan/edit", "/look"];

for (const route of routes) {
  test(`${route} in Spanish renders without horizontal page overflow`, async ({ page }) => {
    await page.goto(route);
    await expect(page.locator("html")).toHaveAttribute("lang", "es-MX");
    await expect(page.locator("h1")).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    // The shell clips sideways overflow, so the document reads 0 however wide a card is: read each element too (e2e/overflow.ts).
    expect(await wideElements(page), `${route} in Spanish: something is wider than the page`).toEqual([]);
  });
}

test("the interface follows the account's language", { tag: "@core" }, async ({ page }) => {
  await page.goto("/spend");
  await expect(page.locator("h1")).toContainText("Gastos");
  await expect(page.getByRole("link", { name: "Inicio" }).first()).toBeVisible();
});

test("an idea written in English offers Traducir to a Spanish reader", async ({ page, request }) => {
  const title = `Night market after dinner ${Date.now()}`;
  const made = await request.post("/api/backlog", { data: { type: "idea", title, body: "I think we should go there on the first night" } });
  expect(made.ok()).toBeTruthy();
  const { id } = await made.json();
  try {
    // The list row opens the idea's sheet; the sheet offers the translation.
    await page.goto("/backlog");
    await page.getByRole("button", { name: title }).click();
    const sheet = page.locator("dialog[open]");
    await expect(sheet.getByRole("button", { name: "Traducir" }).first()).toBeVisible();
  } finally {
    await request.delete(`/api/backlog/${id}`);
  }
});
