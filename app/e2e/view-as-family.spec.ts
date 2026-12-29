import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

/**
 * The settings journey. Settings is a page (roadmap U.4) whose list opens four places (roadmap D.16): the sidebar's person and the
 * phone's avatar open it; "This trip" is the travelers', and the trip's own pages (People, Trip look, the trip profile, History) open
 * from it and come back to it by Back. An owner changes a group rule there, which waits for "Apply changes". Then a traveler previews
 * the family view from it and returns. With EVIDENCE_DIR set, the page (owner and follower) and the sidebar are screenshotted there.
 */
const shots = process.env.EVIDENCE_DIR;

test("Settings is a short list that opens four places; This trip is the travelers', and its pages come back to it", { tag: "@layout" }, async ({ page, browser, baseURL }, info) => {
  const proj = info.project.name;
  const phone = proj === "mobile";
  if (shots) mkdirSync(shots, { recursive: true });
  // Tall enough that the sidebar's screenshot shows all of it (as the "before" one did).
  if (shots && proj === "desktop") await page.setViewportSize({ width: 1280, height: 1400 });
  // While planning, when the sidebar is at its longest.
  await page.clock.setFixedTime(new Date("2026-12-03T12:00:00Z"));
  await page.goto("/");
  await expect(page.locator("main h1").first()).toBeVisible();
  if (shots && proj === "desktop") await page.locator("aside").first().screenshot({ path: join(shots, "sidebar-after.png") });
  // Laptop: the person at the foot of the sidebar. Phone: the avatar in the header. Both are the link "Settings".
  await page.getByRole("link", { name: /Settings/ }).locator("visible=true").first().click();
  await expect(page).toHaveURL(/\/settings$/);
  const main = page.locator("main");
  await expect(main.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  // The list: four places, each saying the choice in force. A phone shows the list alone; a laptop opens the first place beside it.
  const list = phone ? main.getByRole("region", { name: "Settings" }) : main.getByRole("navigation", { name: "Settings" });
  await expect(list.getByRole("link")).toHaveText([/^Display & language/, /^Notifications/, /^This trip/, /^Help & account/]);
  await expect(main.getByTestId("settings-summary-notifications")).not.toHaveText("Loading…");
  if (phone) await expect(main.getByRole("switch")).toHaveCount(0);
  else await expect(main.getByRole("heading", { level: 2, name: "Display & language" })).toBeVisible();
  if (shots) await page.screenshot({ path: join(shots, `settings-owner-${proj}.png`), fullPage: true });

  // This trip, at its own address. On a phone it is a page under Settings: Back returns to the list, to the row that was opened.
  // On a laptop at 200% text the place stacks under the list (roadmap D.18): its name, where focus lands, is scrolled into view.
  if (!phone) await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await list.getByRole("link", { name: /^This trip/ }).click();
  await expect(page).toHaveURL(/\/settings\/trip$/);
  const tripHeading = main.getByRole("heading", { name: "This trip", exact: true });
  await expect(tripHeading).toBeVisible();
  if (!phone) {
    await expect(tripHeading).toBeFocused();
    await expect(tripHeading).toBeInViewport({ ratio: 1 });
    // Stacked indeed: the place starts below the list, not beside it.
    expect((await tripHeading.boundingBox())!.y).toBeGreaterThan((await list.boundingBox())!.y + (await list.boundingBox())!.height - 1);
    await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  }
  if (phone) {
    await main.getByRole("link", { name: "Settings", exact: true }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(list.getByRole("link", { name: /^This trip/ })).toBeFocused();
    await page.goBack();
    await expect(page).toHaveURL(/\/settings\/trip$/);
  }

  // Each of the trip's own pages opens from This trip, keeps its address, and its Back goes to This trip.
  const trip = main.getByRole("region", { name: "This trip" });
  for (const [name, path] of [["People", "/people"], ["Trip look", "/look"], ["Trip profile", "/profile"], ["History", "/history"]] as const) {
    await trip.getByRole("link", { name: new RegExp(`^${name}`) }).click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await main.getByRole("link", { name: "This trip", exact: true }).click();
    await expect(page).toHaveURL(/\/settings\/trip$/);
  }

  // A group rule: a pick waits, survives a reload still not applied, and changes the trip only on "Apply changes". Then put back.
  const rules = main.getByRole("region", { name: "Group rules" });
  const inForce = (await rules.getByTestId("group-rule-stop_edits").innerText()).trim();
  const [other, back] = inForce === "Any trip day" ? ["Today and tomorrow only", "Any trip day"] : ["Any trip day", "Today and tomorrow only"];
  const choose = async (label: string) => {
    const row = rules.getByRole("button", { name: /Changing a day's stops/ });
    if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
    await rules.getByRole("radio", { name: new RegExp(`^${label}`) }).check();
  };
  await choose(other);
  await expect(rules.getByText("Not applied yet.")).toBeVisible();
  await page.reload();
  await expect(rules.getByTestId("group-rule-stop_edits")).toHaveText(other);
  await expect(rules.getByText("Not applied yet.")).toBeVisible();
  await rules.getByRole("button", { name: "Cancel" }).click();
  await expect(rules.getByTestId("group-rule-stop_edits")).toHaveText(inForce);
  await choose(other);
  await rules.getByRole("button", { name: "Apply changes" }).click();
  await expect(rules.getByText("Applied for everyone.")).toBeVisible();
  await page.reload();
  await expect(rules.getByTestId("group-rule-stop_edits")).toHaveText(other);
  await choose(back);
  await rules.getByRole("button", { name: "Apply changes" }).click();
  await expect(rules.getByText("Applied for everyone.")).toBeVisible();
  await expect(rules.getByTestId("group-rule-stop_edits")).toHaveText(inForce);

  // A traveler who is not an owner: This trip with what they could open before (People, not the look), the rules read-only.
  const traveler = await browser.newContext({ ...info.project.use, baseURL });
  try {
    await traveler.addCookies([{ name: "dev_user", value: "blair@example.com", url: baseURL! }]);
    const b = await traveler.newPage();
    if (proj === "desktop") await b.setViewportSize({ width: 1280, height: 1400 });
    await b.clock.setFixedTime(new Date("2026-12-03T12:00:00Z"));
    await b.goto("/settings/trip");
    const bTrip = b.locator("main").getByRole("region", { name: "This trip" });
    await expect(bTrip.getByRole("link", { name: /^People/ })).toBeVisible();
    await expect(bTrip.getByRole("link", { name: /^Trip look/ })).toHaveCount(0);
    const bRules = b.locator("main").getByRole("region", { name: "Group rules" });
    await expect(bRules).toBeVisible();
    await expect(bRules.getByRole("button")).toHaveCount(0);
    if (shots && proj === "desktop") await b.screenshot({ path: join(shots, "settings-traveler-desktop.png"), fullPage: true });
    // On a wide screen, a sidebar heading opens its hub, where the pages the sidebar leaves out are.
    if (proj === "desktop") {
      await b.locator("aside nav").getByRole("link", { name: "Explore" }).click();
      await expect(b).toHaveURL(/\/explore$/);
      await expect(b.locator("main").getByRole("link", { name: /^Culture/ })).toBeVisible();
    }
  } finally {
    await traveler.close();
  }

  // A follower: the list without This trip, whose address opens the list; the way to every trip is under Help & account.
  const follower = await browser.newContext({ ...info.project.use, baseURL });
  try {
    await follower.addCookies([{ name: "dev_user", value: "mum@example.com", url: baseURL! }]);
    const f = await follower.newPage();
    await f.clock.setFixedTime(new Date("2026-12-03T12:00:00Z"));
    await f.goto("/settings/trip");
    await expect(f).toHaveURL(/\/settings$/);
    await expect(f.locator("main").getByRole("link", { name: /^Display & language/ })).toBeVisible();
    await expect(f.locator("main").getByRole("link", { name: /^This trip/ })).toHaveCount(0);
    await f.goto("/settings/account");
    await expect(f.locator("main").getByRole("link", { name: "All trips" })).toBeVisible();
    await f.goto("/settings");
    await expect(f.locator("main").getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
    if (shots) await f.screenshot({ path: join(shots, `settings-follower-${proj}.png`), fullPage: true });

    // On a trip day, on a 390 by 844 phone, the follower's first screen names the place they are in today and what they
    // are doing now, with no scrolling, the first visit's welcome card and all (roadmap D.6, O-F28).
    await f.setViewportSize({ width: 390, height: 844 });
    await f.clock.setFixedTime(new Date("2027-02-11T22:00:00Z"));
    await f.goto("/");
    const title = f.locator("main h1");
    await expect(title).toHaveText(/^In \S.* today$/);
    const doing = f.locator("main h2", { hasText: /^Now: \S/ }).first();
    await expect(doing).toBeVisible();
    expect(await f.evaluate(() => window.scrollY)).toBe(0);
    // Above the phone's tab bar (64 px and the safe area), not just above the bottom of the window.
    const tabTop = await f.locator("nav.tabbar").evaluate((n) => n.getBoundingClientRect().top);
    for (const el of [title, doing]) {
      const box = await el.boundingBox();
      expect(box, "measured").not.toBeNull();
      expect(box!.y + box!.height, await el.innerText()).toBeLessThanOrEqual(Math.min(844, tabTop));
    }
  } finally {
    await follower.close();
  }
});

test("a traveler can preview the family view and return", async ({ page, baseURL }) => {
  const post = (id: string, travelers_only: boolean) =>
    page.request.post(`${baseURL}/api/journal`, { headers: { "x-dev-user": "blair@example.com" }, data: { id, trip_date: "2027-02-11", body: `Body ${id}`, travelers_only } });
  const open = `post-${Date.now()}a`;
  const hidden = `post-${Date.now()}b`;
  await post(open, false);
  await post(hidden, true);

  // A trip day, so the family Home shows the day on the trip's clock (after the trip it becomes "They're home").
  await page.clock.setFixedTime(new Date("2027-02-11T22:00:00Z"));
  await page.goto("/");
  await page.getByRole("link", { name: /Settings/ }).locator("visible=true").first().click();
  await expect(page).toHaveURL(/\/settings$/);
  await page.locator("main").getByRole("link", { name: /^This trip/ }).click();
  const plan = page.waitForResponse((r) => r.url().endsWith("/content/family.json"));
  // A thing to open, not a switch: nothing about the person's role changes.
  await page.getByRole("button", { name: "Preview family view" }).click();
  await plan;
  await expect(page.getByText("You're previewing the family view")).toBeVisible();
  // An owner previewing sees what family see: no This trip, at its address or in the list.
  await page.goto("/settings/trip");
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.locator("main").getByRole("link", { name: /^This trip/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Exit preview" })).toBeVisible();
  await page.goto("/");
  await expect(page.locator("main h1")).toHaveText(/^In \S.* today$/);
  await page.goto("/budget");
  await expect(page.getByText("Just for the travelers")).toBeVisible();
  await page.goto("/journal");
  await expect(page.getByText(`Body ${open}`)).toBeVisible();
  await expect(page.getByText(`Body ${hidden}`)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "New journal post" })).toHaveCount(0);

  await page.getByRole("button", { name: "Exit preview" }).click();
  await expect(page.getByText("You're previewing the family view")).toHaveCount(0);
  await page.goto("/journal");
  // A traveler again: phones post through the Add button, laptops through "+ Post".
  await expect(page.getByRole("button", { name: (page.viewportSize()?.width ?? 1280) < 1024 ? "Add to the trip" : "New journal post" }).locator("visible=true").first()).toBeVisible();
  await expect(page.getByText(`Body ${hidden}`)).toBeVisible();

  for (const id of [open, hidden]) await page.request.delete(`${baseURL}/api/journal/${id}`, { headers: { "x-dev-user": "blair@example.com" } });
});
