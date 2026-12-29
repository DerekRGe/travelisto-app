import { expect, test } from "@playwright/test";
import { wideElements } from "./overflow";

/**
 * Unavailable hours and the calendar (issue 73). A traveler marks hours on a day, and the itinerary's calendar view shows them beside the plan,
 * told apart in words, at phone and laptop width. The rules (ownership, validation, retry, who can read them) are Worker tests
 * (worker/availability.test.ts); the calendar's layout and the follower's view are unit tests (components/itinerary/calendar.test.ts, TripCalendar.test.tsx), and its look is e2e/calendar.spec.ts.
 */
const ALEX = { "x-dev-user": "alex@example.com" };

test.beforeEach(async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: "dev_user", value: "alex@example.com", url: baseURL! }]);
});

test("a traveler adds hours on a day and sees them in the calendar view, with no sideways scroll", async ({ page }) => {
  const date = "2027-02-12";
  await page.goto(`/itinerary/${date}`);
  await page.getByRole("button", { name: /Add unavailable hours on/ }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("From", { exact: true }).fill("13:00");
  await form.getByLabel("Until", { exact: true }).fill("15:30");
  await form.getByRole("button", { name: "Work", exact: true }).click();
  await form.getByRole("button", { name: "Save hours" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "13:00–15:30" })).toBeVisible();

  await page.goto("/itinerary?view=calendar");
  const day = page.locator(`[data-cal-day="${date}"]`);
  await expect(page.locator("[data-cal-grid]")).toBeVisible();
  // A phone shows two days at a time: page on until the day is there.
  for (let i = 0; i < 4 && (await day.count()) === 0; i++) await page.getByRole("button", { name: "Later days" }).click();
  const strip = day.locator("[data-away]");
  await expect(strip).toHaveAccessibleName(/unavailable on .*13:00 to 15:30: Work/);
  await expect(day.getByRole("link", { name: /^Open / })).toHaveAttribute("href", `/itinerary/${date}`);
  expect(await wideElements(page)).toEqual([]);

  // Back to the list: the switch keeps the existing view as it was.
  await page.getByRole("radio", { name: "List" }).click();
  await expect(page.locator(`[data-day="${date}"]`)).toBeVisible();

  // Clean up (the sandbox is fresh each run, but a second project shares it).
  const state = await (await page.request.get("/api/state", { headers: ALEX })).json();
  for (const b of (state.availability ?? []) as { id: string }[]) await page.request.delete(`/api/availability/${b.id}`, { headers: ALEX });
});
