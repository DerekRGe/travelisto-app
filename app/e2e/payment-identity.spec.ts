import { expect, test, type Locator, type Page } from "@playwright/test";
import { canonicalPayments } from "../src/shared/payments";
import { readTripSettings } from "../scripts/content-root";
import type { BookingReport, BookingRefund } from "../src/shared/api";

const user = { "x-dev-user": "blair@example.com" };
const target = "lx-casa-rio";
const refs = new WeakMap<Page, Set<string>>();
/** Saving a booking looks up that day's exchange rate, and the server waits up to 5 s for a slow rate service. */
const SAVE_TIMEOUT = 15_000;
// Random as well as timed: two tests starting in the same millisecond (parallel workers) must not share a reference.
const uniqueRef = () => `PAY${test.info().project.name}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

async function book(page: Page, ref: string, amount: number, travelers = "all") {
  refs.get(page)?.add(ref);
  const response = await page.request.post("/api/bookings", { headers: user, data: { target_id: target, provider: "Booking.com", confirmation_ref: ref, cost: amount, currency: "EUR", paid_on: "2026-10-01", travelers } });
  expect(response.status()).toBe(201);
  return response.json();
}

/**
 * Open the booked hotel's sheet from Bookings. The list is drawn once from the plan and again when the bookings arrive, and a tap
 * that lands between the two opens nothing (seen on the built app, where the page is ready sooner): tap again until the sheet is there.
 */
async function openBookedSheet(page: Page): Promise<Locator> {
  await page.goto("/bookings?tab=booked");
  const sheet = page.getByRole("dialog");
  await expect(async () => {
    // The booking's own row names who it was booked with. The rows under "Payments and refunds" carry the hotel's name too and open another dialog.
    if (!(await sheet.isVisible())) await page.getByRole("button", { name: /Casa Rio Alfama/ }).filter({ hasText: "Booking.com" }).first().click();
    await expect(sheet).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
  return sheet;
}

async function openAdditionalPayment(page: Page) {
  const sheet = await openBookedSheet(page);
  await sheet.getByRole("button", { name: "Add payment", exact: true }).click();
  return page.getByRole("dialog", { name: "I booked this", exact: true });
}

/** The short form shows who it's for, the reference and the amount; who it was booked with and the payment sit under "More details". */
const moreDetails = (dialog: Locator) => dialog.locator("summary").filter({ hasText: "More details" });

test.beforeEach(async ({ page, baseURL }) => {
  refs.set(page, new Set());
  await page.context().addCookies([{ name: "dev_user", value: "blair@example.com", url: baseURL! }]);
  // Spend shows one currency, the viewer's (AUD by default). These rows are found by their yuan amount.
  await page.addInitScript(() => localStorage.setItem("fx27:currency", "EUR"));
});

test.afterEach(async ({ page }) => {
  const state = await (await page.request.get("/api/state", { headers: user })).json();
  const reports: BookingReport[] = [...state.bookings, ...state.closed_bookings].filter((r: BookingReport) => refs.get(page)?.has(r.confirmation_ref ?? ""));
  const payments = canonicalPayments(reports, state.refunds as BookingRefund[], { everyone: ["Alex", "Blair", "Casey"] });
  for (const report of reports.filter((r) => (r.status ?? "active") === "active")) await page.request.post(`/api/bookings/${report.id}/cancel`, { headers: user, data: {} });
  for (const payment of payments) {
    const remaining = (payment.local ?? 0) - payment.received_local - payment.pending_local;
    if (remaining > 0) await page.request.post(`/api/bookings/${payment.reports[0].id}/refunds`, { headers: user, data: { status: "received", amount: remaining, currency: "EUR" } });
  }
});

test("a fully booked item accepts another instalment and explicitly linked coverage counts once", async ({ page }) => {
  const ref = uniqueRef();
  const first = test.info().project.name === "mobile" ? 300 : 400;
  const extra = first + 300;
  const original = await book(page, ref, first);
  let dialog = await openAdditionalPayment(page);
  await dialog.getByLabel("Confirmation number", { exact: true }).fill(ref);
  await dialog.getByLabel(/^Amount paid/).fill(String(extra));
  await moreDetails(dialog).click();
  await dialog.getByRole("button", { name: "Booking.com", exact: true }).click();
  const choice = dialog.getByLabel("Payment", { exact: true });
  // Same provider and reference as a payment already made: nobody may count it twice by accident.
  await expect(choice).toHaveValue("");
  await moreDetails(dialog).click();
  await dialog.getByRole("button", { name: "Save booking", exact: true }).click();
  // Saving without choosing reopens "More details" at the question.
  await expect(dialog.getByRole("alert").filter({ hasText: "Choose new or existing payment" })).toBeVisible();
  await expect(choice).toBeFocused();
  await choice.selectOption("new");
  await dialog.getByLabel("Paid on", { exact: true }).fill("2026-12-03");
  await dialog.getByRole("button", { name: "Save booking", exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: SAVE_TIMEOUT });

  const state = await (await page.request.get("/api/state", { headers: user })).json();
  const reports = state.bookings.filter((r: { confirmation_ref: string }) => r.confirmation_ref === ref);
  expect(reports).toHaveLength(2);
  expect(reports.map((r: { cost: number }) => r.cost).sort((a: number, b: number) => a - b)).toEqual([first, extra]);
  expect(reports.find((r: { id: string }) => r.id !== original.id).payment_id).toBeTruthy();

  dialog = await openAdditionalPayment(page);
  await dialog.getByLabel("Confirmation number", { exact: true }).fill(ref);
  await moreDetails(dialog).click();
  await dialog.getByRole("button", { name: "Booking.com", exact: true }).click();
  await dialog.getByLabel("Payment", { exact: true }).selectOption(`bk:${original.id}`);
  await expect(dialog.getByLabel(/^Amount paid/)).toHaveValue(String(first));
  await expect(dialog.getByLabel(/^Amount paid/)).toBeDisabled();
  await dialog.getByRole("button", { name: "Save booking", exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: SAVE_TIMEOUT });

  await page.goto("/spend?cat=lodging"); // the hotel filter: a long unfiltered list starts with its newest days only
  const rows = page.locator("#spends").getByRole("button", { name: /Casa Rio Alfama/ });
  await expect(rows.filter({ hasText: `${readTripSettings().money.localSymbol}${first}` })).toHaveCount(1);
  await expect(rows.filter({ hasText: `${readTripSettings().money.localSymbol}${extra}` })).toHaveCount(1);
});

test("an active shared payment accepts a partial refund without cancelling its remaining booking", async ({ page }) => {
  const ref = uniqueRef();
  const amount = test.info().project.name === "mobile" ? 930 : 945;
  const back = amount / 3;
  const original = await book(page, ref, amount);
  const seat = await book(page, ref, back, "Blair");
  expect((await page.request.post(`/api/bookings/${seat.id}/cancel`, { headers: user, data: {} })).status()).toBe(200);

  // On Spend my own active booking opens its form, so a refund on it starts from the payments list under Booked.
  await page.goto("/bookings?tab=booked");
  const row = page.getByRole("button", { name: /Casa Rio Alfama/ }).filter({ hasText: `${readTripSettings().money.localSymbol}${amount}` }).filter({ hasText: "record or manage a refund" });
  await row.click();
  const dialog = page.getByRole("dialog", { name: "Refund", exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Amount back", { exact: true }).fill(String(back));
  await dialog.getByRole("button", { name: "Record a refund", exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: SAVE_TIMEOUT });
  await page.goto("/spend?cat=lodging"); // the hotel filter: a long unfiltered list starts with its newest days only
  await expect(page.locator("#spends").getByRole("button", { name: /Casa Rio Alfama/ }).filter({ hasText: `${readTripSettings().money.localSymbol}${amount - back}` })).toHaveCount(1);
  const state = await (await page.request.get("/api/state", { headers: user })).json();
  expect(state.bookings.some((r: { id: string }) => r.id === original.id)).toBe(true);
  expect(state.refunds.filter((r: { booking_id: string }) => [original.id, seat.id].includes(r.booking_id))).toEqual([expect.objectContaining({ status: "received", amount_local: back })]);
});

test("Edit can separate genuinely distinct legacy payments without changing a reservation", async ({ page }) => {
  const ref = uniqueRef();
  const amount = test.info().project.name === "mobile" ? 320 : 420;
  await book(page, ref, amount);
  await book(page, ref, amount);
  // Both payments share this reference, so the sheet shows it once and an Edit button for each payment under it.
  const sheet = await openBookedSheet(page);
  await expect(sheet.getByRole("button", { name: `Copy confirmation number: ${ref}`, exact: true })).toBeVisible();
  await sheet.getByRole("button", { name: "Edit or cancel Blair's booking", exact: true }).last().click();
  const dialog = page.getByRole("dialog", { name: "Edit booking", exact: true });
  await expect(dialog.getByLabel("Payment", { exact: true })).toHaveValue("keep");
  await dialog.getByLabel("Payment", { exact: true }).selectOption("new");
  await dialog.getByRole("button", { name: "Save booking", exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: SAVE_TIMEOUT });
  await page.goto("/spend?cat=lodging"); // the hotel filter: a long unfiltered list starts with its newest days only
  await expect(page.locator("#spends").getByRole("button", { name: /Casa Rio Alfama/ }).filter({ hasText: `${readTripSettings().money.localSymbol}${amount}` })).toHaveCount(2);
});
