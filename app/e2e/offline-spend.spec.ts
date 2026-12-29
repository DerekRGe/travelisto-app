import { expect, test, type Page } from "@playwright/test";
import { readTripSettings } from "../scripts/content-root";

// The offline spend outbox in a real browser: a spend saved without a connection is stored in
// IndexedDB (not localStorage), survives until the phone is back online, then syncs and is removed.
// Needs the local D1 migrated (npm run db:migrate:local). Laptop project only (@laptop): it reads IndexedDB directly, in Chromium.

const EMAIL = "alex@example.com";
const cleanupDescriptions = new Set<string>();

test.afterEach(async ({ page }) => {
  const response = await page.request.get("/api/state").catch(() => null);
  if (response?.ok()) {
    const state = await response.json();
    for (const row of state.expenses as { id: string; description: string }[]) {
      if (cleanupDescriptions.has(row.description)) await page.request.delete(`/api/expenses/${row.id}`).catch(() => {});
    }
  }
  cleanupDescriptions.clear();
});

const outboxInIdb = (page: Page) =>
  page.evaluate(
    (email) =>
      new Promise<unknown[] | null>((resolve, reject) => {
        const open = indexedDB.open("fx27");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains("outbox")) return resolve(null);
          const get = db.transaction("outbox").objectStore("outbox").get(email);
          get.onsuccess = () => resolve((get.result as unknown[] | undefined) ?? null);
          get.onerror = () => reject(get.error);
        };
      }),
    EMAIL,
  );

test("a spend saved offline is kept in IndexedDB and syncs when back online", { tag: ["@core", "@laptop"] }, async ({ page, context }) => {
  const description = `E2E offline taxi ${Date.now()}`;
  cleanupDescriptions.add(description);
  await page.goto("/spend");
  const add = page.getByRole("button", { name: /add a spend/i }).first();
  await expect(add).toBeEnabled();

  await context.setOffline(true);
  await add.click();
  await page.getByLabel("Amount").fill("42");
  await page.getByLabel("What for").fill(description);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(/Saved on this phone/)).toBeVisible();
  await expect(page.getByText(description)).toBeVisible();
  await expect(page.getByText("Not sent yet", { exact: true }).first()).toBeVisible();

  const queued = (await outboxInIdb(page)) as { op: string; body: { description: string } }[] | null;
  expect(queued?.map((o) => o.body.description)).toContain(description);
  expect(await page.evaluate((k) => localStorage.getItem(k), `fx27:expense-outbox:v2:${encodeURIComponent(EMAIL)}`)).toBeNull();

  await context.setOffline(false);
  await expect(page.getByText("Not sent yet", { exact: true })).toHaveCount(0, { timeout: 15_000 });
  // An empty authoritative record prevents an old localStorage copy from being migrated again.
  await expect.poll(() => outboxInIdb(page)).toEqual([]);

  // Tidy up the row this test created.
  const state = await (await page.request.get("/api/state")).json();
  const row = (state.expenses as { id: string; description: string }[]).find((e) => e.description === description);
  expect(row).toBeTruthy();
  await page.request.delete(`/api/expenses/${row!.id}`);
});

test("an outbox left in localStorage by an older version moves to IndexedDB", { tag: "@laptop" }, async ({ page, context }) => {
  const description = `E2E legacy outbox ${Date.now()}`;
  cleanupDescriptions.add(description);
  const id = `ex-e2e${Date.now().toString(36)}`;
  const body = { kind: "expense", paid_by: "Alex", amount: 7, currency: readTripSettings().money.localCurrency, description, category: "food", date: "2027-02-09", split: ["Alex"] };
  await context.setOffline(true);
  await page.addInitScript(
    ([key, ops]) => {
      if (!sessionStorage.getItem("seeded")) {
        localStorage.setItem(key, ops);
        sessionStorage.setItem("seeded", "1");
      }
    },
    [
      `fx27:expense-outbox:v2:${encodeURIComponent(EMAIL)}`,
      JSON.stringify([{ op: "put", id, body, row: { ...body, id, city: null, created_by: "Alex", created_at: new Date().toISOString() } }]),
    ] as const,
  );
  await context.setOffline(false);
  await page.goto("/spend");
  // It syncs straight away: the authoritative queue is empty and the legacy copy is removed.
  await expect.poll(async () => (await (await page.request.get("/api/state")).json()).expenses.some((e: { id: string }) => e.id === id), { timeout: 15_000 }).toBe(true);
  await expect.poll(() => outboxInIdb(page)).toEqual([]);
  expect(await page.evaluate((k) => localStorage.getItem(k), `fx27:expense-outbox:v2:${encodeURIComponent(EMAIL)}`)).toBeNull();
  await page.request.delete(`/api/expenses/${id}`);
});
