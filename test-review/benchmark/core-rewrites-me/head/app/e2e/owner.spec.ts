import { expect, test } from "@playwright/test";

test("the trip's owner sees the settings link", { tag: "@core" }, async ({ page }) => {
  await page.route("**/api/me", (route) => route.fulfill({ json: { id: "u1", role: "owner" } }));
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Trip settings" })).toBeVisible();
});
