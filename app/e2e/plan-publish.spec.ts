import { expect, test } from "@playwright/test";
import { FIXTURE_ROOT } from "../scripts/content-root";
import { readPlanFolder } from "../scripts/plan-folder";
import { freePlanTrip, takePlanTrip, type PlanTripHandle } from "./plan-trip-lock";

/**
 * The plan in the database (roadmap 3.2): an owner's edit made through the plan API is invisible to readers until the plan is
 * published, and after the publish the app shows it on its next load, with no rebuild and no deploy. Runs on the second trip
 * (`localhost`), so the fixture trip's other journeys keep reading the deployment's own plan files.
 */
const ALEX = { "x-dev-user": "alex@example.com" };

// The edit screens' journeys (plan-edit.spec.ts) change this trip's plan too: one file at a time (e2e/plan-trip-lock.ts).
let planTrip: PlanTripHandle | undefined;
test.beforeAll(async ({}, testInfo) => {
  testInfo.setTimeout(330_000);
  planTrip = await takePlanTrip();
});
test.afterAll(() => {
  freePlanTrip(planTrip);
});

test("an edit made through the plan API shows in the app after publish, with no rebuild", { tag: "@core" }, async ({ browser, baseURL }, testInfo) => {
  const other = `http://localhost:${new URL(baseURL!).port}`;
  const context = await browser.newContext({ ...testInfo.project.use, baseURL: other });
  try {
    await context.addCookies([{ name: "dev_user", value: "alex@example.com", url: other }]);
    const api = context.request;
    const source = readPlanFolder(FIXTURE_ROOT);
    const row = { ...source.items.restaurants.rows[0] };
    const renamed = `${row.name_en} (renamed ${Date.now()})`;

    expect((await api.put("/api/plan/source", { headers: ALEX, data: source })).status()).toBe(200);
    const v1 = await api.post("/api/plan/publish", { headers: ALEX, data: { summary: "first" } });
    expect(v1.status(), await v1.text()).toBe(200);
    const first = (await v1.json()).version as number;

    const page = await context.newPage();
    await page.goto("/food");
    const card = page.locator(`main article[id="${row.id}"]`);
    await expect(card).toContainText(row.name_en);

    // The edit is saved in the draft, not shown: readers still have the version they had.
    const edit = await api.put(`/api/plan/items/${row.id}`, { headers: ALEX, data: { kind: "restaurant", data: { ...row, name_en: renamed } } });
    expect(edit.status(), await edit.text()).toBe(200);
    await page.reload();
    await expect(card).toContainText(row.name_en);
    await expect(page.getByText(renamed)).toHaveCount(0);

    // Published: the next load has it.
    const v2 = await api.post("/api/plan/publish", { headers: ALEX, data: { summary: "renamed one place" } });
    expect(v2.status(), await v2.text()).toBe(200);
    expect((await v2.json()).version).toBe(first + 1);
    await page.reload();
    await expect(card).toContainText(renamed);
    const served = await api.get("/content/content.json");
    expect(served.headers()["x-plan-version"]).toBe(String(first + 1));
  } finally {
    await context.close();
  }
});
