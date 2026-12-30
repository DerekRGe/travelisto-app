import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { type BrowserContext, expect as baseExpect, type Locator, type Page, test } from "@playwright/test";
import { FIXTURE_ROOT } from "../scripts/content-root";
import { readPlanFolder } from "../scripts/plan-folder";
import { freePlanTrip, takePlanTrip, type PlanTripHandle } from "./plan-trip-lock";

/**
 * The edit screens (roadmap 3.3), on the second trip (`localhost`) like plan-publish.spec.ts: a traveler edits the plan in the app,
 * sees the change count, and after a publish the published pages show it. The journeys share one trip's draft, so they run one
 * after another.
 *
 * With EVIDENCE=1 each journey also saves its screens to app/test-results/evidence/3.3/ (phone and desktop, light and dark).
 */
const ALEX = { "x-dev-user": "alex@example.com" };
// The first visit to each screen makes the dev server compile it, and the suite runs several browsers at once: a longer wait than the default 5 s.
const expect = baseExpect.configure({ timeout: 20_000 });
const EVIDENCE = resolve(import.meta.dirname, "../test-results/evidence/3.3");

test.describe.configure({ mode: "serial" });

const source = () => {
  const s = readPlanFolder(FIXTURE_ROOT);
  // One shortlisted restaurant to reject.
  const cafe = s.items.restaurants.rows.find((r) => r.id === "lx-miradouro-cafe");
  if (cafe) Object.assign(cafe, { status: "shortlisted", decided_on: "", reason: "" });
  return s;
};

async function signedIn(browser: import("@playwright/test").Browser, baseURL: string, who: string, project: Record<string, unknown>) {
  const other = `http://localhost:${new URL(baseURL).port}`;
  const context = await browser.newContext({ ...project, baseURL: other });
  await context.addCookies([{ name: "dev_user", value: who, url: other }]);
  return context;
}

/** The plan as the fixture has it, published: nothing waiting, so the bar says what the next edit did. */
async function reseed(context: BrowserContext) {
  expect((await context.request.put("/api/plan/source", { headers: ALEX, data: source() })).status()).toBe(200);
  const published = await context.request.post("/api/plan/publish", { headers: ALEX, data: { summary: "fixture" } });
  expect(published.status(), await published.text()).toBe(200);
}

/** Save the screen at phone and desktop width, light and dark, when asked for. `focus`: what to bring into view first (the top of the page when left out). */
async function shoot(page: Page, name: string, focus?: Locator) {
  if (!process.env.EVIDENCE) return;
  mkdirSync(EVIDENCE, { recursive: true });
  const original = page.viewportSize();
  for (const [label, size] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 900 }]] as const) {
    await page.setViewportSize(size);
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      if (focus) await focus.scrollIntoViewIfNeeded();
      else await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(200);
      await page.screenshot({ path: resolve(EVIDENCE, `${name}-${label}-${scheme}.png`) });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  if (original) await page.setViewportSize(original);
}

// The second trip's plan is changed by this file and by plan-publish.spec.ts: one at a time (e2e/plan-trip-lock.ts).
let planTrip: PlanTripHandle | undefined;
test.beforeAll(async ({}, testInfo) => {
  testInfo.setTimeout(330_000);
  planTrip = await takePlanTrip();
});
test.afterAll(() => {
  freePlanTrip(planTrip);
});

test.beforeEach(() => {
  test.setTimeout(90_000);
});

test("a traveler renames a restaurant, sees one change not published, publishes, and the Food page shows it", { tag: "@core" }, async ({ browser, baseURL }, testInfo) => {
  const context = await signedIn(browser, baseURL!, "blair@example.com", testInfo.project.use);
  try {
    await reseed(context);
    const row = readPlanFolder(FIXTURE_ROOT).items.restaurants.rows[0];
    const renamed = `${row.name_en} (renamed ${Date.now()})`;
    const page = await context.newPage();
    await page.goto("/food");
    // The first page the dev server compiles for this run can take a while.
    await expect(page.locator(`main article[id="${row.id}"]`)).toContainText(row.name_en, { timeout: 30_000 });

    // The list of restaurants, then the form.
    await page.goto("/plan/edit/restaurants");
    await expect(page.getByText("No changes waiting to be published")).toBeVisible();
    await shoot(page, "list");
    await page.getByRole("link", { name: new RegExp(row.name_en) }).click();
    await expect(page.getByRole("form", { name: row.name_en })).toBeVisible();
    await shoot(page, "form");
    await page.getByRole("textbox", { name: "Name", exact: true }).fill(renamed);
    await page.getByRole("button", { name: "Save" }).click();

    // Saved in the draft, not published: the bar counts it, and readers still have the old name.
    await expect(page.getByText("1 change not published")).toBeVisible();
    await expect(page.getByRole("link", { name: new RegExp(renamed.replace(/[()]/g, "\\$&")) })).toBeVisible();

    await page.getByRole("button", { name: "Publish" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel(/What changed/).fill("Renamed one place");
    await dialog.getByRole("button", { name: "Publish" }).click();
    await expect(page.getByText(/^Published as version \d+/)).toBeVisible();
    await expect(page.getByText("No changes waiting to be published")).toBeVisible();

    // The Food page, reached inside the app, with no reload: the published plan was read again.
    // Food is on the Explore page its sidebar heading opens, not a sidebar row of its own (roadmap D.10).
    await page.getByRole("link", { name: "Explore", exact: true }).first().click();
    await page.getByRole("main").getByRole("link", { name: /^Food/ }).click();
    await expect(page.locator(`main article[id="${row.id}"]`)).toContainText(renamed);
  } finally {
    await context.close();
  }
});

test("rejecting a shortlisted restaurant needs a reason, and the row stays in the plan as not going", { tag: "@core" }, async ({ browser, baseURL }, testInfo) => {
  const context = await signedIn(browser, baseURL!, "blair@example.com", testInfo.project.use);
  try {
    await reseed(context);
    const page = await context.newPage();
    await page.goto("/plan/edit/restaurants/lx-miradouro-cafe");
    await expect(page.getByRole("form", { name: "Miradouro Cafe" })).toBeVisible();
    // A rejected option is never deleted: there is no Delete on a row with a status.
    await expect(page.getByRole("button", { name: "Delete" })).toHaveCount(0);

    await page.getByRole("button", { name: "Reject" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Reject" }).click();
    await expect(dialog.getByText("Say why: a rejected option keeps its reason.")).toBeVisible();
    await dialog.getByLabel("Reason").fill("Closed on the days we are there");
    await dialog.getByRole("button", { name: "Reject" }).click();

    await expect(page.getByText("1 change not published")).toBeVisible();
    await expect(page.getByRole("link", { name: /Miradouro Cafe/ })).toContainText("Not going");
    const draft = await (await context.request.get("/api/plan/draft")).json();
    const stored = draft.source.items.restaurants.rows.find((r: Record<string, string>) => r.id === "lx-miradouro-cafe");
    expect(stored).toMatchObject({ status: "rejected", reason: "Closed on the days we are there" });
    expect(stored.decided_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  } finally {
    await context.close();
  }
});

test("add a stop to a day and move it, a check names the planted problem, fix it, publish, and the Day page shows the stop", { tag: "@core" }, async ({ browser, baseURL }, testInfo) => {
  const context = await signedIn(browser, baseURL!, "blair@example.com", testInfo.project.use);
  try {
    await reseed(context);
    // A stop that points at something that is not in the plan: the plan's own checks will say so.
    const day = (await (await context.request.get("/api/plan/draft")).json()).source.days.find((d: { name: string }) => d.name === "2027-02-10.md");
    const planted = await context.request.put("/api/plan/days/2027-02-10", { headers: ALEX, data: { data: { ...day.data, stops: [...day.data.stops, { title: "Ghost stop", time: "17:00", ref: "zzz-ghost" }] }, body: day.body } });
    expect(planted.status(), await planted.text()).toBe(200);

    const page = await context.newPage();
    await page.goto("/plan/edit/days/2027-02-10");
    await expect(page.getByRole("heading", { name: "Stops" })).toBeVisible();
    await page.getByRole("button", { name: "Add a stop" }).click();
    // The day has four stops (three of its own and the planted one): the new one is the fifth.
    const added = page.getByRole("listitem", { name: /^Stop 5/ });
    await added.getByRole("textbox", { name: "Title", exact: true }).fill("Ferry ride");
    await added.getByRole("textbox", { name: "Time", exact: true }).fill("16:00");
    await shoot(page, "day-stops", added);
    // On a phone the form fits the screen: nothing sticks out to the side.
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => [...document.querySelectorAll("main .field")].every((el) => el.getBoundingClientRect().right <= window.innerWidth))).toBe(true);
    await page.setViewportSize({ width: 1280, height: 720 });
    // It is the last stop; move it up one place by button.
    await page.getByRole("button", { name: "Move Ferry ride up" }).click();
    const order = () => page.locator("ol > li[aria-label^='Stop']").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
    await expect.poll(order).toEqual(expect.arrayContaining(["Stop 4: Ferry ride", "Stop 5: Ghost stop"]));
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page).toHaveURL(/\/plan\/edit\/days$/);
    await expect(page.getByText("2 changes not published")).toBeVisible();

    // Check: the problem is said in words, with a link to the day.
    await page.getByRole("button", { name: "Check" }).click();
    const report = page.getByRole("region", { name: "Check result" });
    await expect(report).toContainText("The stop “Ghost stop” points at “zzz-ghost”, which is not in the plan.");
    await shoot(page, "check", report);
    await report.getByRole("link", { name: /Open/ }).click();
    await expect(page.getByRole("heading", { name: "Stops" })).toBeVisible();

    // Fix it: take the stop away, save, check again, publish.
    await page.getByRole("button", { name: "Remove Ghost stop" }).click();
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page).toHaveURL(/\/plan\/edit\/days$/);
    await expect(page.getByText("3 changes not published")).toBeVisible();
    await page.getByRole("button", { name: "Check" }).click();
    await expect(page.getByRole("region", { name: "Check result" })).toContainText("No problems found");
    await page.getByRole("button", { name: "Publish" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Publish" }).click();
    await expect(page.getByText(/^Published as version \d+/)).toBeVisible();

    await page.goto("/itinerary/2027-02-10");
    await expect(page.getByText("Ferry ride").first()).toBeVisible();
    await expect(page.getByText("Ghost stop")).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("an edit made with the network off is saved on the phone, and reaches the draft when it is back", async ({ browser, baseURL }, testInfo) => {
  const context = await signedIn(browser, baseURL!, "blair@example.com", testInfo.project.use);
  try {
    await reseed(context);
    const row = readPlanFolder(FIXTURE_ROOT).items.restaurants.rows[0];
    const renamed = `${row.name_en} (offline ${Date.now()})`;
    const page = await context.newPage();
    await page.goto(`/plan/edit/restaurants/${row.id}`);
    await expect(page.getByRole("form", { name: row.name_en })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("No changes waiting to be published")).toBeVisible();

    await context.setOffline(true);
    await page.getByRole("textbox", { name: "Name", exact: true }).fill(renamed);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Saved on this phone. It sends when you're back online.")).toBeVisible();
    // Back online: the queue sends it, and the bar counts it.
    await context.setOffline(false);
    await expect(page.getByText("1 change not published")).toBeVisible();
    await expect
      .poll(async () => {
        const draft = await (await context.request.get("/api/plan/draft")).json();
        return draft.source.items.restaurants.rows.find((r: Record<string, string>) => r.id === row.id)?.name_en;
      })
      .toBe(renamed);
  } finally {
    await context.close();
  }
});

test("two edits to one row made with the network off both reach the draft when it is back (H.9)", { tag: "@core" }, async ({ browser, baseURL }, testInfo) => {
  const context = await signedIn(browser, baseURL!, "blair@example.com", testInfo.project.use);
  try {
    await reseed(context);
    const row = readPlanFolder(FIXTURE_ROOT).items.restaurants.rows[0];
    const renamed = `${row.name_en} (offline ${Date.now()})`;
    const cuisine = `Offline cuisine ${Date.now()}`;
    const page = await context.newPage();
    await page.goto(`/plan/edit/restaurants/${row.id}`);
    await expect(page.getByRole("form", { name: row.name_en })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("No changes waiting to be published")).toBeVisible();

    await context.setOffline(true);
    // The first edit: saved on the phone, and the list shows it.
    await page.getByRole("textbox", { name: "Name", exact: true }).fill(renamed);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Saved on this phone. It sends when you're back online.").first()).toBeVisible();
    await expect(page).toHaveURL(/\/plan\/edit\/restaurants$/);
    // Reopened: the form holds the first edit; the second changes another field of the same row.
    await page.getByRole("link", { name: new RegExp(renamed.replace(/[()]/g, "\\$&")) }).click();
    await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(renamed);
    await page.getByRole("textbox", { name: /^Cuisine/ }).fill(cuisine);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page).toHaveURL(/\/plan\/edit\/restaurants$/);

    // Back online: both are sent, the second after the first, and the draft holds both.
    await context.setOffline(false);
    await expect
      .poll(
        async () => {
          const draft = await (await context.request.get("/api/plan/draft")).json();
          const stored = draft.source.items.restaurants.rows.find((r: Record<string, string>) => r.id === row.id);
          return [stored?.name_en, stored?.cuisine];
        },
        { timeout: 30_000 },
      )
      .toEqual([renamed, cuisine]);
    await expect(page.getByText("2 changes not published")).toBeVisible();
    await expect(page.getByText(/couldn't be sent/)).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("a day's text can be previewed as the page will show it, and nothing is saved by looking", async ({ browser, baseURL }, testInfo) => {
  const context = await signedIn(browser, baseURL!, "blair@example.com", testInfo.project.use);
  try {
    await reseed(context);
    const page = await context.newPage();
    const problems: string[] = [];
    page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
    await page.goto("/plan/edit/days/2027-02-10");
    await expect(page.getByRole("heading", { name: "Stops" })).toBeVisible({ timeout: 30_000 });
    await page.locator("summary", { hasText: /^More$/ }).click();
    const body = page.getByRole("textbox", { name: "The day in words" });
    await body.fill("## A heading\n\nSome **bold** words and a [link](https://example.com).\n\n<script>alert(1)</script>");
    await page.getByRole("button", { name: "Preview" }).click();
    const preview = page.getByRole("region", { name: "Preview of the text" });
    await expect(preview.getByRole("heading", { name: "A heading" })).toBeVisible();
    await expect(preview.locator("strong")).toHaveText("bold");
    await expect(preview.getByRole("link", { name: "link" })).toHaveAttribute("target", "_blank");
    await expect(preview.locator("script")).toHaveCount(0);
    await body.fill("## Another heading");
    await expect(preview.getByRole("heading", { name: "Another heading" })).toBeVisible();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(preview).toHaveCount(0);
    expect(problems.filter((p) => /Content Security Policy|Refused to/i.test(p))).toEqual([]);
    await expect(page.getByText("No changes waiting to be published")).toBeVisible();
  } finally {
    await context.close();
  }
});

test("two people save the same row: the second sees both values and the panel, and choosing theirs leaves the draft as it is", async ({ browser, baseURL }, testInfo) => {
  const first = await signedIn(browser, baseURL!, "blair@example.com", testInfo.project.use);
  const second = await signedIn(browser, baseURL!, "alex@example.com", testInfo.project.use);
  try {
    await reseed(first);
    const row = readPlanFolder(FIXTURE_ROOT).items.restaurants.rows[0];
    const theirs = `${row.name_en} (first ${Date.now()})`;
    const mine = `${row.name_en} (second ${Date.now()})`;
    const a = await first.newPage();
    const b = await second.newPage();
    for (const page of [a, b]) {
      await page.goto(`/plan/edit/restaurants/${row.id}`);
      await expect(page.getByRole("form", { name: row.name_en })).toBeVisible({ timeout: 30_000 });
    }

    await a.getByRole("textbox", { name: "Name", exact: true }).fill(theirs);
    await a.getByRole("button", { name: "Save" }).click();
    await expect(a.getByText("1 change not published")).toBeVisible();

    await b.getByRole("textbox", { name: "Name", exact: true }).fill(mine);
    await b.getByRole("button", { name: "Save" }).click();
    const panel = b.getByRole("alert", { name: "Someone else changed this" });
    await expect(panel).toBeVisible();
    await expect(panel).toContainText(theirs);
    await expect(panel).toContainText(mine);

    await panel.getByRole("button", { name: "Use theirs and start again" }).click();
    await expect(panel).toHaveCount(0);
    await expect(b.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(theirs);
    const draft = await (await first.request.get("/api/plan/draft")).json();
    expect(draft.source.items.restaurants.rows.find((r: Record<string, string>) => r.id === row.id).name_en).toBe(theirs);
  } finally {
    await first.close();
    await second.close();
  }
});

test("a follower sees no editor link and gets the not-allowed page at the editor's address", async ({ browser, baseURL }, testInfo) => {
  const owner = await signedIn(browser, baseURL!, "alex@example.com", testInfo.project.use);
  const context = await signedIn(browser, baseURL!, "mum@example.com", testInfo.project.use);
  try {
    await reseed(owner);
    const page = await context.newPage();
    await page.goto("/itinerary");
    await expect(page.locator("main h1").first()).toBeVisible();
    await expect(page.getByRole("link", { name: /Edit plan/ })).toHaveCount(0);
    await page.goto("/plan/edit");
    await expect(page.getByText("Just for the travelers")).toBeVisible();
    await expect(page.getByRole("button", { name: "Publish" })).toHaveCount(0);
    expect((await context.request.get("/api/plan/draft")).status()).toBe(403);
  } finally {
    await context.close();
    await owner.close();
  }
});
