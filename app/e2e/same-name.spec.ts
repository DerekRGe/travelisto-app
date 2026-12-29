import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { readTripSettings } from "../scripts/content-root";

/**
 * Two travelers of one trip read as one display name (roadmap 3.16): "Sam" and "Sam " on the browser suite's `names-test` trip (e2e/prepare.ts,
 * src/test/seed-people.ts). Each adds a spend through the expense dialog; the form tells them apart ("Sam (1)", "Sam (2)") and sends the one that
 * was picked, and Spend's balances and Settle up keep them as two people.
 *
 *   dinner  90, paid by Sam (1), split three ways      Sam (1) +90 -30, Sam (2) -30, Alex -30
 *   taxi    30, paid by Sam (2), split Sam (1) + Sam (2)   Sam (1) -15, Sam (2) +30 -15
 *   => Sam (1) is owed 45, Sam (2) owes 15, Alex owes 30; if the two were one "Sam" the page would show one person owed 30
 */
const SAM_ONE = "sam.one@example.com";
const SAM_TWO = "sam.two@example.com";
const money = readTripSettings().money;

async function addSpend(page: Page, opts: { amount: string; what: string; paidBy: RegExp; leaveOut?: RegExp[] }) {
  await page.goto("/spend");
  const add = page.getByRole("button", { name: /add a spend/i }).first();
  await expect(add).toBeEnabled();
  await add.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Amount").fill(opts.amount);
  await dialog.getByLabel("What for").fill(opts.what);
  const paid = dialog.getByRole("group", { name: "Paid by" });
  await paid.getByRole("button", { name: opts.paidBy }).click();
  await expect(paid.getByRole("button", { name: opts.paidBy })).toHaveAttribute("aria-pressed", "true");
  const split = dialog.getByRole("group", { name: "Split between" });
  for (const who of opts.leaveOut ?? []) await split.getByRole("button", { name: who }).click();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden({ timeout: 15_000 });
}

test("two travelers called Sam keep their own spends, balances and settle-up lines", { tag: "@core" }, async ({ browser, baseURL }, testInfo) => {
  const origin = `http://names.localhost:${new URL(baseURL!).port}`;
  const open = async (email: string): Promise<BrowserContext> => {
    const context = await browser.newContext({ ...testInfo.project.use, baseURL: origin });
    await context.addCookies([{ name: "dev_user", value: email, url: origin }]);
    await context.addInitScript((cur) => localStorage.setItem("fourth:currency", cur), money.localCurrency); // the trip's storage prefix (scripts/trip-seed.ts)
    return context;
  };
  const one = await open(SAM_ONE);
  const two = await open(SAM_TWO);
  const made: { context: BrowserContext; email: string; what: string }[] = [];
  const dinner = `E2E dinner ${Date.now()}`;
  const taxi = `E2E taxi ${Date.now()}`;
  try {
    // The form offers three chips and starts with the signed-in Sam as the payer, whichever of the two that is.
    const first = await one.newPage();
    await first.goto("/spend");
    await first.getByRole("button", { name: /add a spend/i }).first().click();
    const paid = first.getByRole("dialog").getByRole("group", { name: "Paid by" });
    await expect(paid.getByRole("button")).toHaveCount(3);
    await expect(paid.getByRole("button", { name: /Sam \(1\)/ })).toHaveAttribute("aria-pressed", "true");
    await first.keyboard.press("Escape");

    await addSpend(first, { amount: "90", what: dinner, paidBy: /Sam \(1\)/ });
    made.push({ context: one, email: SAM_ONE, what: dinner });
    const second = await two.newPage();
    await second.goto("/spend");
    await second.getByRole("button", { name: /add a spend/i }).first().click();
    await expect(second.getByRole("dialog").getByRole("group", { name: "Paid by" }).getByRole("button", { name: /Sam \(2\)/ })).toHaveAttribute("aria-pressed", "true");
    await second.keyboard.press("Escape");
    await addSpend(second, { amount: "30", what: taxi, paidBy: /Sam \(2\)/, leaveOut: [/^Alex$/] });
    made.push({ context: two, email: SAM_TWO, what: taxi });

    // What the server stored: each row names its payer and split by account id, so the second Sam is not the first.
    const rows = (await (await two.request.get("/api/state")).json()).expenses as { description: string; paid_by_id: string; split_ids: string[] }[];
    const dinnerRow = rows.find((r) => r.description === dinner)!;
    const taxiRow = rows.find((r) => r.description === taxi)!;
    expect(dinnerRow.split_ids).toHaveLength(3);
    expect(new Set([dinnerRow.paid_by_id, taxiRow.paid_by_id]).size).toBe(2);
    expect(taxiRow.split_ids).toHaveLength(2);
    expect(taxiRow.split_ids).toContain(dinnerRow.paid_by_id);
    expect(taxiRow.split_ids).toContain(taxiRow.paid_by_id);

    // Spend, as the second Sam: three people in the balances, and the payments name the right Sam.
    await second.goto("/spend");
    const settle = second.locator("section", { has: second.getByRole("heading", { name: "Settle up" }) });
    await expect(settle.getByText("You pay Sam (1)")).toBeVisible();
    await expect(settle.getByText("Alex pays Sam (1)")).toBeVisible();
    await expect(settle.getByText(/Alex pays Sam \(2\)/)).toHaveCount(0);
    // The balances are under "How this is worked out": opened, as a person opens it (a closed one is not in WebKit's page at all).
    await settle.locator("summary").filter({ hasText: "How this is worked out" }).click();
    const table = settle.getByRole("table");
    const line = (who: string) => table.getByRole("row").filter({ hasText: who });
    await expect(line("Sam (1)")).toContainText(`gets back ${money.localSymbol}45.00`);
    await expect(line("Sam (2)")).toContainText(`owes ${money.localSymbol}15.00`);
    await expect(line("Alex")).toContainText(`owes ${money.localSymbol}30.00`);
    await expect(table.getByRole("row")).toHaveCount(4); // the header and three people, never two
  } finally {
    for (const { context, what } of made) {
      const rows = ((await (await context.request.get("/api/state")).json()).expenses ?? []) as { id: string; description: string }[];
      for (const row of rows.filter((r) => r.description === what)) await context.request.delete(`/api/expenses/${row.id}`).catch(() => {});
    }
    await one.close();
    await two.close();
  }
});
