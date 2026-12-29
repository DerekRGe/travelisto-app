/**
 * The help page covers the app (roadmap U.6), as scripts/brand-pages.test.ts did for the old public page: this fails when a phone tab
 * or a sidebar group is shown by app/nav.ts without an entry on the help page, in either language, and when the names the page
 * shows are not the names the app's own tab bar and sidebar show. A fix is one line in i18n/en/portalHelp.ts and es-MX/portalHelp.ts
 * (what the tab or group is for) and, for a new tab, its entry in help-guide.ts.
 */
import { describe, expect, it } from "vitest";
import { navLayoutFor, tabsFor, type TabKey } from "@/app/nav";
import { en } from "@/i18n/en";
import { esMX } from "@/i18n/es-MX";
import type { Catalog } from "@/i18n/en";
import { ruleRegex } from "../../scripts/trip-neutral";
import { DENY, PRIVATE_RULES_IN_USE } from "../../scripts/trip-neutral.rules";
import { GROUP_KEYS, groupName, helpFor, TAB_KEYS, tabIcon, tabName } from "./help-guide";

const MODES = ["planning", "final-week", "trip", "after"] as const;
const LANGS = ["en", "es-MX"] as const;
const catalog = (l: (typeof LANGS)[number]): Catalog => (l === "es-MX" ? esMX : en);

/** The tab's name straight from the shell catalogue, derived here independently of help-guide.ts. */
const shellLabel = (c: Catalog, key: TabKey): string => (key === "explore" ? c.shell.sections[key] : key === "more" ? c.shell.more.title : c.shell.nav[key].label);

/** Every tab the app can show anyone, in any phase. */
const shownTabs = MODES.flatMap((mode) => [false, true].flatMap((family) => tabsFor(family, mode)));
/** Every sidebar group the app can show anyone, in any phase. */
const shownGroups = MODES.flatMap((mode) => [false, true].flatMap((family) => navLayoutFor(family, mode))).map((g) => g.key);

describe("the help page covers every phone tab and sidebar group", () => {
  it.each(LANGS)("%s: a line for each tab the app shows, and none for a tab it does not have", (l) => {
    const keys = new Set(shownTabs.map((x) => x.key));
    expect(keys).not.toHaveLength(0);
    for (const key of keys) {
      expect(TAB_KEYS, `phone tab "${key}" is shown by app/nav.ts: add it to help-guide.ts and portalHelp.ts`).toContain(key);
      expect(helpFor(l).around.tabs[key]?.trim(), `portalHelp.around.tabs.${key} (${l})`).toBeTruthy();
    }
    expect(Object.keys(helpFor(l).around.tabs).sort(), "a tab the help page describes but the app no longer shows").toEqual([...keys].sort());
  });

  it.each(LANGS)("%s: a line for each sidebar group the app shows, and none for a group it does not have", (l) => {
    const keys = new Set(shownGroups);
    expect(keys).not.toHaveLength(0);
    for (const key of keys) {
      expect(GROUP_KEYS as readonly string[], `sidebar group "${key}" is shown by app/nav.ts: add it to help-guide.ts and portalHelp.ts`).toContain(key);
      expect(helpFor(l).around.groups[key as (typeof GROUP_KEYS)[number]]?.trim(), `portalHelp.around.groups.${key} (${l})`).toBeTruthy();
    }
    expect(Object.keys(helpFor(l).around.groups).sort()).toEqual([...keys].sort());
  });

  it("names a tab as the app's own tab bar does (English), and the Spanish names as the Spanish shell catalogue does", () => {
    for (const x of shownTabs) {
      // A follower's Home is the Now tab; the page names Home and says what followers call it.
      if (x.key === "home" && x.label === en.family.nav.now) continue;
      expect(tabName(x.key, "en"), x.key).toBe(x.label);
    }
    for (const l of LANGS) {
      for (const key of TAB_KEYS) expect(tabName(key, l), `${key} (${l})`).toBe(shellLabel(catalog(l), key));
      // The sidebar's groups have no headings of their own (2026-11-30): the page describes each without a name.
      for (const key of GROUP_KEYS) expect(groupName(key, l), key).toBeNull();
      expect(catalog(l).family.nav.now).toBe(l === "en" ? "Now" : "Ahora");
    }
  });

  it("draws the icon the tab bar draws", () => {
    expect(shownTabs.filter((t) => t.key !== "home")).not.toHaveLength(0);
    for (const x of shownTabs.filter((t) => t.key !== "home")) expect(tabIcon(x.key), x.key).toBe(x.icon);
  });

  it("the sidebar groups' headings are the app's: each group's label is the one the page names", () => {
    for (const g of MODES.flatMap((m) => navLayoutFor(false, m))) {
      if (!g.label) continue;
      expect(groupName(g.key as (typeof GROUP_KEYS)[number], "en"), g.key).toBe(g.label);
    }
  });
});

describe("the help page's text", () => {
  const all = (l: (typeof LANGS)[number]) => JSON.stringify(helpFor(l));

  // Without the private rules file the real trips' words are unknown here, so this would pass for nothing: it is skipped, visibly, instead.
  it.skipIf(!PRIVATE_RULES_IN_USE).each(LANGS)("%s: holds no real trip's word (skipped: no private rules file on this machine)", (l) => {
    for (const rule of DENY) expect(all(l), rule.id).not.toMatch(ruleRegex(rule));
  });

  it.each(LANGS)("%s: never says vote", (l) => {
    expect(all(l)).not.toMatch(/\bvot(e|es|ed|ing|o|ar|ación)\b/i);
  });

  it("both languages have the same shape, the same Home Screen icons and the same number of steps", () => {
    const shape = (v: unknown): unknown => (Array.isArray(v) ? v.length : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x)])) : typeof v);
    expect(shape(helpFor("es-MX"))).toEqual(shape(helpFor("en")));
    const icons = (steps: readonly string[]) => steps.map((x) => [...x.matchAll(/\{(\w+)\}/g)].map((m) => m[1]));
    for (const phone of ["iphone", "android"] as const) expect(icons(helpFor("es-MX").homeScreen[phone].steps)).toEqual(icons(helpFor("en").homeScreen[phone].steps));
  });
});
