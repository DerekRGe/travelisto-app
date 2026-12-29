import { expect, test } from "@playwright/test";

/**
 * Two trips, one deployed engine (roadmap 1.6): the suite's server answers two trips, the fixture trip at 127.0.0.1 and
 * a second one at `localhost` (scripts/trip-seed.ts, seedTestTripsSql), each with its own database. An idea added in one
 * trip's app is not in the other's, and each shows its own name. Both addresses resolve to this machine in every browser.
 */
const ALEX = { "x-dev-user": "alex@example.com" };

test("an idea added in one trip is not in the other trip, and each shows its own name", { tag: "@core" }, async ({ page, context, browser, baseURL }) => {
  const title = `Isolation idea ${test.info().project.name} ${Date.now()}`;
  const other = `http://localhost:${new URL(baseURL!).port}`;

  // Trip A (the fixture trip): planning, when the Add sheet offers ideas.
  await context.addCookies([{ name: "dev_user", value: "alex@example.com", url: baseURL! }]);
  await page.clock.setFixedTime(new Date("2026-12-02T23:00:00Z"));
  await page.goto("/");
  await expect(page.locator("main h1").first()).toBeVisible();
  await page.getByRole("button", { name: "Add to the trip" }).locator("visible=true").click();
  await page.getByRole("dialog", { name: "Add" }).getByRole("button", { name: /Link or idea/ }).click();
  const composer = page.getByRole("dialog", { name: "Add an idea" });
  await composer.getByLabel("Paste a link or describe an idea").fill(title);
  await composer.getByRole("button", { name: "Add", exact: true }).click();
  await expect(composer).toBeHidden();
  await page.goto("/backlog");
  await expect(page.getByText(title)).toBeVisible();
  await expect(page).toHaveTitle(/Portugal 2027/); // A: its own short name
  const nameOfA = await page.title();

  // Trip B, in its own browser context (its own cookies and storage, as another address would have anyway).
  const second = await browser.newContext({ ...test.info().project.use, baseURL: other });
  try {
    await second.addCookies([{ name: "dev_user", value: "alex@example.com", url: other }]);
    const b = await second.newPage();
    await b.clock.setFixedTime(new Date("2026-12-02T23:00:00Z"));
    await b.goto("/backlog");
    await expect(b.locator("main h1").first()).toBeVisible();
    await expect(b).toHaveTitle(/Second Trip/); // B's name, from its own settings
    expect(await b.title()).not.toBe(nameOfA);
    await expect(b.getByText(title)).toHaveCount(0); // A's idea is not here
    const state = await (await b.request.get("/api/state", { headers: ALEX })).json();
    expect(state.backlog).toEqual([]);
  } finally {
    await second.close();
  }

  // Clean up in A.
  const made = ((await (await page.request.get("/api/state", { headers: ALEX })).json()).backlog as { id: string; title: string }[]).find((x) => x.title === title);
  expect((await page.request.delete(`/api/backlog/${made!.id}`, { headers: ALEX })).status()).toBe(200);
});

/**
 * A way back from everywhere (roadmap U.3), by Back links alone: from a trip page up to its hub and out to every trip on the portal
 * (Travelisto, at its own address `portal.localhost`, given by the engine's settings), back into the trip from its card, and in the
 * portal from the catalogue up to Admin and up to the trips page. On a wide screen as on a phone: Back is not a phone-only link now.
 */
test("a way back from everywhere: a trip page to the portal and back, the catalogue to Admin to the trips page", { tag: "@layout" }, async ({ page, baseURL, isMobile }) => {
  const port = new URL(baseURL!).port;
  // A trip day. A phone's tabs end in More, the index that leads to every other page and the way out; Bookings is listed on Trip,
  // and Trip on More. A laptop has no More (Back names a page its sidebar shows, roadmap D.10), and the way out sits at the top
  // of the sidebar.
  await page.clock.setFixedTime(new Date("2027-02-11T22:00:00Z"));
  await page.goto("/bookings");
  const main = page.locator("main");
  await expect(main.getByRole("heading", { level: 1 }).first()).toBeVisible();
  if (isMobile) {
    await main.getByRole("link", { name: "Trip", exact: true }).click();
    await expect(page).toHaveURL(/\/trip$/);
    await main.getByRole("link", { name: "More", exact: true }).click();
    await expect(page).toHaveURL(/\/more$/);
    await main.getByRole("link", { name: "All trips" }).click();
  } else {
    await expect(main.getByRole("link", { name: "More", exact: true })).toHaveCount(0);
    await page.locator("aside").getByRole("link", { name: "All trips" }).click();
  }

  // The portal, at its own address.
  await expect(page).toHaveURL(`http://portal.localhost:${port}/`);
  await expect(page.getByRole("heading", { name: "Your trips", level: 1 })).toBeVisible({ timeout: 20_000 });
  // And back into the trip, from its card.
  await page.locator(`main a[href="http://127.0.0.1:${port}/"]`).first().click();
  await expect(page).toHaveURL(`http://127.0.0.1:${port}/`);
  await expect(page.locator("main h1").first()).toBeVisible();

  // In the portal: the catalogue (opened from Admin, as the portal's own pages are), then up by Back links.
  await page.goto(`http://portal.localhost:${port}/admin`);
  await page.locator("main").getByRole("link", { name: "Place catalogue" }).click({ timeout: 20_000 });
  await expect(page).toHaveURL(`http://portal.localhost:${port}/admin/catalogue`);
  await expect(page.locator("main h1")).toBeVisible();
  await page.locator("main").getByRole("link", { name: "Admin", exact: true }).click();
  await expect(page).toHaveURL(`http://portal.localhost:${port}/admin`);
  await expect(page.getByRole("heading", { name: "Admin", level: 1 })).toBeVisible();
  // The admin section (roadmap U.5): Trips, a trip's own page with its settings, then Back up to Trips and Admin.
  await page.locator("main nav").getByRole("link", { name: /^Trips/ }).click();
  await expect(page).toHaveURL(`http://portal.localhost:${port}/admin/trips`);
  await page.locator('main li[data-trip="local-1"] a').click();
  await expect(page).toHaveURL(`http://portal.localhost:${port}/admin/trips/local-1`);
  await expect(page.getByRole("button", { name: "Save settings" })).toBeDisabled();
  await expect(page.getByRole("heading", { name: "After the trip" })).toBeVisible();
  await page.locator("main").getByRole("link", { name: "Trips", exact: true }).click();
  await expect(page).toHaveURL(`http://portal.localhost:${port}/admin/trips`);
  await page.locator("main").getByRole("link", { name: "Admin", exact: true }).click();
  await expect(page).toHaveURL(`http://portal.localhost:${port}/admin`);
  await page.locator("main").getByRole("link", { name: "Your trips", exact: true }).click();
  await expect(page).toHaveURL(`http://portal.localhost:${port}/`);
  await expect(page.getByRole("heading", { name: "Your trips", level: 1 })).toBeVisible();
});
