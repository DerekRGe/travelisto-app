import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { FIXTURE_ROOT } from "../scripts/content-root";
import { readPlanFolder } from "../scripts/plan-folder";
import { freePlanTrip, takePlanTrip, type PlanTripHandle } from "./plan-trip-lock";

/**
 * A shopping block on the Day page (src/shared/blocks.ts): one card with its shops listed inside, a Went tick on each
 * shop, and "Also nearby" with Add to block. The trip days' files have no block (they are the record of the trip), so
 * the spec adds one to the day as a stop edit through the API, as a signed-in owner. It runs on the suite's second trip
 * (`localhost`, like plan-edit.spec.ts, one journey at a time: e2e/plan-trip-lock.ts), whose plan it replaces for the
 * journey with the fixture plus five made-up shops on one street, published, and puts the fixture back afterwards. Nothing
 * here touches a database directly: a trip's stop edits live in that trip's own database, which only the Worker opens.
 * The group rule is set to "any day" for the block and put back. The page's clock is set to that day; the dev worker keeps
 * real time and refuses edits outside its real window, so Add to block is driven up to the request it sends (the save itself
 * is covered by unit tests: stop-edits.blocks, worker/stop-edits). Went on a shop is not date-checked and is driven all the way.
 */
const ALEX = { "x-dev-user": "alex@example.com" };
const DATE = "2027-02-12";
/** Five shops a few steps apart: the street (the block's anchor), three in the block, and one nearby that is not. */
const SHOPS = [
  { id: "sh-shop-row", name_en: "Lantern Lane", lat: "38.9960", lng: "-8.0960" },
  { id: "sh-shop-a", name_en: "Alpha Lantern Shop", lat: "38.9961", lng: "-8.0961" },
  { id: "sh-shop-b", name_en: "Beta Kite Shop", lat: "38.9962", lng: "-8.0962" },
  { id: "sh-shop-c", name_en: "Gamma Tea Shop", lat: "38.9963", lng: "-8.0963" },
  { id: "sh-shop-d", name_en: "Delta Wiggle Shop", lat: "38.9964", lng: "-8.0964" },
];

test.describe.configure({ mode: "serial" });
let planTrip: PlanTripHandle | undefined;
test.beforeAll(async ({}, testInfo) => {
  testInfo.setTimeout(330_000);
  planTrip = await takePlanTrip();
});
test.afterAll(() => {
  freePlanTrip(planTrip);
});

/** The fixture plan, published; with the street's shops added when asked. */
async function publishPlan(context: BrowserContext, withShops: boolean) {
  const source = readPlanFolder(FIXTURE_ROOT);
  if (withShops) {
    const base = source.items.shopping.rows[0];
    source.items.shopping.rows.push(...SHOPS.map((s) => ({ ...base, ...s, id: s.id, name_local: "", address_local: "", notes: "A made-up shop for the block journey.", status: "chosen" })));
  }
  expect((await context.request.put("/api/plan/source", { headers: ALEX, data: source })).status()).toBe(200);
  const published = await context.request.post("/api/plan/publish", { headers: ALEX, data: { summary: withShops ? "block journey" : "fixture" } });
  expect(published.status(), await published.text()).toBe(200);
}

/** A fresh id per run (an edit is never reused); only lower-case letters and digits. */
const editId = () => `se-e2eblock${Date.now().toString(36)}`;

/** The block as Edit day would add it: 13:00–18:00, three shops on one street, the street as its anchor. Made by the signed-in owner, through the route the app uses. */
async function addBlock(page: Page, date: string, id: string) {
  const rule = await page.request.put("/api/group-rules", { headers: ALEX, data: { stop_edits: "any" } });
  expect(rule.status(), await rule.text()).toBe(200);
  const added = await page.request.post("/api/stops/edits", {
    headers: ALEX,
    data: { id, date, action: "add", item_id: "sh-shop-row", title: "Shopping · the shops by the lake", kind: "shopping", time: "13:00", end_time: "18:00", refs: ["sh-shop-a", "sh-shop-b", "sh-shop-c"] },
  });
  expect(added.status(), await added.text()).toBeLessThan(300);
}

/** Take the block away again and put the group rule back to what the trip started with. */
async function removeBlock(page: Page, id: string, rule: string) {
  await page.request.post(`/api/stops/edits/${id}/revert`, { headers: ALEX });
  await page.request.put("/api/group-rules", { headers: ALEX, data: { stop_edits: rule } });
}

async function clearMarks(page: Page, date: string) {
  const state = await (await page.request.get("/api/state", { headers: ALEX })).json();
  for (const o of (state.stop_outcomes ?? []) as { stop_key: string }[])
    if (o.stop_key.startsWith(`${date}~`)) await page.request.put("/api/stops/outcome", { headers: ALEX, data: { stop_key: o.stop_key, outcome: null } });
  for (const c of (state.checkins ?? []) as { id: string; stop_key: string | null }[])
    if (c.stop_key?.startsWith(`${date}~`)) await page.request.delete(`/api/checkins/${c.id}`, { headers: ALEX });
}

async function outcomeOf(page: Page, key: string) {
  const state = await (await page.request.get("/api/state", { headers: ALEX })).json();
  return ((state.stop_outcomes ?? []) as { stop_key: string; outcome: string }[]).find((o) => o.stop_key === key)?.outcome ?? null;
}

test("a shopping block lists its shops with no times; Went on a shop marks the block; Also nearby offers Add to block", async ({ browser, baseURL }, testInfo) => {
  test.setTimeout(120_000);
  const other = `http://localhost:${new URL(baseURL!).port}`;
  const context = await browser.newContext({ ...testInfo.project.use, baseURL: other });
  await context.addCookies([{ name: "dev_user", value: "alex@example.com", url: other }]);
  const page = await context.newPage();
  const id = editId();
  const date = DATE;
  let rule = "near";
  try {
    await publishPlan(context, true);
    rule = (await (await page.request.get("/api/group-rules", { headers: ALEX })).json()).stop_edits;
    await addBlock(page, date, id);
    await clearMarks(page, date);
    await page.clock.setFixedTime(new Date(`${date}T13:30:00+13:00`)); // 13:30 on the trip's clock
    await page.goto(`/itinerary/${date}`);

    const block = page.getByRole("region", { name: "Shopping · the shops by the lake" });
    await expect(block).toBeVisible({ timeout: 30_000 });
    await expect(block).toContainText("13:00–18:00");
    await expect(block).toContainText("3 places");
    // The shops are rows inside the card, in a walking order, with no time of their own.
    const rows = block.getByRole("button", { name: /^Open / });
    await expect(rows).toHaveCount(3);
    for (const text of await rows.allInnerTexts()) expect(text).not.toMatch(/\d\d:\d\d/);

    // Went on one shop: its own mark, and the block counts as went.
    const kite = block.getByRole("button", { name: /^We went to Beta Kite/ });
    await kite.click();
    await expect(block.getByRole("button", { name: /^Went to Beta Kite/ })).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => outcomeOf(page, `${date}~${id}#sh-shop-b`)).toBe("done");
    await expect(block.locator("button").first()).toContainText("Went");

    // Tapping a shop opens its own sheet.
    await rows.filter({ hasText: "Beta Kite" }).click();
    await expect(page.getByRole("dialog", { name: /Beta Kite/ })).toBeVisible();
    await page.keyboard.press("Escape");

    // Also nearby: a shop within a walk that isn't in the block, with Add to block (the day can be changed on its own clock).
    const add = block.getByRole("button", { name: /^Add Delta Wiggle Shop.* to the block$/ });
    await expect(add).toBeVisible();
    const sent = page.waitForRequest((r) => r.url().endsWith("/api/stops/edits") && r.method() === "POST");
    await add.click();
    expect((await sent).postDataJSON()).toMatchObject({ date, action: "block", stop_key: `${date}~${id}`, item_id: "sh-shop-d", member: "in" });

    // Undo the Went on the shop.
    await block.getByRole("button", { name: /^Went to Beta Kite/ }).click();
    await expect.poll(() => outcomeOf(page, `${date}~${id}#sh-shop-b`)).toBe(null);
  } finally {
    await clearMarks(page, date).catch(() => undefined);
    await removeBlock(page, id, rule).catch(() => undefined);
    await publishPlan(context, false).catch(() => undefined);
    await context.close();
  }
});
