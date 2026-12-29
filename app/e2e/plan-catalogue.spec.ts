import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { type BrowserContext, expect as baseExpect, type Locator, type Page, test } from "@playwright/test";
import { FIXTURE_ROOT } from "../scripts/content-root";
import { readPlanFolder } from "../scripts/plan-folder";
import { freePlanTrip, takePlanTrip, type PlanTripHandle } from "./plan-trip-lock";

/**
 * The shared catalogue's picker in the edit screens (roadmap 3.10). On the second trip (`localhost`) a traveler opens a restaurant's
 * form, finds nothing in the shared catalogue, adds the place (after the confirm that says other trips will see it), and the row is
 * linked; the plan is published. A member of the FIRST trip (`127.0.0.1`) then finds that place in the picker for their own row and
 * links it: both rows point at one catalogue place, which holds only public facts.
 *
 * Under the second trip's plan lock (e2e/plan-trip-lock.ts). With EVIDENCE=1 it saves the picker's
 * three states to app/test-results/evidence/3.10/ (phone and desktop).
 */
const ALEX = { "x-dev-user": "alex@example.com" };
const expect = baseExpect.configure({ timeout: 20_000 });
const EVIDENCE = resolve(import.meta.dirname, "../test-results/evidence/3.10");

test.describe.configure({ mode: "serial" });

async function signedIn(browser: import("@playwright/test").Browser, address: string, who: string, project: Record<string, unknown>) {
  const context = await browser.newContext({ ...project, baseURL: address });
  await context.addCookies([{ name: "dev_user", value: who, url: address }]);
  return context;
}

const fixturePlan = () => readPlanFolder(FIXTURE_ROOT);

/** Replace a trip's draft with the fixture plan and publish it when asked, so what the form shows is known. */
async function reseed(context: BrowserContext, publish: boolean) {
  expect((await context.request.put("/api/plan/source", { headers: ALEX, data: fixturePlan() })).status()).toBe(200);
  if (publish) {
    const done = await context.request.post("/api/plan/publish", { headers: ALEX, data: { summary: "fixture" } });
    expect(done.status(), await done.text()).toBe(200);
  }
}

/** Save the screen at phone and desktop width, with the picker in view, when asked for. */
async function shoot(page: Page, name: string, focus: Locator) {
  if (!process.env.EVIDENCE) return;
  mkdirSync(EVIDENCE, { recursive: true });
  const original = page.viewportSize();
  for (const [label, size] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 900 }]] as const) {
    await page.setViewportSize(size);
    await focus.scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    await page.screenshot({ path: resolve(EVIDENCE, `${name}-${label}.png`) });
  }
  if (original) await page.setViewportSize(original);
}

let planTrip: PlanTripHandle | undefined;
test.beforeAll(async ({}, testInfo) => {
  testInfo.setTimeout(330_000);
  planTrip = await takePlanTrip();
});
test.afterAll(() => {
  freePlanTrip(planTrip);
});
test.beforeEach(() => {
  test.setTimeout(150_000);
});

test("a traveler adds a restaurant to the shared catalogue and links it; a member of another trip finds it and links their own row", { tag: "@core" }, async ({ browser, baseURL }, testInfo) => {
  const secondTrip = `http://localhost:${new URL(baseURL!).port}`;
  const unique = `Catalogue Test Shack ${Date.now()}`;
  const ours = await signedIn(browser, secondTrip, "blair@example.com", testInfo.project.use);
  const theirs = await signedIn(browser, baseURL!, "blair@example.com", testInfo.project.use);
  // The first trip's draft is put back as it was.
  let before: unknown;
  try {
    await reseed(ours, true);

    // ---- the second trip: nothing matches, so the place is added ----
    const page = await ours.newPage();
    await page.goto("/plan/edit/restaurants/lx-fish-grill");
    const form = page.getByRole("form", { name: "Grelhados do Largo" });
    await expect(form).toBeVisible();
    const picker = page.getByRole("region", { name: "Shared catalogue" });
    await expect(picker.getByRole("button", { name: "Find in the shared catalogue" })).toBeVisible();
    await shoot(page, "picker-closed", picker);

    await page.getByRole("textbox", { name: "Name", exact: true }).fill(unique);
    await picker.getByRole("button", { name: "Find in the shared catalogue" }).click();
    await expect(picker.getByRole("searchbox", { name: "Search the catalogue by name" })).toHaveValue(unique);
    await expect(picker.getByRole("status")).toHaveText("Nothing in the catalogue matches.");
    await picker.getByRole("button", { name: "Add this place to the shared catalogue" }).click();
    // The confirm says who will see it, and what will not be shared.
    await expect(picker.getByText(/People planning other trips will be able to see this place's name, address and map position/)).toBeVisible();
    await expect(picker.getByText(/not your notes, prices, dates or choices/)).toBeVisible();
    await shoot(page, "picker-add-confirm", picker);
    await picker.getByRole("button", { name: "Add to the catalogue" }).click();

    // Linked: the shared place is shown, and the fields it owns are locked.
    const linked = picker.getByTestId("catalogue-linked");
    await expect(linked).toContainText("Linked to the shared catalogue");
    await expect(linked).toContainText(unique);
    await expect(page.getByRole("textbox", { name: "Name", exact: true })).toBeDisabled();
    await shoot(page, "picker-linked", picker);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("1 change not published")).toBeVisible();

    // The bar counts the change as soon as it is queued; the server has it a moment later.
    const rowNow = async () => ((await (await ours.request.get("/api/plan/draft")).json()).source.items.restaurants.rows as Record<string, string>[]).find((r) => r.id === "lx-fish-grill");
    await expect.poll(async () => (await rowNow())?.name_en).toBe(unique);
    const mine = (await rowNow()) as Record<string, string>;
    expect(mine.catalog_id).toMatch(/^cp-[0-9a-f]{10}$/);
    expect(mine.name_en).toBe(unique);

    // The catalogue holds the public facts and nothing the traveler wrote about the place.
    const place = (await (await ours.request.get(`/api/catalogue/places/${mine.catalog_id}`)).json()).place as Record<string, unknown>;
    expect(Object.keys(place).sort()).toEqual(["address_local", "id", "kind", "lat", "lng", "name_en"]);
    expect(JSON.stringify(place)).not.toContain("fictional");

    // Publish: it goes through, and the published plan carries the link and the same name.
    await page.getByRole("button", { name: "Publish" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Publish" }).click();
    await expect(page.getByText(/^Published as version \d+/)).toBeVisible();
    const content = await (await ours.request.get("/content/content.json")).json();
    expect(content.restaurants.find((r: { id: string }) => r.id === "lx-fish-grill")).toMatchObject({ name_en: unique, catalog_id: mine.catalog_id });

    // ---- the first trip: a member finds that place for their own row ----
    before = (await (await theirs.request.get("/api/plan/draft")).json()).source;
    await reseed(theirs, false);
    const other = await theirs.newPage();
    await other.goto("/plan/edit/restaurants/lx-miradouro-cafe");
    const form2 = other.getByRole("form", { name: "Miradouro Cafe" });
    await expect(form2).toBeVisible();
    const picker2 = other.getByRole("region", { name: "Shared catalogue" });
    await picker2.getByRole("button", { name: "Find in the shared catalogue" }).click();
    await picker2.getByRole("searchbox", { name: "Search the catalogue by name" }).fill(unique);
    const found = picker2.getByRole("button", { name: `Use ${unique}` });
    await expect(found).toBeVisible();
    await expect(picker2.getByRole("status")).toHaveText("1 place found");
    await shoot(other, "picker-results", picker2);
    await found.click();
    await expect(picker2.getByTestId("catalogue-linked")).toContainText(unique);
    await expect(other.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(unique);
    await other.getByRole("button", { name: "Save" }).click();
    await expect(other).toHaveURL(/\/plan\/edit\/restaurants$/);

    const theirDraft = await (await theirs.request.get("/api/plan/draft")).json();
    expect(theirDraft.source.items.restaurants.rows.find((r: Record<string, string>) => r.id === "lx-miradouro-cafe").catalog_id).toBe(mine.catalog_id);

    // Unlinking frees the fields again and keeps what they held.
    await other.goto("/plan/edit/restaurants/lx-miradouro-cafe");
    await other.getByRole("button", { name: "Unlink" }).click();
    await expect(other.getByRole("button", { name: "Find in the shared catalogue" })).toBeVisible();
    await expect(other.getByRole("textbox", { name: "Name", exact: true })).toBeEnabled();
    await expect(other.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(unique);
  } finally {
    if (before) await theirs.request.put("/api/plan/source", { headers: ALEX, data: before });
    await theirs.close();
    await ours.close();
  }
});
