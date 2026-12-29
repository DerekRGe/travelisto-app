import { expect, test, type Page } from "@playwright/test";
import { readTripSettings } from "../scripts/content-root";

/**
 * M1 + M10: a booking shows its exact free-cancellation cutoff, and the traveler who reported it
 * can open it from the Bookings page and cancel it (it stops counting, history is kept in D1).
 * The booking is made with the API so the test doesn't depend on what else is booked locally.
 */
const as = async (page: Page, email: string) => {
  await page.context().clearCookies();
  await page.context().addCookies([{ name: "dev_user", value: email, url: test.info().project.use.baseURL! }]);
};

const cleanup: (() => Promise<unknown>)[] = [];
test.afterEach(async () => {
  for (const f of cleanup.splice(0)) await f().catch(() => {});
});

test("a traveler sees the exact cutoff and cancels their own booking", { tag: "@core" }, async ({ page, baseURL }) => {
  const ref = `E2E${test.info().project.name.slice(0, 1).toUpperCase()}${Date.now().toString(36).toUpperCase()}`;
  const headers = { "x-dev-user": "blair@example.com" };
  const body = {
    target_id: "lx-graca-flats",
    provider: "Trip.com",
    confirmation_ref: ref,
    travelers: "Blair",
    cancel_by: "2099-11-14",
    cancel_time: "18:00",
    cancel_tz: "Pacific/Apia",
    client_key: `ck-${ref}`,
  };
  const made = await page.request.post(`${baseURL}/api/bookings`, { headers, data: body });
  expect(made.status()).toBe(201);
  const id = (await made.json()).id as string;
  // Never leave a test booking active in the local database, even if a step below fails.
  cleanup.push(() => page.request.post(`${baseURL}/api/bookings/${id}/cancel`, { headers, data: {} }));
  // A retried report doesn't make a second booking.
  const again = await page.request.post(`${baseURL}/api/bookings`, { headers, data: body });
  expect(again.status()).toBe(200);
  expect((await again.json()).id).toBe((await made.json()).id);

  await page.goto("/");
  await as(page, "blair@example.com");
  await page.goto("/bookings?tab=booked");
  await page.getByRole("button", { name: /Graça Hill Flats/ }).filter({ hasNotText: /no refund recorded|refund/i }).first().click();
  const sheet = page.getByRole("dialog");
  const card = sheet.getByRole("listitem").filter({ hasText: ref });
  await expect(card).toBeVisible();
  await expect(card.getByText(/18:00 trip time/)).toBeVisible();

  await card.getByRole("button", { name: "Edit or cancel Blair's booking" }).first().click();
  const dlg = page.getByRole("dialog", { name: "Edit booking" });
  await expect(dlg.getByRole("textbox", { name: /^Time/ })).toHaveValue("18:00");
  await dlg.getByRole("button", { name: "Cancel booking" }).click();
  await dlg.getByRole("button", { name: "Yes, cancel it" }).click();
  await expect(page.getByText(/Booking cancelled/)).toBeVisible();
  await expect(page.getByText(ref)).toHaveCount(0);

  // Gone from the app's bookings, kept as history.
  const state = await (await page.request.get(`${baseURL}/api/state`, { headers })).json();
  expect(state.bookings.some((b: { confirmation_ref?: string }) => b.confirmation_ref === ref)).toBe(false);
});

test("editing a deposit preserves cancellation terms and can mark the booking fully paid", async ({ page, baseURL }) => {
  const ref = `DEP${test.info().project.name.slice(0, 1).toUpperCase()}${Date.now().toString(36).toUpperCase()}`;
  const headers = { "x-dev-user": "blair@example.com" };
  const policy = "Deposit is non-refundable; the balance is due on arrival.";
  const made = await page.request.post(`${baseURL}/api/bookings`, {
    headers,
    data: {
      target_id: "lx-graca-flats", provider: "Trip.com", confirmation_ref: ref,
      travelers: "Blair", cost: 600, currency: readTripSettings().money.localCurrency, paid_on: "2026-10-01",
      is_deposit: true, cancel_policy: policy, client_key: `ck-${ref}`,
    },
  });
  expect(made.status()).toBe(201);
  const id = (await made.json()).id as string;
  cleanup.push(() => page.request.post(`${baseURL}/api/bookings/${id}/cancel`, { headers, data: {} }));

  await page.goto("/");
  await as(page, "blair@example.com");
  await page.goto("/bookings?tab=booked");
  await page.getByRole("button", { name: /Graça Hill Flats/ }).filter({ hasNotText: /no refund recorded|refund/i }).first().click();
  const card = page.getByRole("dialog").getByRole("listitem").filter({ hasText: ref });
  await card.getByText("Details", { exact: true }).click();
  await card.getByRole("button", { name: "Edit or cancel Blair's booking" }).click();
  const dlg = page.getByRole("dialog", { name: "Edit booking" });
  await expect(dlg.getByRole("checkbox", { name: "This payment is a deposit" })).toBeChecked();
  await dlg.getByLabel(/^Full booking price/).fill("6000");
  await dlg.getByLabel(/^Notes/).fill("Corrected arrival time: 17:00.");
  await dlg.getByRole("button", { name: "Save booking" }).click();
  await expect(dlg).not.toBeVisible({ timeout: 15_000 }); // saving looks up the exchange rate: the server waits up to 5 s for a slow rate service

  const saved = (await (await page.request.get(`${baseURL}/api/state`, { headers })).json()).bookings.find((b: { id: string }) => b.id === id);
  expect(saved).toMatchObject({ cost: 600, total_cost: 6000, cancel_policy: policy, notes: "Corrected arrival time: 17:00." });
  expect(Boolean(saved.is_deposit)).toBe(true);

  await card.getByRole("button", { name: "Edit or cancel Blair's booking" }).click();
  await expect(dlg.getByLabel(/^Full booking price/)).toHaveValue("6000");
  await dlg.getByRole("checkbox", { name: "This payment is a deposit" }).uncheck();
  await expect(dlg.getByLabel(/^Full booking price/)).toHaveCount(0);
  await dlg.getByLabel(/^Amount paid/).fill("6000");
  await dlg.getByRole("button", { name: "Save booking" }).click();
  await expect(dlg).not.toBeVisible({ timeout: 15_000 }); // saving looks up the exchange rate: the server waits up to 5 s for a slow rate service
  const paid = (await (await page.request.get(`${baseURL}/api/state`, { headers })).json()).bookings.find((b: { id: string }) => b.id === id);
  expect(paid).toMatchObject({ cost: 6000, total_cost: null, cancel_policy: policy });
  expect(Boolean(paid.is_deposit)).toBe(false);
});

test("the forward strip sits above the tabs, Emails is a tab, and nothing scrolls sideways", { tag: "@layout" }, async ({ page }) => {
  await page.goto("/");
  await as(page, "blair@example.com");
  await page.goto("/bookings");
  const strip = page.getByRole("region", { name: "Forward a confirmation" });
  await expect(strip).toBeVisible();
  await expect(strip.getByRole("button", { name: "Copy the address" })).toBeVisible();
  const tabs = page.getByRole("group", { name: "Bookings" });
  await expect(tabs.getByRole("button", { name: /Emails/ })).toBeVisible();
  const stripBox = (await strip.boundingBox())!;
  expect(stripBox.y).toBeLessThan((await tabs.boundingBox())!.y);
  // One line on a desktop; on a phone the forwarding address breaks wherever it must instead of running off the page (roadmap D.4),
  // so at most three lines (plus the "being added" line when there is one).
  const text = (await strip.locator("p").boundingBox())!;
  expect(text.height).toBeLessThanOrEqual(60);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  await tabs.getByRole("button", { name: /Emails/ }).click();
  await expect(page).toHaveURL(/tab=emails/);
  await expect(tabs.getByRole("button", { name: /Emails/ })).toHaveAttribute("aria-pressed", "true");
});

/**
 * One booking, one action, the same words on every page (roadmap D.8, W-F4): the hire car is on Prepare's "Before we go"
 * with "I booked this", and on Transport with the same button. Saying "I booked this" on Transport makes it Booked on
 * Transport and on Bookings, and it leaves Prepare's list (nothing is left to do for it).
 */
test("I booked this on Transport: the same item reads Booked on Transport and Bookings, and leaves Prepare's list", async ({ page, baseURL }) => {
  const ref = `D8${test.info().project.name.slice(0, 1).toUpperCase()}${Date.now().toString(36).toUpperCase()}`;
  const headers = { "x-dev-user": "alex@example.com" };
  cleanup.push(async () => {
    const state = await (await page.request.get(`${baseURL}/api/state`, { headers })).json();
    for (const b of state.bookings as { id: string; confirmation_ref?: string }[]) if (b.confirmation_ref === ref) await page.request.post(`${baseURL}/api/bookings/${b.id}/cancel`, { headers, data: {} });
  });
  await page.goto("/");
  await as(page, "alex@example.com");

  // Prepare: the hire car is a row of "Before we go", with its date and "I booked this".
  await page.goto("/prepare");
  const list = page.getByRole("list", { name: "Before we go" });
  const row = list.locator("li[data-row='booking']").filter({ has: page.getByRole("button", { name: /^I booked this: Lisbon → Porto$/ }) }).first();
  await expect(row).toBeVisible();
  await expect(row).toContainText(/Book before|Book by|Open now|Opens/);
  const title = ((await row.getByRole("button", { name: /^I booked this: / }).getAttribute("aria-label")) ?? "").replace(/^I booked this: /, "");

  // Transport: the same item, the same state words and the same button.
  await page.goto("/transport#tr-car-hire");
  const card = page.locator("article#tr-car-hire");
  await expect(card.locator("[data-state]").first()).toHaveText(/To book|is booking|You're booking/);
  await card.getByRole("button", { name: "I booked this" }).click();
  const dialog = page.getByRole("dialog", { name: "I booked this", exact: true });
  await dialog.getByLabel("Confirmation number", { exact: true }).fill(ref);
  await dialog.getByRole("button", { name: "Save booking" }).click();
  await expect(dialog).not.toBeVisible({ timeout: 15_000 });
  await expect(card.locator("[data-state='booked']")).toHaveText("Booked");

  // Bookings: Booked, under the same title.
  await page.goto("/bookings?tab=booked");
  await expect(page.getByRole("button", { name: new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) }).first()).toBeVisible();

  // Prepare: nothing left to do for it.
  await page.goto("/prepare");
  await expect(page.getByRole("heading", { name: "Before we go" })).toBeVisible();
  await expect(page.getByRole("button", { name: `I booked this: ${title}` })).toHaveCount(0);
});
