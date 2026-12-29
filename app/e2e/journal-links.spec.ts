import { expect, type Page, test } from "@playwright/test";
import { readTripSettings } from "../scripts/content-root";

/** This spec runs on the phone only: a post starts from the Add button's Photo. (The laptop's own "+ Post" is e2e/journal-drafts.spec.ts.) */
const openEntry = async (page: Page) => {
  await page.getByRole("button", { name: "Add to the trip" }).click();
  await page.getByRole("dialog").getByRole("button", { name: /^Photo/ }).click();
};

test("a post linked from the form shows on its stop for family", { tag: "@core" }, async ({ page }) => {
  const body = `Linked ${Date.now()}`;
  await page.goto("/journal?date=2027-02-12");
  const sheet = page.getByRole("dialog", { name: "New journal post" });
  await sheet.getByLabel("What happened?").fill(body);
  await sheet.getByLabel("Link it to the plan").fill("Cozinha da Serra");
  await sheet.getByRole("listbox").getByRole("option").first().click();
  await expect(sheet.getByRole("button", { name: /Remove link to/ })).toBeVisible();
  await sheet.getByRole("button", { name: "Post", exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(page.locator("article").getByText(body)).toBeVisible();

  await page.evaluate(() => localStorage.setItem("fx27:view-as-family", "1"));
  await page.goto("/itinerary/2027-02-12");
  await expect(page.getByText(body)).toBeVisible();

  await page.evaluate(() => localStorage.removeItem("fx27:view-as-family"));
  await page.goto("/journal");
  const post = page.locator("article").filter({ hasText: body });
  await post.getByRole("button", { name: "Delete post" }).click();
  await post.getByRole("button", { name: "Delete post" }).click();
  await expect(page.locator("article").getByText(body)).toHaveCount(0);
});

test("one entry can link several items, and the post links each of them", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2027-02-11T23:00:00Z"));
  const body = `Two stops ${Date.now()}`;
  await page.goto("/journal");
  await openEntry(page);
  const sheet = page.getByRole("dialog", { name: "New journal post" });
  await sheet.getByLabel("What happened?").fill(body);
  await sheet.getByLabel(`Trip day (${readTripSettings().country} date)`).selectOption("2027-02-12");
  const picker = sheet.getByLabel("Link it to the plan");
  await picker.fill("Cozinha da Serra");
  await sheet.getByRole("listbox").getByRole("option").first().click();
  // Search the whole plan for the second one.
  await picker.fill("Lighthouse");
  await sheet.getByRole("listbox").getByRole("option").first().click();
  await expect(sheet.getByRole("button", { name: /Remove link to/ })).toHaveCount(2);
  await sheet.getByRole("button", { name: "Post", exact: true }).click();
  const post = page.locator("article").filter({ hasText: body });
  await expect(post.getByRole("list", { name: "Linked to the plan" }).getByRole("link")).toHaveCount(2);

  await post.getByRole("button", { name: "Delete post" }).click();
  await post.getByRole("button", { name: "Delete post" }).click();
  await expect(post).toHaveCount(0);
});

test("Journal about this starts a post linked to that stop, from its day on the trip's clock", async ({ page }) => {
  // Posting opens on the stop's own day (trip time), so stand on that day.
  await page.clock.setFixedTime(new Date("2027-02-11T23:00:00Z"));
  await page.goto("/itinerary/2027-02-12");
  await page.getByRole("button", { name: /Dinner at Cozinha da Serra/ }).first().click();
  await page.getByRole("link", { name: "Journal about this" }).click();
  await expect(page).toHaveURL(/\/journal$/);
  const sheet = page.getByRole("dialog", { name: "New journal post" });
  await expect(sheet.getByRole("button", { name: /Remove link to Cozinha da Serra/ })).toBeVisible();
  await expect(sheet.getByLabel(`Trip day (${readTripSettings().country} date)`)).toHaveValue("2027-02-12");
  // Photos come first: the keyboard doesn't jump up over the Add photos tile until there's something to describe.
  await expect(sheet.getByText("Add photos", { exact: true })).toBeInViewport();
  await expect(sheet.getByLabel("What happened?")).not.toBeFocused();
  await sheet.getByLabel("What happened?").fill("Rows and rows of them");
  // Closing keeps it; the page says there's a post to finish.
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("button", { name: "Continue your post" })).toBeVisible();
  await page.getByRole("button", { name: "Continue your post" }).click();
  await expect(sheet.getByRole("button", { name: /Remove link to Cozinha da Serra/ })).toBeVisible();
  // With words already written, coming back puts the cursor straight into them.
  await expect(sheet.getByLabel("What happened?")).toHaveValue("Rows and rows of them");
  await expect(sheet.getByLabel("What happened?")).toBeFocused();
  await sheet.getByRole("button", { name: "Discard draft" }).click();
  await sheet.getByRole("button", { name: "Discard draft" }).click();
});

test("on a phone, the tab bar steps aside while typing", async ({ page }) => {
  await page.goto("/journal");
  const tabs = page.getByRole("navigation", { name: /sections/i });
  await expect(tabs).toBeVisible();
  await openEntry(page);
  const sheet = page.getByRole("dialog", { name: "New journal post" });
  // Photos come first, so nothing is typed yet and the keyboard isn't up.
  await expect(sheet.getByText("Add photos", { exact: true })).toBeVisible();
  await sheet.getByLabel("What happened?").click();
  await expect(sheet.getByLabel("What happened?")).toBeFocused();
  // Typing: the tab bar does not ride up over the keyboard. (The Add button is in the header since roadmap Q.21, where no keyboard reaches it.)
  await expect(tabs).toBeHidden();
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(tabs).toBeVisible();
});
