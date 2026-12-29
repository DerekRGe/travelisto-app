import { readTripSettings } from "../scripts/content-root";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { setAccountLanguage } from "./account-language";
import { skipUnlessGuaranteed } from "./sandbox-guarantee";

/**
 * On the road (post-trip A2, C1). The page's clock is set to a trip day; the dev worker keeps real time, so only
 * writes the server doesn't date-check (Went / Skipped) are driven here. Changing a day's stops is refused by the
 * worker outside its real edit window, so the saves, Undo, the window rule and the review of far-ahead edits are
 * covered by unit tests (StopEdits, stop-edits); this drives the screens up to the save.
 */
const ALEX = { "x-dev-user": "alex@example.com" };

test.beforeEach(async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: "dev_user", value: "alex@example.com", url: baseURL! }]);
});

/** A label fits on one line when the text of its button is laid out in a single row of boxes. */
const oneLine = (l: Locator) =>
  l.evaluate((el) => {
    const r = document.createRange();
    r.selectNodeContents(el);
    return new Set([...r.getClientRects()].filter((b) => b.width > 0 && b.height > 0 && b.height < 30).map((b) => Math.round(b.top))).size === 1;
  });

/** Each project marks its own day, so the two runs (and the other Home tests on 13 Nov) never see each other's marks. */
const dayFor = (project: string) => (project === "mobile" ? "2027-02-11" : "2027-02-10");

async function clearMarks(page: Page, date: string) {
  const state = await (await page.request.get("/api/state", { headers: ALEX })).json();
  for (const o of (state.stop_outcomes ?? []) as { stop_key: string }[])
    if (o.stop_key.startsWith(`${date}~`)) await page.request.put("/api/stops/outcome", { headers: ALEX, data: { stop_key: o.stop_key, outcome: null } });
  // Went on a stop of today also checks in for family (once per stop), so earlier runs' check-ins go too.
  for (const c of (state.checkins ?? []) as { id: string; stop_key: string | null }[])
    if (c.stop_key?.startsWith(`${date}~`)) await page.request.delete(`/api/checkins/${c.id}`, { headers: ALEX });
}

/** The check-ins at stops of `date` on the server. */
async function checkinsOn(page: Page, date: string) {
  const state = await (await page.request.get("/api/state", { headers: ALEX })).json();
  return ((state.checkins ?? []) as { stop_key: string | null }[]).filter((c) => c.stop_key?.startsWith(`${date}~`)).length;
}

test("on a trip day, Home's card shows the next stop and its four actions; Went moves on, tells family, and one Undo takes back both", { tag: "@core" }, async ({ page }) => {
  const date = dayFor(test.info().project.name);
  await clearMarks(page, date);
  await page.clock.setFixedTime(new Date(`${date}T08:30:00+13:00`)); // 08:30 on the trip's clock, before the day's first stop
  await page.goto("/");
  const card = page.getByRole("region", { name: /^(Now|Next)/ });
  await expect(card).toBeInViewport();
  for (const name of ["Directions", "Paid"]) await expect(card.getByRole("button", { name })).toBeInViewport();
  await expect(card.getByText("Photo", { exact: true })).toBeInViewport();
  const went = card.getByRole("button", { name: /^We went to / });
  await expect(went).toBeInViewport();
  // No separate "We're here" or Skip: Went tells family, and the rest is behind "Change…".
  await expect(card.getByRole("button", { name: "We're here" })).toHaveCount(0);
  await expect(card.getByRole("button", { name: /^Skip/ })).toHaveCount(0);
  await expect(card.getByRole("button", { name: /^Change / })).toBeVisible();

  const first = (await card.getByRole("heading", { level: 2 }).innerText()).trim();
  await went.click();
  await expect(page.getByText("Marked as went.")).toBeVisible();
  await expect.poll(() => checkinsOn(page, date)).toBe(1);
  await expect(card.getByRole("heading", { level: 2 })).not.toHaveText(first);
  // The card's stop is not listed again: the rest of today starts after the stop the card moved on to (roadmap D.10).
  await expect(page.getByRole("region", { name: /Rest of today/ }).getByRole("listitem").filter({ hasText: first })).toHaveCount(0);

  // The card now says when family were told, with its own Undo; the toast's one Undo takes back both.
  await expect(card.getByText(/^Checked in \d\d:\d\d$/)).toBeVisible();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(card.getByRole("heading", { level: 2 })).toHaveText(first);
  await expect.poll(() => checkinsOn(page, date)).toBe(0);
  await clearMarks(page, date);
});

test("on the trip any day from today to the last can be edited; a '+' between stops opens the filtered picker; past the trip only Suggest a change", async ({ page }) => {
  const date = dayFor(test.info().project.name);
  await page.clock.setFixedTime(new Date(`${date}T11:00:00+13:00`));
  const stops = (p: Page) => p.getByRole("region", { name: "Stops" }).or(p.locator("section").filter({ has: p.getByRole("heading", { name: "Stops" }) })).first();

  await page.goto(`/itinerary/${date}`);
  await expect(stops(page).getByRole("button", { name: "Edit day" })).toBeVisible();
  // One edit button on the day (S-F19): no second "Edit" up in the day's bar.
  await expect(page.locator("main").getByRole("link", { name: /^Edit (?!plan)/ })).toHaveCount(0);
  await stops(page).getByRole("button", { name: "Edit day" }).click();
  await expect(page.getByText(/Changes apply straight away/)).toBeVisible();
  // The plan editor's form for the day is a way on from edit mode, named after its page.
  await expect(stops(page).getByRole("link", { name: /^Open in Edit plan/ })).toBeVisible();
  // One mode holds it all: each stop's "Change…" menu, a "+" between stops, and the way to suggest something bigger.
  // A menu closes when the page scrolls, and opening today scrolls to what's next: try again until it stays open.
  await expect(async () => {
    await stops(page).getByRole("button", { name: /^Change / }).first().click();
    await expect(page.getByRole("menuitem", { name: "Drop" })).toBeVisible({ timeout: 1000 });
  }).toPass();
  await page.keyboard.press("Escape");
  await expect(stops(page).getByText("Something bigger?")).toBeVisible();
  await expect(stops(page).getByRole("button", { name: "Suggest a change", exact: true })).toBeVisible();

  // The "+" opens the add dialog: the list is open under the type chips, with no hotels or trains in it.
  await stops(page).getByRole("button", { name: "Add a stop here" }).first().click();
  const dialog = page.getByRole("dialog");
  for (const chip of ["All", "Food", "Sights and experiences", "Shops"]) await expect(dialog.getByRole("button", { name: chip, exact: true })).toBeVisible();
  await expect(dialog.getByRole("option").first()).toBeVisible();
  await dialog.getByRole("button", { name: "Food", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Food", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByRole("option").filter({ hasText: /Hotel|Flight/ })).toHaveCount(0);
  // The three tabs fit on one line (390 px wide on the phone project).
  for (const tab of ["Our list", "Type a name", "Shops"]) await expect.poll(() => oneLine(dialog.getByRole("radio", { name: tab }))).toBe(true);

  // A shop never becomes a timed stop: tapping one sends it into a shopping block (a new one, or the day's nearest).
  await dialog.getByRole("button", { name: "Shops", exact: true }).click();
  const sent = page.waitForRequest((r) => r.url().endsWith("/api/stops/edits") && r.method() === "POST");
  await dialog.getByRole("option").first().click();
  const edit = (await sent).postDataJSON();
  if (edit.action === "add") expect(edit).toMatchObject({ kind: "shopping", time: expect.stringMatching(/^\d\d:\d\d$/), end_time: expect.stringMatching(/^\d\d:\d\d$/), refs: [expect.any(String)] });
  else expect(edit).toMatchObject({ action: "block", member: "in" });
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Three days on is still inside the trip: editable at once, with a note that a far-off change may go to the group.
  const later = new Date(Date.parse(`${date}T00:00:00Z`) + 3 * 86_400_000).toISOString().slice(0, 10);
  await page.goto(`/itinerary/${later}`);
  await expect(stops(page).getByRole("button", { name: "Edit day" })).toBeVisible();
  await stops(page).getByRole("button", { name: "Edit day" }).click();
  await expect(page.getByText(/may be sent to the group to confirm/)).toBeVisible();

  // After the last trip day there is nothing to edit at once.
  await page.goto("/itinerary/2027-02-15");
  await expect(page.getByRole("button", { name: "Edit day" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add a stop here" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Change / })).toHaveCount(0);
});

test("a stop's sheet opens its Change… menu above the sheet, and its items can be pressed", { tag: "@layout" }, async ({ page }) => {
  const date = dayFor(test.info().project.name);
  const later = new Date(Date.parse(`${date}T00:00:00Z`) + 2 * 86_400_000).toISOString().slice(0, 10);
  await page.clock.setFixedTime(new Date(`${date}T11:00:00+13:00`));
  await page.goto(`/itinerary/${later}#stop-1`);
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("button", { name: /^Change / }).click();
  // The sheet is a modal: a menu drawn outside it sat under it and could not be pressed. A click checks nothing covers it.
  const item = page.getByRole("menuitem", { name: "Change time" });
  await expect(item).toBeInViewport();
  // And it is next to its button, not at the window's edge (an unset side once fell back to the popover's own inset: 0).
  const button = (await sheet.getByRole("button", { name: /^Change / }).boundingBox())!;
  const menu = (await page.getByRole("menu").boundingBox())!;
  expect(Math.abs(menu.x - button.x) < 2 || Math.abs(menu.x + menu.width - (button.x + button.width)) < 2).toBe(true);
  // Under its button, or over it when there is more room there.
  const gap = menu.y >= button.y ? menu.y - (button.y + button.height) : button.y - (menu.y + menu.height);
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThan(12);
  await item.click();
  await expect(page.getByRole("dialog", { name: /time/i })).toBeVisible();
  await page.getByRole("dialog", { name: /time/i }).getByRole("button", { name: "Cancel" }).click();

  // Escape closes the menu, not the sheet it is in, and puts the focus back on Change….
  const change = sheet.getByRole("button", { name: /^Change / });
  await change.click();
  await expect(item).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(sheet).toBeVisible();
  await expect(change).toBeFocused();

  // On a short screen the menu still fits the window: its last item can be reached and pressed.
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 380 });
  await change.scrollIntoViewIfNeeded();
  await change.click();
  const drop = page.getByRole("menuitem", { name: "Drop" });
  await drop.scrollIntoViewIfNeeded();
  await expect(drop).toBeInViewport();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
});

test("a day's first stop is on the first screen, at 1440 by 900 and at 390 by 844, and its travel notes are 44 px tap targets (D.11)", { tag: "@layout" }, async ({ page, isMobile }) => {
  const screen = isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
  await page.setViewportSize(screen);
  await page.clock.setFixedTime(new Date("2026-12-02T23:00:00Z")); // planning, so the page opens at its top
  // The day with the most above its stops: a photo header, two towns' weather and where we sleep.
  await page.goto("/itinerary/2027-02-10");
  const first = page.locator("[data-stop-key]").first();
  await expect(first).toBeVisible();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  // The whole first stop (the way there and its card), above the phone's tab bar.
  const card = (await first.boundingBox())!;
  const tabbar = isMobile ? ((await page.locator("nav.tabbar").boundingBox())?.height ?? 0) : 0;
  expect(card.y + card.height, `first stop's bottom at ${screen.width}×${screen.height}`).toBeLessThanOrEqual(screen.height - tabbar);
  // Every "Getting here" note on the day is at least 44 px tall (S-F31, T8).
  const notes = page.locator("[data-travel-note] > button");
  expect(await notes.count()).toBeGreaterThan(0);
  for (const n of await notes.all()) expect((await n.boundingBox())!.height).toBeGreaterThanOrEqual(44);
});

test("the add dialog's three tabs fit on one line in Spanish too", async ({ page }) => {
  skipUnlessGuaranteed(test, !readTripSettings().languages.includes("es-MX"), "this trip's app is English only");
  const date = dayFor(test.info().project.name);
  // The language is saved on the account through the API and put back after (e2e/account-language.ts).
  const restore = await setAccountLanguage(page, "es-MX");
  try {
    await page.clock.setFixedTime(new Date(`${date}T11:00:00+13:00`));
    await page.goto(`/itinerary/${date}`);
    await page.getByRole("button", { name: "Editar el día" }).click();
    await page.getByRole("button", { name: "Agregar una parada aquí" }).first().click();
    const dialog = page.getByRole("dialog");
    for (const tab of ["Nuestra lista", "Otro lugar", "Compras"]) await expect.poll(() => oneLine(dialog.getByRole("radio", { name: tab }))).toBe(true);
  } finally {
    await restore();
  }
});
