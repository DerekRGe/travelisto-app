import { expect, type Page, test } from "@playwright/test";
import { readTripSettings } from "../scripts/content-root";
import { setAccountLanguage } from "./account-language";
import { skipUnlessGuaranteed } from "./sandbox-guarantee";

/**
 * The phone tab bar fits its labels by layout, never by renaming (app/nav.names.test.tsx): at 320px in Spanish,
 * "Explorar" and "Preparativos" both show in full, with a gap between them, in every phase's tab set; at 200% text a long
 * word breaks inside its own tab and every tab stays on the screen, 44px wide or more (roadmap D.18). And the
 * Add button sits in the header, never over a row, and is gone on /share, /wrap-up and /spend. And Home's hero, at the same
 * width and text sizes, keeps the trip's dates a phrase and its map on the trip's own route (roadmap D.19).
 */
skipUnlessGuaranteed(test, !readTripSettings().languages.includes("es-MX"), "this trip's app is English only");
test.use({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true });

// The language is saved on the account through the API and put back after each test (e2e/account-language.ts).
let restore: (() => Promise<void>) | undefined;
test.beforeEach(async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: "dev_user", value: "alex@example.com", url: baseURL! }]);
  restore = await setAccountLanguage(page, "es-MX");
});
test.afterEach(async () => {
  await restore?.();
  restore = undefined;
});

/** Each tab: its label's box and the tab's box. A label is clipped when it overflows its own tab. */
const tabBoxes = (page: Page) =>
  page.locator("nav.tabbar a").evaluateAll((links) =>
    links.map((a) => {
      const label = a.querySelector("span.text-center") as HTMLElement;
      const l = label.getBoundingClientRect();
      const t = a.getBoundingClientRect();
      return {
        text: label.textContent ?? "",
        left: l.left,
        right: l.right,
        bottom: l.bottom,
        tabLeft: t.left,
        tabRight: t.right,
        tabBottom: t.bottom,
        width: t.width,
        overflow: label.scrollWidth - label.clientWidth,
        lines: Math.round(l.height / parseFloat(getComputedStyle(label).lineHeight)),
      };
    }),
  );

for (const [phase, at] of [
  ["planning", "2026-12-02T22:00:00Z"],
  ["final week", "2027-02-02T23:00:00Z"],
  ["the trip", "2027-02-11T22:00:00Z"],
  ["after", "2027-02-17T22:00:00Z"],
] as const) {
  for (const text of [100, 200]) {
    test(`${phase}: no tab label is clipped at 320px in Spanish, ${text}% text`, async ({ page }) => {
      await page.clock.setFixedTime(new Date(at));
      await page.goto("/");
      await expect(page.locator("html")).toHaveAttribute("lang", "es-MX");
      const nav = page.locator("nav.tabbar");
      await expect(nav).toBeVisible();
      // A reader's text size, as a phone's setting or the preview's (lib/dev-prefs.ts) sets it: the root font size.
      if (text !== 100) await page.evaluate((size) => (document.documentElement.style.fontSize = `${size}%`), text);
      await page.evaluate(() => document.fonts.ready);
      const tabs = await tabBoxes(page);
      expect(tabs.length).toBe(5);
      for (const tab of tabs) {
        expect(tab.overflow, tab.text).toBeLessThanOrEqual(0);
        expect(tab.left, tab.text).toBeGreaterThanOrEqual(tab.tabLeft - 0.5);
        expect(tab.right, tab.text).toBeLessThanOrEqual(tab.tabRight + 0.5);
        expect(tab.width, tab.text).toBeGreaterThanOrEqual(44);
        // A label broken over lines still ends inside its tab, above the phone's edge.
        expect(tab.bottom, tab.text).toBeLessThanOrEqual(tab.tabBottom + 0.5);
      }
      // Labels never touch: there's room between one and the next.
      for (const [i, tab] of tabs.slice(1).entries()) expect(tab.left - tabs[i].right, `${tabs[i].text} | ${tab.text}`).toBeGreaterThanOrEqual(2);
      expect(tabs.at(-1)!.tabRight).toBeLessThanOrEqual(320);
      // Only a word too long for its share breaks: every one-word label but the longest stays on one line.
      const longest = Math.max(...tabs.map((tab) => tab.text.length));
      const oneWord = tabs.filter((tab) => !tab.text.includes(" ") && tab.text.length < longest);
      expect(oneWord.map((tab) => `${tab.text}: ${tab.lines} line(s)`)).toEqual(oneWord.map((tab) => `${tab.text}: 1 line(s)`));
    });
  }
}

test("the Add button sits in the header beside Search at 320px and opens a sheet", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2027-02-11T22:00:00Z"));
  await page.goto("/");
  // The page is drawn again in the account's language, and the name changes width with its font: measured after both.
  await expect(page.locator("html")).toHaveAttribute("lang", "es-MX");
  const add = page.locator(".capture-add");
  await expect(add).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  // All three in one look at the page: asked for one by one, each could be from a different drawing of the header.
  const { header, box, brand } = await page.locator("header").evaluate((el) => {
    const rect = (e: Element) => {
      const { x, y, width, height } = e.getBoundingClientRect();
      return { x, y, width, height };
    };
    return { header: rect(el), box: rect(el.querySelector(".capture-add")!), brand: rect(el.querySelector("a")!) };
  });
  // In the header, a bar the page scrolls under, at the right end beside Search: never over a row (roadmap Q.21; e2e/add-button-clear.spec.ts reads the rows).
  expect(box.y).toBeGreaterThanOrEqual(header.y - 0.5);
  expect(box.y + box.height).toBeLessThanOrEqual(header.y + header.height + 0.5);
  expect(box.x + box.width).toBeLessThanOrEqual(320);
  expect(box.width).toBeGreaterThanOrEqual(44);
  // The header's name and its three buttons share the width without overlapping.
  expect(brand.x + brand.width).toBeLessThanOrEqual(box.x + 0.5);

  // A sheet opens from it.
  await add.click();
  await expect(page.locator("dialog[open]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(add).toBeVisible();

  // Spend keeps its own Add: one Add button, not two.
  for (const path of ["/share", "/wrap-up", "/spend"]) {
    await page.goto(path);
    await expect(page.locator("h1")).toBeVisible();
    await expect(page.locator(".capture-add")).toHaveCount(0);
  }
});

for (const text of [100, 200]) {
  test(`the header's trip name never breaks inside a word at 320px in Spanish, ${text}% text`, async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("lang", "es-MX");
    await expect(page.locator("header a").first()).toBeVisible();
    if (text !== 100) await page.evaluate((size) => (document.documentElement.style.fontSize = `${size}%`), text);
    await page.evaluate(() => document.fonts.ready);
    // Each word's own box, by range: a word broken over lines has a box with more than one line rect.
    const words = await page.evaluate(() => {
      const el = document.querySelector("header a span.font-display")!;
      const node = el.firstChild as Text;
      const out: { word: string; lines: number }[] = [];
      for (const m of (node.textContent ?? "").matchAll(/\S+/g)) {
        const r = document.createRange();
        r.setStart(node, m.index!);
        r.setEnd(node, m.index! + m[0].length);
        const tops = new Set([...r.getClientRects()].map((x) => Math.round(x.top)));
        out.push({ word: m[0], lines: tops.size });
      }
      return out;
    });
    expect(words.length).toBeGreaterThan(0);
    for (const w of words) expect(w.lines, w.word).toBe(1);
    // The page's first heading is drawn below the taller header, not under it.
    const h1 = page.locator("main h1").first();
    await expect(h1).toBeVisible();
    const head = (await page.locator("header").boundingBox())!;
    expect((await h1.boundingBox())!.y).toBeGreaterThanOrEqual(head.y + head.height - 0.5);
    // The buttons stay whole and on the screen, 44px or more.
    // Exactly Add, Search and the account button: a loop over none of them would pass with nothing measured.
    const controls = page.locator("header button, header a:not(:first-child)");
    await expect(controls).toHaveCount(3);
    for (const b of await controls.all()) {
      const box = (await b.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.x + box.width).toBeLessThanOrEqual(320);
    }
  });
}

for (const lang of ["es-MX", "en"] as const) {
  for (const text of [100, 200]) {
    test(`Home's hero at 320px in ${lang}, ${text}% text: the dates read as a phrase and the map shows the route`, async ({ page }) => {
      if (lang === "en") await setAccountLanguage(page, "en"); // afterEach puts back the language from before the test
      // An empty basemap that loads at once: the map is drawn, with its credit, and nothing here needs the network.
      await page.route("https://tiles.openfreemap.org/**", (route) => route.fulfill({ json: { version: 8, sources: {}, layers: [] } }));
      await page.clock.setFixedTime(new Date("2026-12-02T22:00:00Z"));
      await page.goto("/");
      await expect(page.locator("html")).toHaveAttribute("lang", lang);
      const hero = page.locator(".route-hero");
      await expect(hero.locator("ol a").first()).toBeVisible();
      if (text !== 100) await page.evaluate((size) => (document.documentElement.style.fontSize = `${size}%`), text);
      await page.evaluate(() => document.fonts.ready);
      const credit = hero.locator("a[href*='openstreetmap.org/copyright']");
      await expect(credit).toBeVisible();

      const dates = hero.locator("h1 + p");
      const lines = await dates.evaluate((el) => {
        const r = document.createRange();
        r.selectNodeContents(el);
        return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size;
      });
      expect(lines, (await dates.textContent()) ?? "").toBeLessThanOrEqual(text === 100 ? 1 : 2);

      // The first stop from the top sits below the words, and in the upper half of the map: what the map shows above the route
      // is a margin, not another country. Polled: the map is fitted again after the text's size changes.
      await expect(async () => {
        const words = (await hero.locator(".route-hero-text").boundingBox())!;
        const map = (await hero.locator(".route-hero-tiles").boundingBox())!;
        const pins = await hero.locator("ol a").evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((b) => b.top + b.height / 2));
        const top = Math.min(...pins);
        expect(top).toBeGreaterThanOrEqual(words.y + words.height);
        expect(Math.max(...pins)).toBeLessThanOrEqual(map.y + map.height);
        expect((top - map.y) / map.height).toBeLessThanOrEqual(0.5);
        // The basemap was resized with its frame, so its centre is the frame's (RouteHeroMap.test.ts holds the sums).
        expect((await hero.locator(".route-hero-tiles canvas").boundingBox())!.height).toBeCloseTo(map.height, 0);
        // The map's credit is on the screen, and no pin (nor the area that opens it) or place name lies over it (roadmap D.20).
        const c = (await credit.boundingBox())!;
        expect(c.x).toBeGreaterThanOrEqual(0);
        const over = await hero.locator("ol a, [data-map-label]").evaluateAll(
          (els, k) =>
            els
              .filter((el) => {
                const b = el.getBoundingClientRect();
                return b.left < k.x + k.width && b.right > k.x && b.top < k.y + k.height && b.bottom > k.y;
              })
              .map((el) => el.textContent),
          c,
        );
        expect(over).toEqual([]);
      }).toPass({ timeout: 5000 });
    });
  }
}

test("Bookings status tabs in Spanish at 360px: every label in full, the row scrolls instead of cutting them", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/bookings");
  const labels = page.locator("main [role=group] button[aria-pressed] > span.relative:not(.rounded-full)");
  await expect(labels.first()).toBeVisible();
  const clipped = await labels.evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent));
  expect(clipped).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
