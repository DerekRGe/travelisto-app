// @vitest-environment jsdom
/**
 * The public help page (help.example.test, scripts/brand-pages.ts) walks family members through their tabs.
 * This fails when the family tabs change (added, removed, reordered) and the help page doesn't follow:
 * update HELP_TAB_ORDER and `help.around.tabs` in both languages, then run `npx tsx scripts/build-brand-pages.ts`.
 */
import { describe, expect, it } from "vitest";
import { tabsFor } from "./nav";
import { AFTER_ONLY_TABS, HELP_TAB_ICONS, HELP_TAB_ORDER } from "../../scripts/brand-pages";
import { en } from "@/i18n/en";
import { esMX } from "@/i18n/es-MX";

describe("help page covers the family tabs", () => {
  it("lists every family tab, in the tab bar's order", () => {
    expect([...HELP_TAB_ORDER]).toEqual(tabsFor(true, "after").map((x) => x.key));
  });

  it("marks exactly the tabs that only exist after the trip", () => {
    const before = new Set(tabsFor(true, "trip").map((x) => x.key));
    expect(HELP_TAB_ORDER.filter((k) => !before.has(k))).toEqual([...AFTER_ONLY_TABS]);
    for (const k of before) expect(tabsFor(true, "planning").map((x) => x.key)).toContain(k);
  });

  it("draws each tab with the tab bar's icon", () => {
    const tabs = tabsFor(true, "after");
    expect(tabs).not.toHaveLength(0);
    for (const tab of tabs) expect(HELP_TAB_ICONS[tab.key as (typeof HELP_TAB_ORDER)[number]], tab.key).toBe(tab.icon);
  });

  it("describes each tab, and nothing else, in both languages", () => {
    expect(Object.keys(en.help.around.tabs).sort()).toEqual([...HELP_TAB_ORDER].sort());
    expect(Object.keys(esMX.help.around.tabs).sort()).toEqual([...HELP_TAB_ORDER].sort());
  });
});
