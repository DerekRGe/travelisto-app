import { expect, test } from "@playwright/test";

/**
 * People in the plan (roadmap 3.11): a prepare task names one person by account id. It is in that person's own list and in nobody else's, and
 * everyone's list shows it under the person's name, never the id. The fixture's driving-licence task is for one of the sample accounts.
 */
const TASK = "Check your driving licence works for the hire car";

async function asPerson(page: import("@playwright/test").Page, email: string) {
  await page.context().addCookies([{ name: "dev_user", value: email, url: test.info().project.use.baseURL ?? "http://127.0.0.1:4173" }]);
  await page.clock.setFixedTime(new Date("2026-12-02T23:00:00Z"));
  await page.goto("/prepare/tasks");
  await expect(page.getByRole("radiogroup", { name: "All tasks" })).toBeVisible();
}

test("a prepare task for one person is in that person's list only, and shows their name", { tag: "@core" }, async ({ page }) => {
  await asPerson(page, "alex@example.com");
  await expect(page.getByText(TASK)).toBeVisible();

  await page.context().clearCookies();
  await asPerson(page, "blair@example.com");
  await expect(page.getByText("Check your passport is valid")).toBeVisible();
  await expect(page.getByText(TASK)).toHaveCount(0);
  await page.getByRole("radio", { name: /^Everyone/ }).click();
  const row = page.getByText(TASK);
  await expect(row).toBeVisible();
  await expect(page.getByText("Alex only")).toBeVisible();
  await expect(page.getByText("seed-alex")).toHaveCount(0);
});
