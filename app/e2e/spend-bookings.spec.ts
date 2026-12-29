import { expect, test } from "@playwright/test";
import { readTripSettings } from "../scripts/content-root";

/**
 * A booking one traveler paid for everyone shows on Spend and in Settle up, without anyone typing it in.
 * The booking is made with the API (as Blair); cancellation retains its payment until a received refund reduces it.
 */
const cleanup: (() => Promise<unknown>)[] = [];
// Spend shows one currency, the viewer's (AUD by default). These rows are found by their yuan amount.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("fx27:currency", "EUR"));
});
test.afterEach(async () => {
  for (const f of cleanup.splice(0)) await f().catch(() => {});
});

/** A balances row's text ("gets back €30.00", "owes €30.00", "square") as cents owed to the person (negative: they owe). */
function owed(text: string): number {
  const amount = /[\d,]+\.\d\d/.exec(text)?.[0].replace(/,/g, "") ?? "0";
  return (/owes/.test(text) ? -1 : 1) * Math.round(Number(amount) * 100);
}

test("a hotel Blair paid for everyone is split three ways on Spend", { tag: "@core" }, async ({ page, baseURL }) => {
  const ref = `E2E${test.info().project.name.slice(0, 1).toUpperCase()}${Date.now().toString(36).toUpperCase()}`;
  const headers = { "x-dev-user": "blair@example.com" };
  const money = readTripSettings().money;
  // An odd amount so this row can't be confused with another test's, and a multiple of three so each person's share is whole.
  const share = 400 + (Date.now() % 300);
  const cost = share * 3;
  // The balances Settle up works from (under "How this is worked out"), as Alex reads them: what each person is owed, in cents.
  const balances = async (loaded: () => Promise<void>) => {
    await page.goto("/spend?cat=lodging"); // the hotel filter: a long unfiltered list starts with its newest days only
    const settle = page.locator("section", { has: page.getByRole("heading", { name: "Settle up" }) });
    await loaded();
    // Before anything is logged there is no Settle up to read: everyone is square.
    if (!(await settle.count())) return { settle, alex: 0, blair: 0, casey: 0 };
    const table = settle.getByRole("table");
    if (!(await table.isVisible())) await settle.locator("summary").filter({ hasText: "How this is worked out" }).click();
    const of = async (who: string) => owed(await table.getByRole("row").filter({ hasText: who }).first().getByRole("rowheader").innerText());
    return { settle, alex: await of("Alex"), blair: await of("Blair"), casey: await of("Casey") };
  };
  await page.context().addCookies([{ name: "dev_user", value: "alex@example.com", url: baseURL! }]);
  const before = await balances(() => page.waitForLoadState("networkidle"));
  const made = await page.request.post(`${baseURL}/api/bookings`, {
    headers,
    data: { target_id: "lx-graca-flats", provider: "Trip.com", confirmation_ref: ref, cost, currency: readTripSettings().money.localCurrency, paid_on: "2026-10-18", client_key: `ck-${ref}` },
  });
  expect(made.status()).toBe(201);
  const id = (await made.json()).id as string;
  cleanup.push(() => page.request.post(`${baseURL}/api/bookings/${id}/cancel`, { headers, data: {} }));

  const row = page.locator("#spends").getByRole("button", { name: /Graça Hill Flats/ }).filter({ hasText: `${money.localSymbol}${cost.toLocaleString("en")}` });
  const after = await balances(async () => {
    await expect(row).toBeVisible();
    await expect(page.getByRole("heading", { name: "Settle up" })).toBeVisible();
  });
  await expect(row).toContainText("Booking · Blair paid · split 3 ways");
  // One person's share: Alex and Casey each owe a third of what Blair paid, and Blair gets back the other two thirds.
  expect(after.alex - before.alex, "Alex's balance moved by his third").toBe(-share * 100);
  expect(after.casey - before.casey, "Casey's balance moved by her third").toBe(-share * 100);
  expect(after.blair - before.blair, "Blair's balance moved by the other two thirds").toBe(share * 2 * 100);
  // Settle up has Alex's own payment to Blair, with Mark as paid under it, and an amount.
  const pay = after.settle.getByRole("listitem").filter({ hasText: "You pay Blair" });
  await expect(pay).toHaveCount(1);
  await expect(pay.getByRole("button", { name: "Mark as paid" })).toBeVisible();
  // The amount is what Alex owes in all: his balance after the booking, as long as Blair is the only one he pays. The trip's other
  // logged spends are in that balance, so it is read from the page, not worked out from the booking alone.
  await expect(after.settle.getByRole("listitem").filter({ hasText: "You pay" }), "Alex's only payment is to Blair").toHaveCount(1);
  expect(after.alex, "Alex owes after the booking").toBeLessThan(0);
  const payText = await pay.innerText();
  const payCents = Math.round(Number(/[\d,]+\.\d\d/.exec(payText)?.[0].replace(/,/g, "")) * 100);
  expect(payCents, `"You pay Blair" line (${payText.replace(/\s+/g, " ")}) is Alex's whole balance`).toBe(-after.alex);
  // In the page: the laptop sidebar also names the person, beside Settings, and is not drawn on a phone.
  await expect(page.getByRole("main").getByText("Alex", { exact: true }).first()).toBeVisible();

  // A booking that names nobody may be corrected by any traveler: its row opens the booking's own form.
  await row.click();
  await expect(page.getByRole("dialog", { name: "Edit booking" })).toBeVisible();
});

test("a cancelled booking still counts as paid until a refund is recorded", async ({ page, baseURL }) => {
  const ref = `E2ER${test.info().project.name.slice(0, 1).toUpperCase()}${Date.now().toString(36).toUpperCase()}`;
  const headers = { "x-dev-user": "blair@example.com" };
  const cost = 2000 + (Date.now() % 900);
  const made = await page.request.post(`${baseURL}/api/bookings`, { headers, data: { target_id: "lx-graca-flats", provider: "Trip.com", confirmation_ref: ref, cost, currency: "EUR", paid_on: "2026-10-18", client_key: `ck-${ref}` } });
  expect(made.status()).toBe(201);
  const id = (await made.json()).id as string;
  expect((await page.request.post(`${baseURL}/api/bookings/${id}/cancel`, { headers, data: {} })).status()).toBe(200);

  await page.context().addCookies([{ name: "dev_user", value: "blair@example.com", url: baseURL! }]);
  await page.goto("/spend?cat=lodging"); // the hotel filter: a long unfiltered list starts with its newest days only
  const row = page.locator("#spends").getByRole("button", { name: /Graça Hill Flats/ }).filter({ hasText: `${readTripSettings().money.localSymbol}${cost.toLocaleString("en")}` });
  await expect(row).toContainText("paid, no refund recorded");

  await row.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Paid, no refund recorded");
  await expect(dialog.getByLabel("Received on")).toBeVisible();

  // Over the limit: said once, beside the amount.
  await dialog.getByLabel("Amount back").fill(String(cost * 2));
  await dialog.getByRole("button", { name: "Record a refund" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("That's more than what was paid.");
  await expect(page.getByText(/couldn't|try again|something went wrong/i).locator("visible=true")).toHaveCount(0);

  // Closed unsaved, focus goes back to the row that opened it.
  await dialog.getByLabel("Amount back").fill("");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden({ timeout: 15_000 }); // saving looks up the exchange rate: the server waits up to 5 s for a slow rate service
  await expect(row).toBeFocused();

  // Recording closes the sheet. Fully refunded: it no longer counts, so it leaves Settle up and the list.
  await row.click();
  await dialog.getByLabel("Amount back").fill(String(cost));
  await dialog.getByRole("button", { name: "Record a refund" }).click();
  await expect(dialog).toBeHidden({ timeout: 15_000 }); // saving looks up the exchange rate: the server waits up to 5 s for a slow rate service
  await expect(page.locator("#spends").getByRole("button", { name: /Graça Hill Flats/ }).filter({ hasText: `${readTripSettings().money.localSymbol}${cost.toLocaleString("en")}` })).toHaveCount(0);
});

