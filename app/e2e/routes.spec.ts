import { expect, test } from "@playwright/test";
import { readTripSettings } from "../scripts/content-root";
import { cardRows, openDisclosures, pageReady, unevenCards, wideElements } from "./overflow";

/** Trip clocks for the pages that change with the trip's phase (the fixture trip runs 16 to 14 February 2027). */
const FINAL_WEEK = "2027-02-03T23:00:00Z";
const ON_TRIP = "2027-02-11T22:00:00Z";
const AFTER = "2027-02-17T22:00:00Z";

interface RouteCase {
  path: string;
  /** The moment the page is opened at; the real clock when left out. */
  at?: string;
  /** Opened as a follower sees it ("View as family"). */
  follower?: boolean;
}

/**
 * Every kind of page a traveler, an owner or a follower opens, and every page that had eyebrow text before roadmap R.2.
 */
const routes: RouteCase[] = [
  ...["/", "/itinerary", "/transport", "/hotels", "/map", "/prepare", "/prepare/tasks", "/prepare/tips", "/prepare/money", "/prepare/packing", "/budget", "/spend"].map((path) => ({ path })),
  // Lists and their guides
  ...["/food", "/experiences", "/shopping", "/culture", "/destinations", "/destinations/lisbon", "/hotels/places-to-stay"].map((path) => ({ path })),
  // The plan, together
  ...["/itinerary/2027-02-10", "/decisions", "/bookings", "/backlog", "/approvals", "/share?title=A%20walk&url=https%3A%2F%2Fexample.com%2Fwalk", "/plan/edit"].map((path) => ({ path })),
  // The hubs (More in each phase; Past planning once the trip is over), then Settings and the trip's own pages it links to
  ...["/trip", "/explore", "/more"].map((path) => ({ path })),
  { path: "/more", at: ON_TRIP },
  { path: "/more", at: AFTER },
  { path: "/trip", at: AFTER },
  { path: "/past-planning", at: AFTER },
  ...["/settings", "/settings/display", "/settings/notifications", "/settings/trip", "/settings/account", "/people", "/look", "/profile", "/history"].map((path) => ({ path })),
  // Home in each phase, the journal on a trip day, and the keepsake
  { path: "/", at: FINAL_WEEK },
  { path: "/", at: ON_TRIP },
  { path: "/journal", at: ON_TRIP },
  { path: "/", at: AFTER },
  { path: "/keepsake", at: AFTER },
  // A follower's pages
  { path: "/", at: ON_TRIP, follower: true },
  { path: "/itinerary", at: ON_TRIP, follower: true },
  { path: "/itinerary/2027-02-11", at: ON_TRIP, follower: true },
  { path: "/", at: AFTER, follower: true },
  { path: "/keepsake", at: AFTER, follower: true },
];

/**
 * Upper-case text that is not an eyebrow, each named with its reason. Matched against an element's own text.
 * Empty: nothing on these pages needs one. A currency code or an initial is written in capitals in its data, not transformed.
 */
const UPPERCASE_ALLOWED: { name: string; text: RegExp }[] = [];

/**
 * Eyebrow text as the browser draws it (decisions.md, 2026-12-05): a visible element whose own text is longer than two
 * characters, transformed to upper case and letter-spaced. The source check (scripts/no-eyebrows.test.ts) reads class names;
 * this catches the same look however it was written. Reads the whole document: the sidebar, the top bar and the tab bar too.
 */
async function eyebrowsDrawn(page: import("@playwright/test").Page): Promise<string[]> {
  const found = await page.evaluate(() => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>("body *")) {
      const own = Array.from(el.childNodes)
        .filter((n) => n.nodeType === Node.TEXT_NODE)
        .map((n) => n.textContent ?? "")
        .join("")
        .trim();
      if (own.length <= 2) continue;
      const style = getComputedStyle(el);
      if (style.textTransform !== "uppercase" || !(Number.parseFloat(style.letterSpacing) > 0)) continue;
      if (style.visibility === "hidden" || el.getClientRects().length === 0) continue;
      out.push(own);
    }
    return out;
  });
  return found.filter((text) => !UPPERCASE_ALLOWED.some((ok) => ok.text.test(text)));
}

const nameOf = (route: RouteCase) => [route.path, route.at && `at ${route.at.slice(0, 10)}`, route.follower && "as a follower"].filter(Boolean).join(" ");

test("the card-height check finds uneven cards in a row, in a row centred on its line, and in columns side by side", async ({ page }) => {
  const card = (text: string) => `<div style="border:1px solid #888;border-radius:16px;padding:12px;background:#fff">${text}</div>`;
  const long = "A much longer line of words that wraps onto several lines in a narrow card, so this card is taller than its neighbour.";
  const plant = (html: string) => page.setContent(`<!doctype html><html><body><main style="width:360px">${html}</main></body></html>`);
  // One grid row, each card sized to its own words.
  await plant(`<ul class="g" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;align-items:start;list-style:none;padding:0"><li>${card("Short")}</li><li>${card(long)}</li></ul>`);
  expect((await cardRows(page)).problems).toHaveLength(1);
  // A flex row centred on its line: the tops differ, the middles line up.
  await plant(`<div style="display:flex;gap:8px;align-items:center"><div style="flex:1">${card("Short")}</div><div style="flex:1">${card(long)}</div></div>`);
  expect((await cardRows(page)).problems).toHaveLength(1);
  // Two columns, each its own stack (a masonry layout).
  await plant(`<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;align-items:start"><div style="display:flex;flex-direction:column;gap:8px">${card("Short")}</div><div style="display:flex;flex-direction:column;gap:8px">${card(long)}</div></div>`);
  expect((await cardRows(page)).problems).toHaveLength(1);
  // The same row with the cards filling their cells: one height, one pair measured.
  await plant(`<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">${card("Short")}${card(long)}</div>`);
  expect(await cardRows(page)).toEqual({ problems: [], pairs: 1 });
});

/**
 * The sweep, in one browser context (roadmap T.4): one test per project opens every page in turn in the same tab, so the browser, its
 * context and its cache of the app's modules are made once, not once per page. Every check is soft and carries the page's name, and each
 * page is its own step, so one page's failure is reported under its name and the walk goes on to the rest. Timed against one test per
 * page in docs/evidence/T.4/.
 */
test("every page renders without horizontal page overflow or eyebrow text", { tag: "@layout" }, async ({ page }) => {
  test.setTimeout(routes.length * 20_000);
  const followerKey = `${readTripSettings().storagePrefix}:view-as-family`;
  for (const [i, route] of routes.entries()) {
    const name = nameOf(route);
    await test.step(name, async () => {
      try {
        // The moment the page is opened at (now, when the route names none), and whose eyes it is seen with: both are read as the app starts.
        await page.clock.setFixedTime(new Date(route.at ?? Date.now()));
        if (i > 0) await page.evaluate(([key, on]) => (on ? localStorage.setItem(key, "1") : localStorage.removeItem(key)), [followerKey, !!route.follower] as const);
        else if (route.follower) throw new Error("the first page of the sweep cannot be a follower's: nothing is loaded yet to set the preview on");
        await page.goto(route.path);
        await expect(page.locator("h1")).toBeVisible();
        // Measure once the route's content, the fonts and the layout are in (e2e/overflow.ts pageReady), not when the heading appears.
        await pageReady(page);
      } catch (error) {
        expect.soft(String(error), `${name}: the page did not get ready to measure`).toBe("");
        return;
      }
      // Anything thrown while measuring (a disclosure that will not open, a page that closed) is this page's failure too, and the walk goes on.
      try {
        await measure();
      } catch (error) {
        expect.soft(String(error), `${name}: the page could not be measured`).toBe("");
      }
    });
    async function measure() {
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${name}: the document is wider than the window`).toBeLessThanOrEqual(1);
      // The shell clips sideways overflow, so the document reads 0 however wide a card is: read each element too (e2e/overflow.ts).
      expect.soft(await wideElements(page), `${name}: something is wider than the page`).toEqual([]);
      // Closed disclosures draw nothing and mount nothing, so they were never measured: open every one in the page content and measure again.
      const opened = await openDisclosures(page);
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${name}: the document is wider than the window with ${opened} disclosure(s) open`).toBeLessThanOrEqual(1);
      expect.soft(await wideElements(page), `${name}: something is wider than the page with ${opened} disclosure(s) open`).toEqual([]);
      expect.soft(await unevenCards(page), `${name}: cards side by side must be one height with ${opened} disclosure(s) open (e2e/overflow.ts unevenCards says how)`).toEqual([]);
      expect.soft(await unevenCards(page), `${name}: cards side by side must be one height (e2e/overflow.ts unevenCards says how)`).toEqual([]);
      expect.soft(await eyebrowsDrawn(page), `${name}: no eyebrow text: a heading in sentence case, or no label and an aria-label (app/scripts/no-eyebrows.test.ts says how)`).toEqual([]);
    }
  }
});

/**
 * Anything in the laptop sidebar drawn past its left or right side, and whether the sidebar itself scrolls sideways. The sidebar scrolls
 * down (overflow-y-auto), so the page-wide sweep (e2e/overflow.ts) holds its contents to its edge too; this reads both sides, decoration aside.
 */
const sidebarPastItsSides = (page: import("@playwright/test").Page) =>
  page.locator("aside").first().evaluate((aside) => {
    const out: string[] = [];
    const box = aside.getBoundingClientRect();
    const left = box.left + aside.clientLeft;
    const right = left + aside.clientWidth;
    if (aside.scrollWidth > aside.clientWidth + 1) out.push(`the sidebar scrolls sideways by ${aside.scrollWidth - aside.clientWidth}px`);
    for (const el of aside.querySelectorAll<HTMLElement>("*")) {
      if (el.closest("svg, [aria-hidden='true'], .sr-only")) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const name = `${el.tagName.toLowerCase()} "${(el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 30)}"`;
      if (r.left < left - 1) out.push(`${name}: ${Math.round(left - r.left)}px past the left side`);
      if (r.right > right + 1) out.push(`${name}: ${Math.round(r.right - right)}px past the right side`);
    }
    return out;
  });

/**
 * The laptop sidebar shows every link it has, in every phase, at 1440 by 900 (roadmap D.10, S-F14) and on a short laptop,
 * 1280 by 720 (the navigation review, F18: Prepare, Explore and Map began below the fold there). The sidebar scrolls as a
 * whole when it must (large text, roadmap D.18), so a link can hide without the page overflowing: read the sidebar's own
 * scroll height and each link's box, and that the foot (Help, Feedback, Settings) is on the screen. And Back on a laptop names a page the sidebar shows
 * (S-F12: it said More, which only the phone has).
 */
for (const [phase, at] of [
  ["planning", undefined],
  ["the final week", FINAL_WEEK],
  ["a trip day", ON_TRIP],
  ["after the trip", AFTER],
] as const) {
  test(`${phase}: the laptop sidebar shows every link at 1280 by 720 and 1440 by 900, and Back names a page it shows`, { tag: "@laptop" }, async ({ page }) => {
    if (at) await page.clock.setFixedTime(new Date(at));
    const nav = page.getByRole("navigation", { name: "Main" });
    for (const size of [{ width: 1280, height: 720 }, { width: 1440, height: 900 }]) {
      await page.setViewportSize(size);
      await page.goto("/");
      await expect(nav.getByRole("link").first()).toBeVisible();
      const hidden = await nav.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const out: string[] = [];
        const aside = el.closest("aside")!;
        if (aside.scrollHeight > aside.clientHeight + 1) out.push(`the sidebar scrolls: ${aside.scrollHeight - aside.clientHeight}px are out of sight`);
        for (const a of el.querySelectorAll("a")) {
          const r = a.getBoundingClientRect();
          if (r.top < box.top - 1 || r.bottom > box.bottom + 1) out.push(`${a.textContent?.trim()} is outside the sidebar's list`);
        }
        // The foot is part of the same column: Help, Feedback and Settings must be on the screen too.
        for (const el2 of el.closest("aside")!.querySelectorAll("a, button")) if (el2.getBoundingClientRect().bottom > window.innerHeight + 1) out.push(`${el2.textContent?.trim()} is below the window`);
        return out;
      });
      expect(hidden, `${size.width} by ${size.height}: shorten the sidebar (app/nav.ts navLayoutFor: a page lives on its hub)`).toEqual([]);
      expect(await sidebarPastItsSides(page), `${size.width} by ${size.height}: something in the sidebar is wider than it`).toEqual([]);
      // The hubs are rows like any other: the same height as Home, with their icon.
      const heights = await nav.getByRole("link").evaluateAll((links) => links.map((a) => Math.round(a.getBoundingClientRect().height)));
      expect(new Set(heights).size, `every row is one height: ${heights.join(", ")}`).toBe(1);
      await expect(page.locator("aside").getByRole("link", { name: /^Settings/ })).toBeInViewport();
      await expect(page.locator("aside").getByRole("button", { name: "Feedback" })).toBeInViewport();
    }
    // At 200% text the sidebar may scroll down (above), but nothing in it runs past its sides.
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    expect(await sidebarPastItsSides(page), "200% text: something in the sidebar is wider than it").toEqual([]);
    await page.evaluate(() => (document.documentElement.style.fontSize = ""));
    await page.goto("/budget");
    await expect(page.locator("h1")).toBeVisible();
    const back = page.getByRole("main").getByRole("link", { name: /^(Trip|More)$/ });
    await expect(back).toHaveText("Trip");
    await expect(nav.getByRole("link", { name: "Trip" })).toHaveAttribute("aria-current", "true");
  });
}

test("keyboard users can skip directly to the page content", { tag: "@laptop" }, async ({ page }) => {
  // The laptop project only: WebKit tabs to links with Option+Tab alone, and phones have no Tab key.
  await page.goto("/");
  const skip = page.getByRole("link", { name: /skip to content/i });
  // The app must be on the page before the key is pressed: a Tab sent while it is still loading lands on nothing. A cold dev server can take longer than the default five seconds to show it.
  await expect(skip).toBeAttached({ timeout: 30_000 });
  await page.keyboard.press("Tab");
  await expect(skip).toBeFocused();
  await skip.press("Enter");
  await expect(page.locator("main")).toBeFocused();
});

/**
 * A switch's option never runs past its card (roadmap D.18 review): on Spend at 390px and 200% text, the people switch ("Whose costs")
 * with one traveler's name a single long word and another's several words. The long word breaks inside its option, the several words wrap,
 * and each option grows taller to hold them. The names are put into this page's copy of the trip's state only.
 */
test("Spend's people switch keeps long names inside its card at 200% text", async ({ page }) => {
  const LONG_WORD = "Maximiliano-Bartholomewsonsdottir";
  const MANY_WORDS = "Anna Maria de la Cruz Fernández";
  await page.route(/\/api\/state(\?|$)/, async (route) => {
    const res = await route.fetch();
    const state = await res.json();
    const travelers = Object.entries((state.people ?? {}) as Record<string, { name: string; role: string }>).filter(([, p]) => p.role === "traveler");
    if (travelers[0]) travelers[0][1].name = LONG_WORD;
    if (travelers[1]) travelers[1][1].name = MANY_WORDS;
    await route.fulfill({ response: res, json: state });
  });
  // The switch is on the cost chart, which Spend draws once something is logged: one spend, removed at the end.
  const headers = { "x-dev-user": "alex@example.com" };
  const id = `ex-${Math.random().toString(36).slice(2, 14).padEnd(6, "0")}`;
  const made = await page.request.put(`/api/expenses/${id}`, {
    headers,
    data: { kind: "expense", paid_by: "Alex", amount: 1, currency: readTripSettings().money.localCurrency, description: `Long names ${Date.now()}`, category: "food", date: "2027-02-09", split: ["Alex"] },
  });
  expect(made.status()).toBe(200);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/spend");
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    const whose = page.getByRole("radiogroup", { name: "Whose costs" });
    await expect(whose.getByRole("radio", { name: LONG_WORD })).toBeVisible();
    await expect(whose.getByRole("radio", { name: MANY_WORDS })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const problems = await whose.evaluate((group) => {
      const card = group.closest("section")!.getBoundingClientRect();
      const out: string[] = [];
      for (const radio of group.querySelectorAll<HTMLElement>("[role=radio]")) {
        const r = radio.getBoundingClientRect();
        const name = radio.textContent?.trim();
        if (r.left < card.left - 0.5 || r.right > card.right + 0.5) out.push(`${name}: past the card's side`);
        if (radio.scrollWidth > radio.clientWidth + 1) out.push(`${name}: its text is wider than it`);
        if (radio.scrollHeight > radio.clientHeight + 1) out.push(`${name}: its text is taller than it`);
        if (r.height < 32 - 0.5) out.push(`${name}: shorter than one row`);
      }
      return out;
    });
    expect(problems).toEqual([]);
  } finally {
    const row = ((await (await page.request.get("/api/state", { headers })).json()).expenses as { id: string; version: number }[]).find((e) => e.id === id);
    if (row) await page.request.delete(`/api/expenses/${id}`, { headers: { ...headers, "x-expense-base-version": String(row.version) } });
  }
});

// A malformed percent-escape in the address (M8) used to throw inside render and show the error page, even after a reload. The decoding
// is a unit test (src/shared/safe-decode.test.ts, which also keeps every page on the safe helper); this is the one address left in the
// browser, to show a page surviving it.
test("/food#% does not crash, and still shows the Food list", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/food#%");
  await expect(page.locator("h1")).toBeVisible();
  await expect(page.getByText(/something went wrong|unexpected application error/i)).toHaveCount(0);
  await page.reload();
  await expect(page.locator("h1")).toBeVisible();
  await expect(page.getByText(/something went wrong|unexpected application error/i)).toHaveCount(0);
  expect(errors.filter((e) => /URI malformed/i.test(e))).toEqual([]);
});
