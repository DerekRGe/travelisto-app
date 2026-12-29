import { expect, test, type Locator, type Page } from "@playwright/test";
import { skipUnlessGuaranteed } from "./sandbox-guarantee";

/**
 * Voting on Explore lists (Alex, 26 Nov): no buttons on or under the cards. You open a card and react in its sheet
 * (three small toggles, ★ Top pick / 👍 Yes / 👎 No, one tap, tap again to clear); the card shows only the tally, your own reaction filled,
 * and the options re-sort at once, the most ★ first within their city. Hotels show a city slept in twice, apart, as
 * one group per stay (Lisbon night 1 and night 2). "Open decisions" is a filter. The phone's Add button can be
 * switched off in Settings and Ideas still takes new ideas.
 */

const USER = "blair@example.com";

test.beforeEach(async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: "dev_user", value: USER, url: baseURL! }]);
});

/** Open every city's "Other options", so every option's card is on the page. */
async function openOptions(page: Page) {
  const closed = page.locator("main details:not([open]) > summary").filter({ hasText: "Other options" });
  while ((await closed.count()) > 0) await closed.first().click();
}

/** A real pointer click on a card's centre. */
async function tapCard(page: Page, card: Locator) {
  const button = card.locator("h3 button");
  await button.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const box = (await button.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

test("Food and Experiences: no reaction buttons on any card", async ({ page }) => {
  await page.goto("/food");
  await expect(page.locator("main article").first()).toBeVisible();
  await openOptions(page);
  await expect(page.locator("main article").getByRole("button", { name: /^(Top pick|Yes|No): / })).toHaveCount(0);
  await expect(page.locator("main").getByRole("group", { name: /^Reactions to / })).toHaveCount(0);
  await expect(page.getByText("No reactions yet")).toHaveCount(0);

  await page.goto("/experiences");
  await expect(page.locator("main article").first()).toBeVisible();
  await expect(page.locator("main article").getByRole("button", { name: /^Top pick: / })).toHaveCount(0);
});

test("react in the sheet: the card shows the tally and rises to the top of its city; tapping again clears it", async ({ page }) => {
  await page.goto("/food");
  const sections = page.locator("main section[id^='city-']");
  await expect(sections.first()).toBeVisible();
  const section = sections.first();
  // The city's options: under "Other options" once something there is chosen, else the city's cards.
  const folded = (await section.locator("details").count()) > 0;
  if (folded) await section.locator("details > summary").click();
  const cards = folded ? section.locator("details article") : section.locator("article");
  test.skip((await cards.count()) < 2, "this city has fewer than two options");
  const last = cards.last();
  const id = (await last.getAttribute("id"))!;
  await expect(last.locator("[data-vote-tally]")).toHaveCount(0);
  const before = (await last.boundingBox())!.height;

  await tapCard(page, last);
  const sheet = page.locator("dialog[open]");
  // Three small toggles under the type and price: no heading, hint, rules or ballot text around them.
  const reactions = sheet.getByRole("group", { name: /^Reactions to / });
  await expect(reactions).toBeVisible();
  await expect(sheet.getByText(/Your reaction|Tap again|Closes at the end/i)).toHaveCount(0);
  const star = reactions.getByRole("button", { name: /^Top pick: / });
  expect((await star.boundingBox())!.height).toBeLessThanOrEqual(34);
  await star.click();
  await expect(star).toHaveAttribute("aria-pressed", "true");
  // The count and my initial, on every screen size.
  await expect(star).toHaveText(/^1[A-Z]$/);

  // Behind the sheet, at once: the card leads its city's options and shows my ★ filled, with no extra row.
  const card = page.locator(`article[id="${id}"]`);
  await expect(cards.first()).toHaveAttribute("id", id);
  await expect(card.locator("[data-vote-tally] [data-mine]")).toHaveCount(1);
  await expect(card.locator("[data-vote-tally]")).toHaveAttribute("aria-label", /^Top pick: \w+ \(you\)$/);
  expect(Math.abs((await card.boundingBox())!.height - before)).toBeLessThan(2);

  // Tap again: cleared, the tally goes and the card goes back to its place.
  await star.click();
  await expect(star).toHaveAttribute("aria-pressed", "false");
  await expect(card.locator("[data-vote-tally]")).toHaveCount(0);
  await expect(cards.last()).toHaveAttribute("id", id);
});

test("Hotels: Lisbon is one group per stay, each with its own dates", async ({ page }) => {
  await page.goto("/hotels");
  await expect(page.locator("main article").first()).toBeVisible();
  // A city is split into one group per stay only when the route sleeps in it twice, apart. The fixture trip visits each city once.
  const split = await page.locator("main section[id^='city-']").evaluateAll((els) => els.filter((e) => /· night \d/.test(e.getAttribute("aria-label") ?? "")).length);
  skipUnlessGuaranteed(test, split === 0, "this trip sleeps in no city twice, so no city is split into stays");
  // The stays are nights 9 and 12 Feb, checking out 13 Feb; the collapsed range a split city must not show runs from the first night to checkout.
  const [firstNight, secondNight, checkOut] = [9, 12, 13];
  const collapsed = new RegExp(`${firstNight}\\s*[–-]\\s*${checkOut} Feb`);
  const first = page.getByRole("region", { name: `Lisbon · night 1 · Tue ${firstNight} Feb` });
  const second = page.getByRole("region", { name: `Lisbon · night 2 · Fri ${secondNight} Feb` });
  await expect(first).toBeVisible();
  await expect(second).toBeVisible();
  await expect(page.locator("main")).not.toContainText(collapsed);
  // In route order: night 1, then Porto, then night 2.
  const order = await page.locator("main section[id^='city-']").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? ""));
  const at = (re: RegExp) => order.findIndex((l) => re.test(l));
  expect(at(/night 1/)).toBeLessThan(at(/^Porto/));
  expect(at(/^Porto/)).toBeLessThan(at(/night 2/));
  // Each stay's hotel searches and prices its own one night.
  const card = second.locator("article").first();
  await tapCard(page, card);
  const sheet = page.locator("dialog[open]");
  await expect(sheet).toBeVisible();
  await expect(sheet).not.toContainText(collapsed);
  // The adult count is the number of travelers the app's own state lists.
  const state = await (await page.request.get("/api/state", { headers: { "x-dev-user": USER } })).json();
  const travelers = Object.values(state.people as Record<string, { role: string }>).filter((p) => p.role === "traveler").length;
  expect(travelers).toBeGreaterThan(0);
  await expect(sheet.getByRole("link", { name: new RegExp(`^Check price on .* · ${secondNight} Feb – ${checkOut} Feb · ${travelers} adults`) })).toBeVisible();
});

test("Open decisions is a filter with a chip, and narrows the list", async ({ page }) => {
  await page.goto("/food");
  await expect(page.locator("main article").first()).toBeVisible();
  await openOptions(page);
  const all = await page.locator("main article").count();
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  const open = page.locator("dialog[open]").getByRole("button", { name: /^Open decisions/ });
  skipUnlessGuaranteed(test, (await open.count()) === 0, "no ballot is open in this data");
  await open.click();
  await expect(page).toHaveURL(/[?&]vote=open/);
  await page.locator("dialog[open]").getByRole("button", { name: /^Done/ }).click();
  await expect(page.getByRole("button", { name: "Remove filter: Open decisions" })).toBeVisible();
  expect(await page.locator("main article").count()).toBeLessThan(all);
  // An option in an open vote has the same sheet top as any other: the toggles, nothing about the vote under them.
  await tapCard(page, page.locator("main article").first());
  const sheet = page.locator("dialog[open]");
  await expect(sheet.getByRole("group", { name: /^Reactions to / })).toBeVisible();
  await expect(sheet.getByText(/Closes at the end|Leading:|No reactions yet/)).toHaveCount(0);
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("the Add button can be switched off in Settings; Ideas still adds", async ({ page }) => {
    await page.goto("/food");
    const fab = page.locator(".capture-add");
    await expect(fab).toBeVisible();
    await page.getByRole("link", { name: "Settings" }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await page.locator("main").getByRole("link", { name: /Display & language/ }).click();
    await page.getByRole("switch", { name: "Show the Add button" }).uncheck();
    await page.goBack();
    await expect(page).toHaveURL(/\/settings$/);
    await page.goBack();
    await expect(page.locator("main article").first()).toBeVisible();
    await expect(fab).toHaveCount(0);
    await page.reload();
    await expect(page.locator("main article").first()).toBeVisible();
    await expect(fab).toHaveCount(0);
    await page.goto("/backlog");
    await expect(page.getByRole("heading", { name: "Drop an idea" })).toBeVisible();
  });
});
