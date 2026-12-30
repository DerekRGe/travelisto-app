import { expect, test } from "@playwright/test";
import { cardRows } from "./overflow";

/** The always-there Add button (post-trip B1) and offline writes (E1): an idea added with no signal is kept and sent later. */
const ALEX = { "x-dev-user": "alex@example.com" };

test.beforeEach(async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: "dev_user", value: "alex@example.com", url: baseURL! }]);
});

test("the Add button adds an idea with no signal, and it reaches the group once the phone is back online", { tag: "@core" }, async ({ page, context }) => {
  const title = `Offline idea ${test.info().project.name} ${Date.now()}`;
  const onServer = async () => {
    const state = await (await page.request.get("/api/state", { headers: ALEX })).json();
    return (state.backlog as { id: string; title: string }[]).find((b) => b.title === title);
  };
  // Planning, when the sheet offers links and ideas (it follows the trip: on the road and after it offers other things).
  await page.clock.setFixedTime(new Date("2026-12-02T23:00:00Z"));
  // A traveler this phone already knows: signed in once with signal, then the signal goes.
  const known = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/state" && r.ok());
  await page.goto("/");
  await known;
  await expect.poll(() => page.evaluate(() => localStorage.getItem("fx27:identity:v2"))).toContain("alex@example.com");
  // Phones: the round button above the tab bar. Laptops: the button in the sidebar. One name for both.
  const add = page.getByRole("button", { name: "Add to the trip" }).locator("visible=true");
  await expect(add).toHaveCount(1);
  await expect(page.locator("main h1").first()).toBeVisible();

  await context.setOffline(true);
  await add.click();
  const sheet = page.getByRole("dialog", { name: "Add" });
  for (const name of [/Link or idea/, /Photo/, /Spend/]) await expect(sheet.getByRole("button", { name })).toBeVisible();
  await sheet.getByRole("button", { name: /Link or idea/ }).click();
  const composer = page.getByRole("dialog", { name: "Add an idea" });
  await composer.getByLabel("Paste a link or describe an idea").fill(title);
  await composer.getByRole("button", { name: "Add", exact: true }).click();
  await expect(composer).toBeHidden();
  await expect(page.getByText(/^Added\./)).toBeVisible();
  expect(await onServer()).toBeUndefined();

  await context.setOffline(false);
  await expect.poll(onServer, { timeout: 15_000 }).toBeTruthy();
  const made = await onServer();
  expect((await page.request.delete(`/api/backlog/${made!.id}`, { headers: ALEX })).status()).toBe(200);
});

test("the Add sheet follows the trip: on the road it offers the day's things, after it only photos and spends", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2027-02-11T22:00:00Z"));
  await page.goto("/");
  const add = page.getByRole("button", { name: "Add to the trip" }).locator("visible=true");
  await add.click();
  const sheet = page.getByRole("dialog", { name: "Add" });
  for (const name of [/^Photo/, /^Spend/, /^Tell family where you are/, /^Idea for later/]) await expect(sheet.getByRole("button", { name })).toBeVisible();
  await expect(sheet.getByRole("button", { name: /Link or idea/ })).toHaveCount(0);
  await sheet.getByRole("button", { name: /^Tell family where you are/ }).click();
  await expect(page.getByLabel("Note for family (optional)")).toBeVisible();
  await page.keyboard.press("Escape");

  await page.clock.setFixedTime(new Date("2027-02-17T22:00:00Z"));
  await page.reload();
  await add.click();
  const after = page.getByRole("dialog", { name: "Add" });
  await expect(after.getByRole("button", { name: /^Photo/ })).toBeVisible();
  await expect(after.getByRole("button", { name: /^Spend/ })).toBeVisible();
  await expect(after.getByRole("listitem")).toHaveCount(2);
});

test("a pasted link shows its title and a picture that loads", async ({ page }) => {
  const img = `/api/link-preview/img/${"ab".repeat(20)}`;
  // What the server answers for a link (the page is read server-side, the picture stored and served from the app, private addresses refused) is
  // proved in worker/link-preview.test.ts with the outside fetch stubbed; a browser run must not reach the internet. So this journey keeps only
  // what a browser shows: given that answer, the composer draws the title and a picture that decodes. A 1×1 PNG stands in for the stored picture.
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  await page.route("**/api/link-preview", (route) => route.fulfill({ json: { ok: true, title: "Siji Minfu roast duck", site: "Example Guide", image: img } }));
  await page.route(`**${img}`, (route) => route.fulfill({ body: png, contentType: "image/png" }));
  await page.clock.setFixedTime(new Date("2026-12-02T23:00:00Z"));
  await page.goto("/");
  await page.getByRole("button", { name: "Add to the trip" }).locator("visible=true").click();
  await page.getByRole("dialog", { name: "Add" }).getByRole("button", { name: /Link or idea/ }).click();
  const composer = page.getByRole("dialog", { name: "Add an idea" });
  await composer.getByLabel("Paste a link or describe an idea").fill("https://guide.example.org/siji-minfu");
  await expect(composer.getByText("Siji Minfu roast duck")).toBeVisible();
  const picture = composer.locator(`img[src="${img}"]`);
  await expect(picture).toBeVisible();
  expect(await picture.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  if (process.env.SHOT_DIR) await composer.screenshot({ path: `${process.env.SHOT_DIR}/preview-${test.info().project.name}.png` });
});

test("Event on a day opens from Add, lists the days that can change now and fits the screen", { tag: "@layout" }, async ({ page }) => {
  // On the trip (the fixture trip's 10 Feb), when today to the last trip day can change straight away whichever group
  // rule is set: past days are not offered (this server runs with the switch past-days-open off; on is the unit test's). Where the two rules differ (before the trip) is the unit test's (EventForm.test.tsx).
  await page.clock.setFixedTime(new Date("2027-02-10T08:30:00+13:00"));
  await page.goto("/itinerary/2027-02-11");
  await page.getByRole("button", { name: "Add to the trip" }).locator("visible=true").click();
  // The sheet's choices sit two to a row, each a tile with a hint of its own length: one height per row (DESIGN.md, e2e/overflow.ts).
  await expect(page.getByRole("dialog", { name: "Add" }).getByRole("button", { name: /Event on a day/ })).toBeVisible();
  // The sheet's tiles are measured (two to a row on every width), not skipped.
  const sheet = await cardRows(page);
  expect(sheet.problems, "the Add sheet's tiles side by side must be one height").toEqual([]);
  expect(sheet.pairs, "the Add sheet's tiles were not measured as cards side by side").toBeGreaterThanOrEqual(2);
  await page.getByRole("dialog", { name: "Add" }).getByRole("button", { name: /Event on a day/ }).click();
  const form = page.getByRole("dialog", { name: "Add an event" });
  await expect(form.getByLabel("What")).toBeFocused();
  // The day open on screen is chosen; earlier trip days are not offered.
  const day = form.getByRole("combobox", { name: /^Day/ });
  await expect(day).toHaveValue("2027-02-11");
  await expect(day.locator("option[value='2027-02-09']")).toHaveCount(0);
  await form.getByLabel("What").fill("Potluck dinner");
  await form.getByLabel("Starts").fill("18:00");
  await form.getByLabel(/^Ends/).fill("22:00");
  await form.getByText("Where and a note").click();
  await expect(form.getByLabel(/^Where/)).toBeVisible();
  const add = form.getByRole("button", { name: "Add to the day" });
  await add.scrollIntoViewIfNeeded();
  await expect(add).toBeInViewport();
  await expect(add).toBeEnabled();
  // Not sent: the dev worker keeps real time, outside this trip's edit window (the save is in the unit and Worker tests).
  await page.keyboard.press("Escape");
});
