import { expect, test, type Browser } from "@playwright/test";

// F09: two independent browser contexts (two devices) editing one spend. The second device's stale edit
// must not overwrite the first, and it stays on that device with an explicit choice.
// Needs the local D1 migrated (npm run db:migrate:local).

const EMAIL = "alex@example.com";
// @laptop: two devices as two browser contexts, and a window resized between a phone's width and a laptop's.

const device = async (browser: Browser, baseURL: string) => {
  const context = await browser.newContext({ baseURL });
  await context.addCookies([{ name: "dev_user", value: EMAIL, url: baseURL }]);
  return { context, page: await context.newPage() };
};

test.describe("two devices edit one spend", () => {
  const made: { id: string; delete: () => Promise<unknown> }[] = [];
  test.afterEach(async () => {
    for (const m of made.splice(0)) await m.delete().catch(() => {});
  });

  const seed = async (baseURL: string, browser: Browser, label: string) => {
    const a = await device(browser, baseURL);
    const b = await device(browser, baseURL);
    const id = `ex-${Math.random().toString(36).slice(2, 14).padEnd(6, "0")}`;
    const description = `${label} ${Date.now()}`;
    const created = await a.page.request.put(`${baseURL}/api/expenses/${id}`, {
      data: { kind: "expense", paid_by: "Alex", amount: 88, currency: "EUR", description, category: "food", date: "2027-02-09", split: ["Alex", "Blair"] },
    });
    expect(created.status()).toBe(200);
    made.push({
      id,
      // A different context, so this cleanup doesn't depend on a page the test closed.
      delete: async () => {
        const state = await (await browser.newContext({ baseURL }).then((c) => c.request.get("/api/state", { headers: { "x-dev-user": EMAIL } }))).json();
        const row = state.expenses.find((e: { id: string }) => e.id === id);
        if (row) await a.page.request.delete(`${baseURL}/api/expenses/${id}`, { headers: { "x-expense-base-version": String(row.version) } });
      },
    });
    for (const d of [a, b]) {
      await d.page.goto("/spend?day=2027-02-09"); // its day: a long unfiltered list starts with its newest days only
      await expect(d.page.getByRole("button", { name: new RegExp(description) })).toBeVisible();
    }
    return { a, b, description };
  };
  const edit = async (page: import("@playwright/test").Page, from: string, to: string) => {
    await page.getByRole("button", { name: new RegExp(from) }).click();
    await page.getByLabel("What for").fill(to);
    await page.getByRole("button", { name: "Save" }).click();
  };

  test("edit/edit: the stale edit is kept, then re-applied on request", { tag: "@laptop" }, async ({ browser, baseURL }) => {
    const { a, b, description } = await seed(baseURL!, browser, "E2E conflict");
    await edit(a.page, description, `${description} from A`);
    await expect(a.page.getByRole("button", { name: new RegExp(`${description} from A`) })).toBeVisible();

    // Device B never reloaded, so it edits from the old version.
    await edit(b.page, description, `${description} from B`);
    const panel = b.page.getByRole("heading", { name: "Couldn't sync" }).locator("..").locator("..");
    await expect(b.page.getByText("Someone changed this on another device").first()).toBeVisible({ timeout: 15_000 });
    await expect.poll(async () => (await (await a.page.request.get(`${baseURL}/api/state`)).json()).expenses.find((e: { description: string }) => e.description.startsWith(description))?.description).toBe(`${description} from A`);

    await expect(panel.getByRole("button", { name: "Keep my edit" })).toBeVisible();
    // On a phone the explanation gets the full width, with the buttons below it.
    await b.page.setViewportSize({ width: 375, height: 700 });
    const words = await panel.getByText("Someone changed this on another device").first().boundingBox();
    expect(words!.width).toBeGreaterThan(250);
    await expect(panel.getByText("choose what to do with each one")).toBeVisible();
    await b.page.setViewportSize({ width: 1280, height: 720 });
    await panel.getByRole("button", { name: "Keep my edit" }).click();
    await expect.poll(async () => (await (await a.page.request.get(`${baseURL}/api/state`)).json()).expenses.find((e: { description: string }) => e.description.startsWith(description))?.description, { timeout: 15_000 }).toBe(`${description} from B`);
    await a.context.close();
    await b.context.close();
  });

  test("edit/delete: a stale edit can't bring back a deleted spend", { tag: "@laptop" }, async ({ browser, baseURL }) => {
    const { a, b, description } = await seed(baseURL!, browser, "E2E deleted");
    await a.page.getByRole("button", { name: new RegExp(description) }).click();
    await a.page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
    await a.page.getByRole("dialog").getByRole("button", { name: "Delete spend" }).click();
    await expect.poll(async () => (await (await a.page.request.get(`${baseURL}/api/state`)).json()).expenses.some((e: { description: string }) => e.description === description)).toBe(false);

    await edit(b.page, description, `${description} back`);
    await expect(b.page.getByRole("button", { name: "Leave it deleted" })).toBeVisible({ timeout: 15_000 });
    await b.page.getByRole("button", { name: "Leave it deleted" }).click();
    await expect(b.page.getByRole("button", { name: "Leave it deleted" })).toHaveCount(0);
    const state = await (await a.page.request.get(`${baseURL}/api/state`)).json();
    expect(state.expenses.some((e: { description: string }) => e.description.startsWith(description))).toBe(false);
    await a.context.close();
    await b.context.close();
  });
});
