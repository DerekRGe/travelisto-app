import { expect, type Page, test } from "@playwright/test";
import { wideElements } from "./overflow";

/**
 * Unavailable hours, redesigned (decided 2026-12-09): the day page's one button and slim chips, the form at phone and laptop width
 * (From and Until apart, the reason wrapping), and the page that lists every block. The rules are Worker tests
 * (worker/availability.test.ts); the parts' behaviour is components/itinerary/Availability.test.tsx. The fixture trip has them on.
 */
const ALEX = { "x-dev-user": "alex@example.com" };
const DAY = "2027-02-10";
const LONG = "Night shift at the hospital, then a long drive home to pick up the kids from school";

test.beforeEach(async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: "dev_user", value: "alex@example.com", url: baseURL! }]);
  await clear(page);
});
test.afterEach(async ({ page }) => clear(page));

async function clear(page: Page) {
  const state = await (await page.request.get("/api/state", { headers: ALEX })).json();
  for (const b of (state.availability ?? []) as { id: string }[]) await page.request.delete(`/api/availability/${b.id}`, { headers: ALEX });
}

test("the day page shows one button, then the form fits a phone, and the hours page lists them by day", { tag: "@layout" }, async ({ page }, info) => {
  const shot = (name: string) => `test-results/hours-${name}-${info.project.name}.png`;
  await page.goto(`/itinerary/${DAY}`);
  const control = page.getByTestId("day-hours");
  await expect(control.getByRole("button", { name: /Add unavailable hours on/ })).toBeVisible();
  await expect(page.getByText("Nobody has marked any hours")).toHaveCount(0);
  await expect(control.getByRole("listitem")).toHaveCount(0);
  await page.screenshot({ path: shot("day-empty") });

  // The form: the time fields never touch, the reason wraps and grows.
  await control.getByRole("button", { name: /Add unavailable hours on/ }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("From", { exact: true }).fill("09:00");
  await form.getByLabel("Until", { exact: true }).fill("17:30");
  const reason = form.getByLabel("Reason");
  await reason.fill(LONG.slice(0, 80));
  // Both boxes are read at one moment: read one after the other, a sheet still scrolling to the reason field moved between the two
  // readings and the fields seemed to overlap (the nightly run on Linux, 2026-12-05).
  const fields = [await form.getByLabel("From", { exact: true }).elementHandle(), await form.getByLabel("Until", { exact: true }).elementHandle()];
  const [from, until] = await page.evaluate((els) => els.map((el) => {
    const r = el!.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  }), fields);
  const apart = from.y + from.height <= until.y - 8 || from.x + from.width <= until.x - 8;
  expect(apart, `From ${JSON.stringify(from)} and Until ${JSON.stringify(until)} must not touch`).toBe(true);
  // Its laid-out height (the sheet may still be scaling in as it opens, which a bounding box includes).
  expect(await form.getByLabel("From", { exact: true }).evaluate((el) => (el as HTMLElement).offsetHeight)).toBeGreaterThanOrEqual(44);
  const box = (await reason.boundingBox())!;
  expect(box.height, "the reason grows to show its words").toBeGreaterThan(50);
  expect(await reason.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await expect(form.getByTestId("hours-zone")).toContainText("trip time");
  await form.screenshot({ path: shot("form") });
  // On a phone the sheet scrolls: the times, the zone line and the long reason, together.
  await reason.scrollIntoViewIfNeeded();
  await form.screenshot({ path: shot("form-reason") });
  await form.getByRole("button", { name: "Save hours" }).click();
  await expect(form).toBeHidden();

  // The day page with hours: a slim chip, still no section.
  await expect(control.getByRole("listitem").filter({ hasText: "09:00–17:30" })).toBeVisible();
  expect(await wideElements(page)).toEqual([]);
  await page.screenshot({ path: shot("day-hours") });

  // The hours page, from the day: several days at once for a traveler, entered by the owner.
  await control.getByRole("link", { name: "All unavailable hours" }).click();
  await expect(page).toHaveURL(/\/itinerary\/hours$/);
  await page.getByRole("button", { name: "Add hours" }).first().click();
  const add = page.getByRole("dialog");
  await add.getByLabel("Whose hours").selectOption({ label: "Blair" });
  for (const d of ["11 Feb", "12 Feb"]) await add.getByRole("button", { name: new RegExp(d) }).click();
  await add.getByLabel("From", { exact: true }).fill("08:00");
  await add.getByLabel("Until", { exact: true }).fill("12:00");
  await add.getByRole("button", { name: "Work", exact: true }).click();
  await add.getByRole("button", { name: "Save for 2 days" }).click();
  await expect(add).toBeHidden();
  const days = page.locator("[data-hours-day]");
  await expect(days).toHaveCount(3);
  await expect(page.locator('[data-hours-day="2027-02-11"]')).toContainText("added by Alex");
  await expect(page.locator(`[data-hours-day="${DAY}"]`).getByRole("link")).toHaveAttribute("href", `/itinerary/${DAY}`);
  expect(await wideElements(page)).toEqual([]);
  await page.screenshot({ path: shot("page"), fullPage: true });
});
