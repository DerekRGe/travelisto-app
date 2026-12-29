import { expect, type Page, test } from "@playwright/test";
import { readTripSettings } from "../scripts/content-root";
import { setAccountLanguage } from "./account-language";
import { skipUnlessGuaranteed } from "./sandbox-guarantee";

/**
 * The phone tab bar fits its labels by layout, never by renaming (app/nav.names.test.tsx): at 320px in Spanish,
 * "Explorar" and "Preparativos" both show in full, with a gap between them, in every phase's tab set; at 200% text a long
 * word breaks inside its own tab and every tab stays on the screen, 44px wide or more (roadmap D.18). And the
 * Add button sits in the header, never over a row, and is gone on /share, /wrap-up and /spend.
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
  const add = page.locator(".capture-add");
  await expect(add).toBeVisible();
  // In the header, a bar the page scrolls under, at the right end beside Search: never over a row (roadmap Q.21; e2e/add-button-clear.spec.ts reads the rows).
  const header = (await page.locator("header").boundingBox())!;
  const box = (await add.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(header.y - 0.5);
  expect(box.y + box.height).toBeLessThanOrEqual(header.y + header.height + 0.5);
  expect(box.x + box.width).toBeLessThanOrEqual(320);
  expect(box.width).toBeGreaterThanOrEqual(44);
  // The header's name and its three buttons share the width without overlapping.
  const brand = (await page.locator("header a").first().boundingBox())!;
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

test("Bookings status tabs in Spanish at 360px: every label in full, the row scrolls instead of cutting them", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/bookings");
  const labels = page.locator("main [role=group] button[aria-pressed] > span.relative:not(.rounded-full)");
  await expect(labels.first()).toBeVisible();
  const clipped = await labels.evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent));
  expect(clipped).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
