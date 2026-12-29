import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { FIXTURE_ROOT } from "../scripts/content-root";
import { readPlanFolder } from "../scripts/plan-folder";

/**
 * Version history and roll back (roadmap 3.4). An owner publishes an edit (through the plan API), opens History, sees the change in
 * words, rolls back, and the plan pages show the old value again without a reload; a traveler sees the history but no way back.
 * Runs on the history trip (`history.localhost`, its own database, e2e/prepare.ts) so it cannot race the plan journey, which publishes to
 * the second trip. `EVIDENCE=1` also saves the screenshots 3.4 shows
 * (fixture data only) to app/test-results/evidence/3.4/.
 */
const ALEX = { "x-dev-user": "alex@example.com" };

test("an owner rolls back to an earlier version and the plan shows the old value; a traveler cannot", { tag: "@core" }, async ({ browser, baseURL }, testInfo) => {
  const origin = `http://history.localhost:${new URL(baseURL!).port}`;
  const owner = await browser.newContext({ ...testInfo.project.use, baseURL: origin });
  const traveler = await browser.newContext({ ...testInfo.project.use, baseURL: origin });
  try {
    await owner.addCookies([{ name: "dev_user", value: "alex@example.com", url: origin }]);
    await traveler.addCookies([{ name: "dev_user", value: "blair@example.com", url: origin }]);
    const api = owner.request;
    const source = readPlanFolder(FIXTURE_ROOT);
    const row = { ...source.items.restaurants.rows[0] };
    const renamed = `${row.name_en} (renamed ${Date.now()})`;

    expect((await api.put("/api/plan/source", { headers: ALEX, data: source })).status()).toBe(200);
    const v1 = await api.post("/api/plan/publish", { headers: ALEX, data: { summary: "first" } });
    expect(v1.status(), await v1.text()).toBe(200);
    const first = (await v1.json()).version as number;
    expect((await api.put(`/api/plan/items/${row.id}`, { headers: ALEX, data: { kind: "restaurant", data: { ...row, name_en: renamed } } })).status()).toBe(200);
    const v2 = await api.post("/api/plan/publish", { headers: ALEX, data: { summary: "renamed one place" } });
    expect(v2.status(), await v2.text()).toBe(200);
    expect((await v2.json()).version).toBe(first + 1);

    // The plan shows the new name; then, with the app still open, History.
    const page = await owner.newPage();
    await page.goto("/food");
    const card = page.locator(`main article[id="${row.id}"]`);
    await expect(card).toContainText(renamed);
    // History is one of the trip's own pages: it opens from Settings, This trip (roadmap U.4, D.16), not from the sidebar.
    await page.getByRole("link", { name: /Settings/ }).locator("visible=true").first().click();
    await page.getByRole("main").getByRole("link", { name: /^This trip/ }).click();
    await page.getByRole("main").getByRole("link", { name: /History/ }).click();
    await expect(page.getByRole("heading", { level: 1, name: "History" })).toBeVisible();
    await expect(page.getByText("Nothing waiting to be published")).toBeVisible();

    // The change, in words.
    const second = page.getByRole("article", { name: `Version ${first + 1}` });
    await expect(second.getByText("Current")).toBeVisible();
    await second.getByRole("button", { name: "Show changes" }).click();
    await expect(second.getByText(`name changed from "${row.name_en}" to "${renamed}"`)).toBeVisible();
    if (process.env.EVIDENCE) {
      const dir = join(import.meta.dirname, "..", "test-results", "evidence", "3.4");
      mkdirSync(dir, { recursive: true });
      await second.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(dir, "history-desktop.png"), fullPage: true });
      const phone = await browser.newContext({ baseURL: origin, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
      await phone.addCookies([{ name: "dev_user", value: "blair@example.com", url: origin }]);
      const small = await phone.newPage();
      await small.goto("/history");
      await small.getByRole("article", { name: `Version ${first + 1}` }).getByRole("button", { name: "Show changes" }).click();
      await small.getByText(`name changed from "${row.name_en}" to "${renamed}"`).waitFor();
      await small.screenshot({ path: join(dir, "history-phone.png"), fullPage: true });
      await phone.close();
    }

    // Roll back to version 1: a confirm that says a new version is made, then the old name is back in the app, without a reload.
    await page.getByRole("article", { name: `Version ${first}` }).getByRole("button", { name: "Roll back to this version" }).click();
    const dialog = page.getByRole("dialog", { name: `Roll back to version ${first}?` });
    await expect(dialog).toContainText("a new version is created");
    await dialog.getByRole("button", { name: `Create a version from version ${first}` }).click();
    await expect(page.getByRole("article", { name: `Version ${first + 2}` }).getByText(`Restores version ${first}`)).toBeVisible();
    await expect(page.getByRole("article", { name: `Version ${first + 2}` }).getByText("Current")).toBeVisible();
    // Nothing was removed: versions 1 and 2 are still listed.
    await expect(page.getByRole("article", { name: `Version ${first + 1}` })).toBeVisible();
    // Food is on the Explore page its sidebar heading opens, not a sidebar row of its own (roadmap D.10).
    await page.getByRole("link", { name: "Explore", exact: true }).first().click();
    await page.getByRole("main").getByRole("link", { name: /^Food/ }).click();
    await expect(card).toContainText(row.name_en);
    await expect(page.getByText(renamed)).toHaveCount(0);
    expect((await api.get("/content/content.json")).headers()["x-plan-version"]).toBe(String(first + 2));

    // A traveler reads the history and has no way back.
    const view = await traveler.newPage();
    await view.goto("/history");
    await expect(view.getByRole("article", { name: `Version ${first + 2}` }).getByText(`Restores version ${first}`)).toBeVisible();
    await view.getByRole("article", { name: `Version ${first + 1}` }).getByRole("button", { name: "Show changes" }).click();
    await expect(view.getByText(`name changed from "${row.name_en}" to "${renamed}"`)).toBeVisible();
    await expect(view.getByRole("button", { name: "Roll back to this version" })).toHaveCount(0);
    await expect(view.getByRole("button", { name: "Discard unpublished changes" })).toHaveCount(0);
  } finally {
    await owner.close();
    await traveler.close();
  }
});
