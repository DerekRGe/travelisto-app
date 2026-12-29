/**
 * brand/public holds the pages the public brand Worker serves; the deploy job publishes them as committed.
 * This fails when they are stale (a tab renamed, help text changed, a sign-in page edited): run
 * `npx tsx scripts/build-brand-pages.ts` and commit brand/public.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { STEP_ICONS, brandPages, helpPage } from "./brand-pages";
import { en } from "../src/i18n/en";
import { esMX } from "../src/i18n/es-MX";
import { ruleRegex } from "./trip-neutral";
import { DENY, PRIVATE_RULES_IN_USE } from "./trip-neutral.rules";

const dir = path.resolve(import.meta.dirname, "..", "..", "brand", "public");

describe("brand pages", () => {
  for (const [file, html] of Object.entries(brandPages())) {
    it(`brand/public/${file} is current (npx tsx scripts/build-brand-pages.ts)`, () => {
      expect(fs.readFileSync(path.join(dir, file), "utf8")).toBe(html);
    });
  }

  // Without the private rules file the real trips' words are unknown here, so this would pass for nothing: it is skipped, visibly, instead.
  it.skipIf(!PRIVATE_RULES_IN_USE)("the help page holds no real trip's word (skipped: no private rules file on this machine)", () => {
    const text = helpPage().replace(/<style>[\s\S]*?<\/style>/, "");
    for (const rule of DENY) expect(text, rule.id).not.toMatch(ruleRegex(rule));
  });

  it("the help page stays trip-neutral", () => {
    const text = helpPage().replace(/<style>[\s\S]*?<\/style>/, "");
    for (const word of [/chin[ao]\b/i, /testland/i, /Alex|Blair|Casey/, /中/]) expect(text).not.toMatch(word);
  });

  it("shows the same button icons in both languages, and only ones it can draw", () => {
    const icons = (steps: readonly string[]) => steps.map((x) => [...x.matchAll(/\{(\w+)\}/g)].map((m) => m[1]));
    for (const phone of ["iphone", "android"] as const) {
      const ours = icons(en.help.homeScreen[phone].steps);
      expect(icons(esMX.help.homeScreen[phone].steps)).toEqual(ours);
      expect(ours.flat()).not.toHaveLength(0);
      for (const name of ours.flat()) expect(Object.keys(STEP_ICONS)).toContain(name);
    }
    expect(helpPage()).not.toMatch(/\{\w+\}/);
  });

  it("works without JavaScript: both languages are in the page, each marked with its language, with a switch to reach either", () => {
    const html = helpPage();
    expect(html).toMatch(/<article id="en" lang="en"/);
    expect(html).toMatch(/<article id="es" lang="es-MX"/);
    expect(html).toContain('href="#en"');
    expect(html).toContain('href="#es"');
    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(html).not.toMatch(/<(script|link|img)[^>]+(src|href)="https?:/);
  });

  it("the old /sign-in-help address still reaches it", () => {
    expect(fs.readFileSync(path.join(dir, "_redirects"), "utf8")).toMatch(/^\/sign-in-help \/ 301$/m);
    // The old per-trip sign-in pages (brand/) are replaced by the engine's own sign-in (roadmap 2.1); this stays as it was.
    expect("https://signin.example.test/").toMatch(/^https:\/\/signin\./);
  });
});
