/**
 * Changing a day on the day itself (roadmap E.4 and E.5, switch `day-in-place`): one traveler changes a title and a planned stop, and says
 * where they really went the day before; a second traveler sees it all, with no publish and nobody opening Edit plan. The trip has no
 * assistant. What each form sends and what the Worker refuses are unit and Worker tests (DayInPlace.test.tsx, worker/day-in-place.test.ts).
 *
 * On the second trip (`localhost`, one journey at a time: e2e/plan-trip-lock.ts) with the fixture plan. The page's clock is set to a trip
 * day; the server keeps real time, so the group rule is set to "any day" for the journey, and it and the switches are put back afterwards.
 */
import sharp from "sharp";
import { type BrowserContext, expect, test } from "@playwright/test";
import { FIXTURE_ROOT } from "../scripts/content-root";
import { readPlanFolder } from "../scripts/plan-folder";
import { freePlanTrip, takePlanTrip, type PlanTripHandle } from "./plan-trip-lock";

const ALEX = { "x-dev-user": "alex@example.com" };
const TODAY = "2027-02-12";
const YESTERDAY = "2027-02-11";
const SWITCHES = ["day-in-place", "past-days-open"];

let planTrip: PlanTripHandle | undefined;
test.beforeAll(async ({}, testInfo) => {
  testInfo.setTimeout(330_000);
  planTrip = await takePlanTrip();
});
test.afterAll(() => {
  freePlanTrip(planTrip);
});

async function setSwitches(context: BrowserContext, port: string, on: boolean) {
  const admin = `http://portal.localhost:${port}/api/admin`;
  const { trips } = (await (await context.request.get(`${admin}/trips`, { headers: ALEX })).json()) as { trips: { id: string; hostname: string }[] };
  const trip = trips.find((t) => t.hostname === "localhost")!;
  for (const name of SWITCHES) {
    const r = await context.request.put(`${admin}/trips/${trip.id}/switches/${name}`, { headers: { ...ALEX, origin: `http://portal.localhost:${port}` }, data: { on } });
    expect(r.status(), await r.text()).toBe(200);
  }
}

/** Everything changed on the two days goes back: edits undone, marks cleared. */
async function putBack(context: BrowserContext) {
  const state = (await (await context.request.get("/api/state", { headers: ALEX })).json()) as { stop_edits?: { id: string; date: string }[]; stop_outcomes?: { stop_key: string }[] };
  const undo = (state.stop_edits ?? []).filter((e) => [TODAY, YESTERDAY].includes(e.date)).map((e) => e.id);
  const marks = (state.stop_outcomes ?? []).filter((o) => [TODAY, YESTERDAY].includes(o.stop_key.slice(0, 10))).map((o) => ({ stop_key: o.stop_key, outcome: null }));
  if (undo.length || marks.length) expect((await context.request.post("/api/stops/changes", { headers: ALEX, data: { undo, marks } })).status()).toBe(200);
}

test("a title, a planned stop and where they really went yesterday reach a second traveler at once; Undo puts both stops back", { tag: "@layout" }, async ({ browser, baseURL }, testInfo) => {
  test.setTimeout(120_000);
  const { port } = new URL(baseURL!);
  const other = `http://localhost:${port}`;
  const as = async (who: string) => {
    const context = await browser.newContext({ ...testInfo.project.use, baseURL: other });
    await context.addCookies([{ name: "dev_user", value: `${who}@example.com`, url: other }]);
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date(`${TODAY}T11:00:00+13:00`));
    return { context, page };
  };
  const alex = await as("alex");
  const blair = await as("blair");
  const api = alex.context.request;
  const rule = ((await (await api.get("/api/group-rules", { headers: ALEX })).json()) as { stop_edits: string }).stop_edits;
  try {
    expect((await api.put("/api/plan/source", { headers: ALEX, data: readPlanFolder(FIXTURE_ROOT) })).status()).toBe(200);
    expect((await api.post("/api/plan/publish", { headers: ALEX, data: { summary: "fixture" } })).status()).toBe(200);
    expect((await api.put("/api/group-rules", { headers: ALEX, data: { stop_edits: "any" } })).status()).toBe(200);
    await setSwitches(alex.context, port, true);
    await putBack(alex.context);

    // Edit day, then the title. Nothing to change shows while the day is only read.
    const { page } = alex;
    await page.goto(`/itinerary/${YESTERDAY}`);
    await expect(page.getByRole("button", { name: "Add a stop" })).toHaveCount(0);
    await page.getByRole("button", { name: "Edit day" }).click();
    await page.getByRole("button", { name: /^Edit Title and summary/ }).click();
    await page.getByLabel("Title of the day").fill("Into the hills");
    await page.getByLabel("Title of the day").press("Enter");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Into the hills");

    // A stop of the plan itself: its name and time, in one form.
    await page.getByRole("button", { name: /^Edit.*Check in at/ }).click();
    const form = page.getByRole("dialog", { name: "Edit this stop" });
    await form.getByLabel("Name").fill("Drop the bags");
    await form.getByLabel("Starts").fill("11:30");
    await form.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("button", { name: /11:30.*Drop the bags/ })).toBeVisible();

    // "Didn't go" asks what happened; the place they name takes the stop's time and is marked Went, and the first stop stays, crossed out.
    const more = page.getByRole("button", { name: "More for Pena Park trail" });
    const didntGo = page.getByRole("menuitem", { name: "Didn't go", exact: true });
    // A menu closes when the page scrolls under it: open it again should the click itself have scrolled.
    await expect(async () => {
      if (!(await didntGo.isVisible())) await more.click();
      await didntGo.click({ timeout: 1000 });
    }).toPass();
    await page.getByRole("dialog", { name: "Didn't go to Pena Park trail" }).getByRole("button", { name: "We went somewhere else" }).click();
    await page.getByLabel("Name of the place").fill("The old convent");
    const stored = page.waitForResponse((r) => r.url().endsWith("/api/stops/changes") && r.request().method() === "POST");
    await page.getByRole("button", { name: "Add it to the day" }).click();
    expect((await stored).status()).toBe(200);
    await page.getByRole("button", { name: "Done" }).last().click();
    const convent = page.getByRole("button", { name: /14:00.*Went.*The old convent/ });
    await expect(convent).toBeVisible();
    await expect(page.getByRole("button", { name: /Pena Park trail.*Didn't go/ })).toBeVisible();

    // The second traveler, with nothing published since.
    await blair.page.goto(`/itinerary/${YESTERDAY}`);
    await expect(blair.page.getByRole("heading", { level: 1 })).toHaveText("Into the hills");
    await expect(blair.page.getByRole("button", { name: /11:30.*Drop the bags/ })).toBeVisible();
    await expect(blair.page.getByRole("button", { name: /14:00.*Went.*The old convent/ })).toBeVisible();

    // Undo stays on the crossed-out stop, long after the message has gone: it puts both back and leaves the rest of the day as it was changed.
    await page.reload();
    await expect(page.getByRole("button", { name: /Pena Park trail.*went to The old convent instead/ })).toBeVisible();
    const undone = page.waitForResponse((r) => r.url().endsWith("/api/stops/changes") && r.request().method() === "POST");
    await page.getByRole("button", { name: "Undo for Pena Park trail" }).click();
    expect((await undone).status()).toBe(200);
    await expect(page.getByRole("button", { name: /The old convent/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "We went to Pena Park trail" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Into the hills");
    // Stored, not only on this screen: the second traveler's page, read again.
    await blair.page.reload();
    await expect(blair.page.getByRole("heading", { level: 1 })).toHaveText("Into the hills");
    await expect(blair.page.getByRole("button", { name: "We went to Pena Park trail" })).toBeVisible();
    await expect(blair.page.getByRole("button", { name: /The old convent/ })).toHaveCount(0);

    // The other ways in: a stop's own sheet, the list of places, and Edit plan's list of days with the short form behind it.
    await page.getByRole("button", { name: /11:30.*Drop the bags/ }).click();
    await page.getByRole("dialog").getByRole("button", { name: /^Edit / }).first().click();
    await expect(form.getByLabel("Starts")).toHaveValue("11:30");
    await form.getByRole("button", { name: "Cancel" }).click();
    await page.goto(`/itinerary/${YESTERDAY}?edit=1`);
    await page.getByRole("button", { name: "Add a stop" }).click();
    await page.getByRole("button", { name: "Pick from our list" }).click();
    await expect(page.getByRole("dialog").getByRole("option").first()).toBeVisible();

    // The day's history tells a new name from a new kind: a new name says Renamed, a new kind alone Changed.
    const kind = { id: `se-${Date.now().toString(36)}kind`, date: YESTERDAY, action: "rename", stop_key: `${YESTERDAY}~si-pena-trail`, title: "Pena Park trail", same_name: true, kind: "sight" };
    const changed = await api.post("/api/stops/changes", { headers: ALEX, data: { edits: [kind] } });
    expect(changed.status(), await changed.text()).toBeLessThan(300);
    await page.goto(`/itinerary/${YESTERDAY}?edit=1`);
    await page.getByRole("button", { name: "History", exact: true }).click();
    const history = page.getByRole("dialog").filter({ hasText: "Renamed a stop to Drop the bags" });
    await expect(history.getByText("Changed Pena Park trail", { exact: true })).toBeVisible();

    // A stop of their own: what it is, and a photo, which its card shows the second traveler too.
    await page.goto(`/itinerary/${YESTERDAY}?edit=1`);
    await page.getByRole("button", { name: "Add a stop" }).click();
    const own = page.getByRole("dialog", { name: "Add a stop" });
    await own.getByLabel("What").fill("Potluck at the pier");
    await own.getByText("Event", { exact: true }).click();
    await own.getByLabel("Add a photo").setInputFiles({ name: "pier.png", mimeType: "image/png", buffer: await sharp({ create: { width: 240, height: 160, channels: 3, background: { r: 200, g: 120, b: 40 } } }).png().toBuffer() });
    await own.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByText("Photo added")).toBeVisible();
    await blair.page.reload();
    const pier = blair.page.getByRole("button", { name: /Potluck at the pier/ }).locator("img");
    await expect(pier).toHaveAttribute("src", /^\/api\/img\/[0-9a-f]{12}-t\.webp$/);
    await pier.scrollIntoViewIfNeeded();
    await expect.poll(() => pier.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
    await page.goto("/plan/edit/days");
    await expect(page.getByRole("link", { name: /Drive to Sintra/ }).first()).toHaveAttribute("href", `/itinerary/${YESTERDAY}`);
    await page.getByRole("link", { name: /^Details: Drive to Sintra/ }).click();
    await expect(page.getByRole("link", { name: "Open the day" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Stops" })).toHaveCount(0);
  } finally {
    const { stop_edits = [] } = (await (await api.get("/api/state", { headers: ALEX })).json()) as { stop_edits?: { id: string; action: string; title?: string }[] };
    for (const e of stop_edits) if (e.action === "add" && e.title === "Potluck at the pier") await api.delete(`/api/plan/images/${e.id}`, { headers: ALEX }).catch(() => undefined);
    await putBack(alex.context).catch(() => undefined);
    await api.put("/api/group-rules", { headers: ALEX, data: { stop_edits: rule } }).catch(() => undefined);
    await setSwitches(alex.context, port, false).catch(() => undefined);
    await alex.context.close();
    await blair.context.close();
  }
});
