import { expect, test, type Page } from "@playwright/test";

/**
 * Finding your way round a trip after the navigation review (docs/evidence/navigation/README.md): the journeys it asked to be
 * proven, on a phone and a laptop, against the sandbox's made-up trip (16 to 14 February 2027). The rules behind them
 * (which tabs and rows, who is offered what, where Back goes) are unit tests: app/nav.test.ts, app/Shell.frame.test.tsx,
 * components/SearchPalette.test.tsx. Submitting a trip idea from Add is e2e/capture.spec.ts; leaving the family preview from
 * Settings is e2e/view-as-family.spec.ts. Nothing here sends feedback: the form is opened and closed.
 */
const PLANNING = "2026-12-02T22:00:00Z";
const ON_TRIP = "2027-02-11T22:00:00Z";
const AFTER = "2027-02-17T22:00:00Z";

const as = (page: Page, baseURL: string, email: string) => page.context().addCookies([{ name: "dev_user", value: email, url: baseURL }]);
const h1 = (page: Page, name: string | RegExp) => page.getByRole("main").getByRole("heading", { level: 1, name });
const tabs = (page: Page) => page.getByRole("navigation", { name: "Sections" });
const sidebar = (page: Page) => page.getByRole("navigation", { name: "Main" });
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), "the page is no wider than the window").toBeLessThanOrEqual(0);

test("find Bookings and Hotels as a traveler: More and the hubs on a phone, rows on a laptop, the hub lit on its pages", { tag: ["@core", "@layout"] }, async ({ page, baseURL, isMobile }) => {
  await as(page, baseURL!, "blair@example.com");
  await page.clock.setFixedTime(new Date(PLANNING));
  await page.goto("/");
  const main = page.getByRole("main");
  if (isMobile) {
    // Home first, Days second, More last; the two in the middle are the phase's.
    await expect(tabs(page).getByRole("link")).toHaveText(["Home", "Days", "Explore", "Prepare", "More"]);
    await tabs(page).getByRole("link", { name: "More" }).click();
    await expect(h1(page, "More")).toBeVisible();
    // A short index: Bookings, Documents, the hubs, then Settings, Help, Feedback and All trips. Not every page of the app.
    await expect(main.getByRole("listitem")).toHaveCount(8);
    await main.getByRole("link", { name: /^Bookings/ }).click();
    await expect(h1(page, "Bookings")).toBeVisible();
    await expect(tabs(page).getByRole("link", { name: "More" })).toHaveAttribute("aria-current", "page");
    // Back climbs the same way: Bookings is listed on Trip, Trip on More.
    await main.getByRole("link", { name: "Trip", exact: true }).click();
    await expect(page).toHaveURL(/\/trip$/);
    await expect(main.getByRole("heading", { level: 2, name: "Together" })).toBeVisible();
    await main.getByRole("link", { name: "More", exact: true }).click();
    await expect(page).toHaveURL(/\/more$/);
    // Hotels: the Explore tab, then its row. Explore stays lit on the list under it.
    await tabs(page).getByRole("link", { name: "Explore" }).click();
    await main.getByRole("link", { name: /^Hotels/ }).click();
    await expect(h1(page, "Hotels")).toBeVisible();
    await expect(tabs(page).getByRole("link", { name: "Explore" })).toHaveAttribute("aria-current", "page");
  } else {
    await expect(sidebar(page).getByRole("link")).toHaveText(["Home", "Days", "Documents", "Prepare", "Bookings", "Trip", "Explore"]);
    await sidebar(page).getByRole("link", { name: "Bookings" }).click();
    await expect(h1(page, "Bookings")).toBeVisible();
    await expect(sidebar(page).getByRole("link", { name: "Bookings" })).toHaveAttribute("aria-current", "page");
    await sidebar(page).getByRole("link", { name: "Explore" }).click();
    await expect(page).toHaveURL(/\/explore$/);
    await main.getByRole("link", { name: /^Hotels/ }).click();
    await expect(h1(page, "Hotels")).toBeVisible();
    await expect(sidebar(page).getByRole("link", { name: "Explore" })).toHaveAttribute("aria-current", "true");
    await expect(main.getByRole("link", { name: "Explore", exact: true })).toBeVisible(); // Back
    // One Trip, with Together inside it; the old Together address lands on that part.
    await page.goto("/collaborate");
    await expect(page).toHaveURL(/\/trip#together$/);
    await expect(main.getByRole("heading", { level: 2, name: "Together" })).toBeInViewport();
    await expect(sidebar(page).getByRole("link", { name: "Trip" })).toHaveAttribute("aria-current", "page");
  }
  await noOverflow(page);
});

test("a follower searching for a stay is taken to its day, and is never offered the travelers' Hotels page", { tag: ["@core", "@layout"] }, async ({ page, baseURL, isMobile }) => {
  await as(page, baseURL!, "mum@example.com");
  await page.clock.setFixedTime(new Date(ON_TRIP));
  await page.goto("/");
  await expect(page.locator("main h1")).toBeVisible();
  if (isMobile) await expect(tabs(page).getByRole("link")).toHaveText(["Now", "Days", "Journal", "Map"]);
  else await expect(sidebar(page).getByRole("link")).toHaveText(["Now", "Days", "Journal", "Map"]);
  await page.getByRole("button", { name: "Search" }).locator("visible=true").first().click();
  const box = page.getByRole("combobox");
  const results = page.getByRole("listbox", { name: "Search results" });
  await box.fill("hotels");
  await expect(results.getByRole("option", { name: /^Journal/ })).toBeVisible();
  for (const closed of [/^Hotels/, /^Bookings/, /^Explore/, /^Trip$/]) await expect(results.getByRole("option", { name: closed })).toHaveCount(0);
  // The stay itself, by name: the day they sleep there, a page a follower has.
  await box.fill("Casa Rio Alfama");
  await results.getByRole("option", { name: /Casa Rio Alfama/ }).first().click();
  await expect(page).toHaveURL(/\/itinerary\/2027-02-(09|1[0-4])/);
  await expect(page.getByText("Just for the travelers")).toHaveCount(0);
  await expect(page.locator("main h1")).toBeVisible();
});

test("a follower after the trip: the Keepsake is the fifth tab, after the Map, and Settings is a word", { tag: "@layout" }, async ({ page, baseURL, isMobile }) => {
  await as(page, baseURL!, "mum@example.com");
  await page.clock.setFixedTime(new Date(AFTER));
  await page.goto("/");
  const nav = isMobile ? tabs(page) : sidebar(page);
  await expect(nav.getByRole("link")).toHaveText(["Now", "Days", "Journal", "Map", "Keepsake"]);
  await nav.getByRole("link", { name: "Keepsake" }).click();
  await expect(h1(page, "Keepsake")).toBeVisible();
  await expect(nav.getByRole("link", { name: "Keepsake" })).toHaveAttribute("aria-current", "page");
  // Their way to Settings says so in words, and Help, Feedback and All trips are rows there.
  const settings = isMobile ? page.getByRole("banner").getByRole("link", { name: "Settings" }) : page.locator("aside").getByRole("link", { name: /^Settings/ });
  await expect(settings).toContainText("Settings");
  await settings.click();
  await expect(page.getByRole("main").getByRole("link")).toContainText([/^Display & language/, /^Help & account/]);
  if (isMobile) await expect(tabs(page).locator("[aria-current]")).toHaveCount(0);
  await page.goto("/settings/account");
  const main = page.getByRole("main");
  await expect(main.getByRole("link", { name: "Help", exact: true })).toBeVisible();
  await expect(main.getByRole("button", { name: /Send feedback/ })).toBeVisible();
  await expect(main.getByRole("link", { name: "All trips" })).toBeVisible();
  await noOverflow(page);
});

test("Feedback is named, says what it is for, and attaches the page it was opened from; nothing is sent", { tag: "@layout" }, async ({ page, baseURL, isMobile }) => {
  await as(page, baseURL!, "alex@example.com");
  await page.clock.setFixedTime(new Date(ON_TRIP));
  let sent = 0;
  await page.route("**/api/feedback**", (route) => {
    if (route.request().method() !== "GET") sent++;
    return route.fallback();
  });
  await page.goto(isMobile ? "/more" : "/itinerary/2027-02-10");
  await expect(page.locator("main h1").first()).toBeVisible();
  const entry = isMobile ? page.getByRole("main").getByRole("button", { name: /^Feedback/ }) : page.locator("aside").getByRole("button", { name: "Feedback" });
  await expect(entry).toContainText("Feedback");
  await entry.click();
  const form = page.getByRole("dialog", { name: "Report a problem or suggest an improvement" });
  await expect(form).toBeVisible();
  await expect(form.getByText("This is about the app itself")).toBeVisible();
  await expect(form.getByTestId("feedback-sent")).toContainText(isMobile ? "/more" : "/itinerary/:date");
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(form).toBeHidden();
  // Help is a separate, named thing: the guide.
  const help = isMobile ? page.getByRole("main").getByRole("link", { name: /^Help/ }) : page.locator("aside").getByRole("link", { name: "Help" });
  await expect(help).toHaveAttribute("href", /\/help$/);
  expect(sent).toBe(0);
});

test("change the appearance from a day and come back to that day, where you were reading", { tag: ["@core", "@layout"] }, async ({ page, baseURL, isMobile }) => {
  await as(page, baseURL!, "alex@example.com");
  await page.clock.setFixedTime(new Date(ON_TRIP));
  await page.goto("/itinerary/2027-02-11");
  await expect(page.locator("main h1").first()).toBeVisible();
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.evaluate(() => window.scrollTo(0, 400));
  await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBeGreaterThan(200);
  const was = await page.evaluate(() => Math.round(window.scrollY));
  const main = page.getByRole("main");
  if (isMobile) await page.getByRole("banner").getByRole("link", { name: "Settings" }).click();
  else await page.locator("aside").getByRole("link", { name: /^Settings/ }).click();
  await expect(page).toHaveURL(/\/settings$/);
  // Settings lights no tab, in any phase: it is opened from every page.
  if (isMobile) await expect(tabs(page).locator("[aria-current]")).toHaveCount(0);
  else await expect(sidebar(page).locator("[aria-current]")).toHaveCount(0);
  await main.getByRole("link", { name: /^Display & language/ }).click();
  await expect(page).toHaveURL(/\/settings\/display$/);
  await main.getByRole("radiogroup", { name: "Appearance" }).getByRole("radio", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  // A phone's place goes back to Settings' list first; the list (and a laptop's panel) goes back to the day, by its page's name.
  if (isMobile) await main.getByRole("link", { name: "Settings", exact: true }).click();
  const back = main.getByRole("link", { name: "Days", exact: true });
  await expect(back).toHaveAttribute("href", "/itinerary/2027-02-11");
  await back.click();
  await expect(page).toHaveURL(/\/itinerary\/2027-02-11$/);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect.poll(() => page.evaluate(() => Math.round(window.scrollY)), { message: "the day is where it was being read" }).toBeGreaterThan(was - 60);
  // A direct visit has nowhere to return to: Home.
  await page.goto("/settings");
  await expect(main.getByRole("link", { name: "Home", exact: true })).toHaveAttribute("href", "/");
});

test("the family preview mirrors a follower's navigation and search, and its way out is on every page", { tag: "@layout" }, async ({ page, baseURL, isMobile }) => {
  await as(page, baseURL!, "alex@example.com");
  await page.clock.setFixedTime(new Date(ON_TRIP));
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("preview-set")) localStorage.setItem("fx27:view-as-family", "1");
    sessionStorage.setItem("preview-set", "1");
  });
  await page.goto("/itinerary");
  const nav = isMobile ? tabs(page) : sidebar(page);
  await expect(nav.getByRole("link")).toHaveText(["Now", "Days", "Journal", "Map"]);
  await expect(page.getByRole("button", { name: "Add to the trip" })).toHaveCount(0);
  await page.getByRole("button", { name: "Search" }).locator("visible=true").first().click();
  await page.getByRole("combobox").fill("hotels");
  await expect(page.getByRole("option", { name: /^Journal/ })).toBeVisible();
  await expect(page.getByRole("option", { name: /^Hotels/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Exit preview" }).click();
  await expect(page.getByText("You're previewing the family view")).toHaveCount(0);
  if (isMobile) await expect(nav.getByRole("link")).toHaveText(["Home", "Days", "Map", "Spend", "More"]);
  else await expect(nav.getByRole("link")).toHaveText(["Home", "Days", "Documents", "Map", "Spend", "Trip", "Explore"]);
});

test("after the trip: Past planning is one way in, nothing says to book or get ready, and an archived trip offers nothing to change", { tag: "@layout" }, async ({ page, baseURL, isMobile }) => {
  await as(page, baseURL!, "alex@example.com");
  await page.clock.setFixedTime(new Date(AFTER));
  await page.goto(isMobile ? "/more" : "/trip");
  const main = page.getByRole("main");
  await expect(page.locator("main h1")).toBeVisible();
  await expect(main.getByText(/to book|before we go|to decide/)).toHaveCount(0);
  if (isMobile) await expect(tabs(page).getByRole("link")).toHaveText(["Home", "Days", "Journal", "Spend", "More"]);
  else await expect(sidebar(page).getByRole("link")).toHaveText(["Home", "Days", "Journal", "Spend", "Trip", "Explore", "Past planning"]);
  await (isMobile ? main : sidebar(page)).getByRole("link", { name: /^Past planning/ }).click();
  await expect(h1(page, "Past planning")).toBeVisible();
  await expect(main.getByRole("listitem")).toHaveText([/^Prepare/, /^Ideas/, /^Approvals/, /^Edit plan/]);
  await main.getByRole("link", { name: /^Ideas/ }).click();
  await expect(h1(page, "Ideas")).toBeVisible();
  await expect(main.getByRole("link", { name: "Past planning", exact: true })).toBeVisible(); // Back
  // Archived (read-only): the same places to read, no Add and no Edit plan.
  await page.route("**/api/me", async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), archived: true } });
  });
  await page.goto("/past-planning");
  await expect(page.getByTestId("archived-banner")).toBeVisible();
  await expect(main.getByRole("listitem")).toHaveText([/^Prepare/, /^Ideas/, /^Approvals/]);
  await expect(page.getByRole("button", { name: /^Add/ })).toHaveCount(0);
  await noOverflow(page);
});
