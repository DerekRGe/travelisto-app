import { expect, test } from "@playwright/test";

/**
 * The installed app reopens on the page it was closed on (src/lib/resume.ts). A phone closes a Home Screen app left
 * in the background and starts it again at "/"; here `navigator.standalone` stands in for "installed". This is the one journey that
 * shows the app acting on the rule; the rule's other answers (too long ago, a start that names its own page) are src/lib/resume.test.ts.
 */
const KEY = "trip:last-place";

test.beforeEach(async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: "dev_user", value: "alex@example.com", url: baseURL! }]);
  await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { configurable: true, get: () => true }));
});

test("a start at Home a few minutes after leaving Spend goes back to Spend @core", async ({ page }) => {
  await page.addInitScript(([key, at]) => { if (!sessionStorage.getItem("seeded")) { localStorage.setItem(key as string, JSON.stringify({ path: "/spend", y: 0, at })); sessionStorage.setItem("seeded", "1"); } }, [KEY, Date.now() - 5 * 60_000] as const);
  await page.goto("/");
  await expect(page).toHaveURL(/\/spend$/);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  // Moving on is remembered, so the next start follows the person, not the old page.
  await page.goto("/journal");
  await expect.poll(() => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? "{}").path, KEY)).toBe("/journal");
});
