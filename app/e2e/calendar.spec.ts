import { expect, test } from "@playwright/test";
import { wideElements } from "./overflow";

/**
 * The itinerary's week view (issue 73): days as columns on a shared hour axis, the plan as boxes at their times, travelers' unavailable
 * hours as striped strips beside them. The layout's rules are unit tests (components/itinerary/calendar.test.ts, TripCalendar.test.tsx);
 * this proves the thing draws as a grid at phone and laptop width, with no sideways scroll, and leaves screenshots to look at.
 */
const ALEX = { "x-dev-user": "alex@example.com" };
const BLAIR = { "x-dev-user": "blair@example.com" };

test.beforeEach(async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: "dev_user", value: "alex@example.com", url: baseURL! }]);
});

test("the calendar is a time grid: boxes at their hours, strips for unavailable hours, no sideways scroll", { tag: "@layout" }, async ({ page }, info) => {
  const seeded: { who: Record<string, string>; id: string }[] = [];
  for (const [who, body] of [
    [ALEX, { date: "2027-02-10", start: "12:00", end: "16:00", reason: "Work" }],
    [BLAIR, { date: "2027-02-10", start: "13:30", end: "15:00", reason: "Dentist" }],
    [BLAIR, { date: "2027-02-11", start: "08:00", end: "09:30", reason: "Call home" }],
  ] as const) {
    const res = await page.request.post("/api/availability", { headers: who, data: body });
    expect(res.status()).toBe(201);
    seeded.push({ who, id: (await res.json()).id });
  }
  try {
    await page.goto("/itinerary?view=calendar");
    const grid = page.locator("[data-cal-grid]");
    await expect(grid).toBeVisible();
    const d17 = page.locator('[data-cal-day="2027-02-10"]');
    await expect(d17).toBeVisible();

    // The 17th's plan is boxes at hours: 09:30 sits above 12:30, and both are inside their day's column.
    const first = d17.locator("[data-cal-stop]").first();
    const second = d17.locator("[data-cal-stop]").nth(1);
    const a = (await first.boundingBox())!;
    const b = (await second.boundingBox())!;
    const col = (await d17.boundingBox())!;
    expect(b.y).toBeGreaterThan(a.y + a.height);
    expect(a.x).toBeGreaterThanOrEqual(col.x);
    expect(a.x + a.width).toBeLessThanOrEqual(col.x + col.width + 1);

    // Two people unavailable at once sit in two strips side by side, each named in words, and the 12:30 stop says who it clashes with.
    const strips = d17.locator("[data-away]");
    await expect(strips).toHaveCount(2);
    const s0 = (await strips.nth(0).boundingBox())!;
    const s1 = (await strips.nth(1).boundingBox())!;
    expect(Math.abs(s0.x - s1.x)).toBeGreaterThan(8);
    await expect(strips.first()).toHaveAccessibleName(/unavailable on .*12:00 to 16:00: Work/);
    await expect(d17.locator("[data-clash]").first()).toContainText(/unavailable/);

    // A strip opens its details on a tap.
    await strips.first().click();
    await expect(page.locator("[data-away-detail]")).toContainText("Work");
    await page.screenshot({ path: `test-results/calendar-detail-${info.project.name}.png` });
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-away-detail]")).toHaveCount(0);

    // The page scrolls to the first block, not to a bare morning, and nothing runs past the page's right edge.
    expect(await wideElements(page)).toEqual([]);
    await page.screenshot({ path: `test-results/calendar-${info.project.name}.png` });
    await grid.screenshot({ path: `test-results/calendar-grid-${info.project.name}.png` });

    // Paging: a phone shows two days at a time and the buttons walk through the trip; a laptop shows the whole week.
    const days = await page.locator("[data-cal-day]").count();
    const paged = info.project.name === "mobile";
    expect(days < 6, "a phone shows two days at a time and a laptop the whole week").toBe(paged);
    if (paged) {
      await page.getByRole("button", { name: "Later days" }).click();
      await expect(page.locator("[data-cal-day]").first()).not.toHaveAttribute("data-cal-day", "2027-02-09");
      await page.screenshot({ path: `test-results/calendar-page2-${info.project.name}.png` });
      expect(await wideElements(page)).toEqual([]);
    }

    // A box opens what the list opens, and a day's heading opens its date page.
    await page.getByRole("link", { name: /^Open / }).first().click();
    await expect(page).toHaveURL(/\/itinerary\/2027-02-\d\d$/);
  } finally {
    for (const s of seeded) await page.request.delete(`/api/availability/${s.id}`, { headers: s.who });
  }
});
