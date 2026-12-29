import { expect, test, type Page } from "@playwright/test";
import { describeFindings, expectAccessible, expectNoStaleAllowances, scan } from "./a11y";
import { pageReady, unevenCards } from "./overflow";

/**
 * The accessibility scan (roadmap O.16e) on the pages a person uses most, with axe-core (e2e/a11y.ts): the portal's sign-in and trip
 * list, a trip's Home, a day, the itinerary, Spend, Budget, Bookings, Settings and an open item sheet. Both widths (the phone and the
 * laptop project), each in the light and the dark theme. One journey, so a change that breaks a page's labels, names or contrast fails a
 * pull request's core run. What a finding means and how to fix it is in the failure text; a finding that cannot be fixed now is
 * allowed by name in e2e/a11y.ts, with its reason.
 */
const ON_TRIP = "2027-02-11T22:00:00Z";
const PORTAL = "portal.localhost";

const as = (page: Page, url: string, email: string) => page.context().addCookies([{ name: "dev_user", value: email, url }]);

test("the scan fails, and says what to fix, on a picture with no alt text and a button with no name", async ({ page }) => {
  await page.setContent(`<!doctype html><html lang="en"><head><title>Planted</title></head><body><main><h1>Planted</h1>
    <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><button class="planted-button"></button></main></body></html>`);
  const findings = await scan(page, []);
  expect(findings.map((f) => f.rule).sort()).toEqual(["button-name", "image-alt"]);
  const message = describeFindings("a planted page", findings);
  expect(message).toContain("2 accessibility problem(s) on a planted page");
  expect(message).toContain("image-alt (critical): Images must have alternative text");
  expect(message).toContain("button-name (critical): Buttons must have discernible text");
  expect(message).toContain("- button\n");
  expect(message).toContain("- img\n");
  // An allowance for one of them hides that one only, and is then counted as used.
  const rest = await scan(page, [{ rule: "button-name", match: "button", reason: "planted" }]);
  expect(rest.map((f) => f.rule)).toEqual(["image-alt"]);
});

test("axe finds nothing to fix on the main pages, light and dark", { tag: ["@core", "@layout"] }, async ({ page, baseURL }) => {
  test.setTimeout(240_000);
  await page.clock.setFixedTime(new Date(ON_TRIP));
  const portal = `http://${PORTAL}:${new URL(baseURL!).port}`;

  /** Each page is scanned in both themes: `reach` gets there, the scan follows. */
  const scanBoth = async (name: string, reach: () => Promise<void>) => {
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await reach();
      await expectAccessible(page, `${name} (${scheme}, ${page.viewportSize()?.width}px)`);
      // Cards side by side are one height (DESIGN.md): checked here too, since this walk is the one that opens the portal.
      expect.soft(await unevenCards(page), `${name}: cards side by side must be one height (e2e/overflow.ts unevenCards says how)`).toEqual([]);
    }
  };
  /** `ready`: something the page must show before it is scanned, so an empty state cannot stand in for the real page. */
  const trip = (name: string, path: string, ready?: () => Promise<void>) =>
    scanBoth(name, async () => {
      await page.goto(path);
      await expect(page.getByRole("main")).toBeVisible();
      await ready?.();
      await pageReady(page);
    });

  // The portal: the sign-in page (an account the app does not know), then the trip list.
  await as(page, portal, "nobody@example.com");
  await scanBoth("portal sign-in", async () => {
    await page.goto(portal);
    await expect(page.getByRole("button", { name: "Send code" })).toBeVisible();
  });
  await as(page, portal, "alex@example.com");
  await scanBoth("portal trip list", async () => {
    await page.goto(portal);
    await expect(page.getByRole("heading", { name: "Your trips", level: 1 })).toBeVisible();
    await pageReady(page);
  });

  // The admin page's section cards (Trips, People, ...) sit two to a row: held to one height like every card row (DESIGN.md).
  await page.goto(`${portal}/admin`);
  await expect(page.getByRole("link", { name: /Trips/ }).first()).toBeVisible();
  await pageReady(page);
  expect.soft(await unevenCards(page), "portal admin: cards side by side must be one height (e2e/overflow.ts unevenCards says how)").toEqual([]);

  await as(page, baseURL!, "alex@example.com");
  await trip("trip Home", "/");
  // On a laptop the itinerary draws its map beside the list: wait for a pin with its name placed beside it (MapView's layoutLabels runs
  // once the map and the look's fonts have settled), so the scan never runs before then (the pin allowance in e2e/a11y.ts would read as stale).
  await trip("itinerary", "/itinerary", async () => {
    if ((page.viewportSize()?.width ?? 0) >= 1024) await expect(page.locator(".map-marker.has-label").first()).toBeVisible();
  });
  // A day of the fixture trip (2027-02-09 to 14) with stops, so the scan reads its timeline, not the "not a trip day" state.
  await trip("a day", "/itinerary/2027-02-10", () => expect(page.locator("[data-stop-key]").first()).toBeVisible());
  await trip("Spend", "/spend");
  await trip("Budget", "/budget");
  await trip("Bookings", "/bookings");
  await trip("Settings", "/settings");

  // An open item sheet: the page behind it is inert while the dialog is open, so axe reads the dialog.
  await scanBoth("an item sheet", async () => {
    await page.goto("/food");
    const card = page.locator("main article button").first();
    await expect(card).toBeVisible();
    await card.evaluate((el) => (el as HTMLElement).click());
    await expect(page.locator("dialog[open]")).toBeVisible();
  });

  expectNoStaleAllowances(page);
});
