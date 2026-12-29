import { expect, test } from "@playwright/test";
import { coveredByButton, underTabBar } from "./add-button-clear";

/**
 * Roadmap Q.21: at a phone's width the Add button covers nothing a person reads or presses, as the page first loads and at its end.
 * One check over the five pages that showed the problem; the helper (add-button-clear.ts) reads every text line and control in the page.
 */
test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

const PAGES = [
  ["Home", "/"],
  ["Prepare", "/prepare"],
  ["Budget", "/budget"],
  ["a day", "/itinerary/2027-02-10"],
  ["Settings", "/settings"],
] as const;

test("at 390px the Add button is over no text or control, at rest and at the end of each page", async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: "dev_user", value: "alex@example.com", url: baseURL! }]);
  const found: string[] = [];
  for (const [name, path] of PAGES) {
    await page.goto(path);
    await expect(page.locator("h1")).toBeVisible();
    const add = page.getByRole("button", { name: "Add to the trip" });
    await expect(add).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    // The page is as first loaded once its height stops changing (the plan arrives after the first paint).
    let last = -1;
    await expect
      .poll(async () => {
        const h = await page.evaluate(() => document.documentElement.scrollHeight);
        const same = h === last;
        last = h;
        return same;
      })
      .toBe(true);
    for (const covered of await coveredByButton(page, add)) found.push(`${name} at rest: ${covered.what} at ${JSON.stringify(covered.box)}`);

    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect.poll(() => page.evaluate(() => Math.ceil(window.scrollY + window.innerHeight) >= document.documentElement.scrollHeight - 1)).toBe(true);
    await expect(add).toBeVisible();
    for (const covered of await coveredByButton(page, add)) found.push(`${name} at the end: ${covered.what} at ${JSON.stringify(covered.box)}`);
    for (const line of await underTabBar(page)) found.push(`${name} at the end: ${line}`);
  }
  expect(found, "the Add button must sit where no text or control is (Shell.tsx MobileHeader)").toEqual([]);
});
