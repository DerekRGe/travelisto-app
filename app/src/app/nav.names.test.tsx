// @vitest-environment jsdom
/**
 * One name per destination: a page has one label per language (its nav entry, `t.shell.nav.<key>.label`) and every
 * surface reads it: phone tab, sidebar, hub tile, More list, search "Go to", Home shortcuts, the page's h1 and the
 * browser tab title. This fails if a surface is given its own string for a destination.
 */
import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tripSettings } from "@/shared/trip-settings";
import type { ContentMock, ContentResult } from "@/test/typed-mocks";

vi.mock("@/lib/content", () => ({ useContent: () => ({ data: { transport: [], changesets: [], pages: [] }, status: "ready" } satisfies ContentResult) } satisfies ContentMock));

// Only the languages this trip ships: the i18n module ignores a saved language that LANGUAGES leaves out, so
// an es-MX pass would just re-read the English names.
const LANGS = tripSettings().languages;
const MODES = ["planning", "final-week", "trip", "after"] as const;

/** Load nav.ts fresh in a language (the language is read once when the i18n module loads). */
async function load(lang: (typeof LANGS)[number]) {
  vi.resetModules();
  localStorage.setItem(`${tripSettings().storagePrefix}:lang`, lang);
  const nav = await import("./nav");
  const { t } = await import("@/i18n");
  return { nav, t };
}

beforeEach(() => localStorage.clear());
afterEach(() => localStorage.clear());

describe.each(LANGS)("one name per destination (%s)", (lang) => {
  it("every tab, in every phase and role, carries its page's nav label", async () => {
    const { nav, t } = await load(lang);
    const byTo = new Map(nav.ALL_NAV_ITEMS.map((i) => [i.to, i.label]));
    const sectionByTo = new Map<string, string>([
      [nav.TRIP_HUB, t.shell.sections.trip],
      ["/explore", t.shell.sections.explore],
      [nav.MORE_HUB, t.shell.more.title],
    ]);
    for (const isFamily of [false, true]) {
      for (const mode of MODES) {
        expect(nav.tabsFor(isFamily, mode)).not.toHaveLength(0);
        for (const tab of nav.tabsFor(isFamily, mode)) {
          const expected = byTo.get(tab.to) ?? sectionByTo.get(tab.to);
          // The family's home page ("Now") is a different page from the travelers' Home: its one name.
          const want = isFamily && tab.to === "/" ? t.family.nav.now : expected;
          expect(tab.label, `${lang} ${isFamily ? "family" : "traveler"} ${mode} tab ${tab.to}`).toBe(want);
        }
      }
    }
  });

  it("the sidebar, More list and Back use the nav label too", async () => {
    const { nav, t } = await load(lang);
    const byTo = new Map(nav.ALL_NAV_ITEMS.map((i) => [i.to, i.label]));
    for (const isFamily of [false, true]) {
      for (const mode of MODES) {
        expect(nav.navLayoutFor(isFamily, mode)).not.toHaveLength(0);
        for (const g of nav.navLayoutFor(isFamily, mode)) {
          expect(g.items).not.toHaveLength(0);
          for (const i of g.items) {
            const want = isFamily && i.to === "/" ? t.family.nav.now : (byTo.get(i.to) ?? { [nav.TRIP_HUB]: t.shell.sections.trip, [nav.EXPLORE_HUB]: t.shell.sections.explore, [nav.PAST_HUB]: t.shell.more.pastPlanning }[i.to]);
            expect(i.label, `${lang} sidebar ${mode} ${i.to}`).toBe(want);
          }
        }
        // A hub row is named as its section is, wherever it is drawn (More, the sidebar, the hub's own h1).
        const hubNames = new Map([[nav.TRIP_HUB, t.shell.sections.trip], [nav.EXPLORE_HUB, t.shell.sections.explore], [nav.PAST_HUB, t.shell.more.pastPlanning]]);
        for (const hub of [nav.MORE_HUB, nav.TRIP_HUB, nav.EXPLORE_HUB, nav.PAST_HUB]) {
          expect(nav.hubGroups(hub, mode)).not.toHaveLength(0);
          for (const g of nav.hubGroups(hub, mode)) for (const i of g.items) expect(i.label, `${lang} ${hub} ${mode} ${i.to}`).toBe(byTo.get(i.to) ?? hubNames.get(i.to));
        }
        const back = nav.backFor("/itinerary/2027-02-11", { isFamily, mode });
        expect(back?.label).toBe(byTo.get("/itinerary"));
      }
    }
  });

  it("the agreed names", async () => {
    const { nav } = await load(lang);
    const name = (to: string) => nav.ALL_NAV_ITEMS.find((i) => i.to === to)?.label;
    const want =
      lang === "en"
        ? { "/": "Home", "/itinerary": "Days", "/spend": "Spend", "/backlog": "Ideas", "/prepare": "Prepare", "/journal": "Journal", "/map": "Map" }
        : { "/": "Inicio", "/itinerary": "Días", "/spend": "Gastos", "/backlog": "Ideas", "/prepare": "Preparativos", "/journal": "Diario", "/map": "Mapa" };
    expect(Object.entries(want)).not.toHaveLength(0);
    for (const [to, label] of Object.entries(want)) expect(name(to), to).toBe(label);
  });

  it("each feature page's h1 is its nav label", async () => {
    const { nav } = await load(lang);
    const { FeatureScaffold } = await import("@/components/FeatureScaffold");
    expect(nav.ALL_NAV_ITEMS).not.toHaveLength(0);
    for (const item of nav.ALL_NAV_ITEMS) {
      const { container, unmount } = render(
        <MemoryRouter>
          <FeatureScaffold group={item.group!} />
        </MemoryRouter>,
      );
      expect(container.querySelector("h1")?.textContent, item.to).toContain(item.label);
      unmount();
    }
  });
});

const sources = import.meta.glob("/src/pages/*.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("pages that build their own header read the nav label", () => {
  // Structural check: these pages must take their h1 from t.shell.nav, not from a catalog string of their own.
  const pages: Record<string, string> = {
    "src/pages/PreparePage.tsx": "t.shell.nav.prepare.label",
    "src/pages/BudgetPage.tsx": "t.shell.nav.budget.label",
    "src/pages/DecisionsPage.tsx": "t.shell.nav.decisions.label",
    "src/pages/JournalPage.tsx": "t.shell.nav.journal.label",
    "src/pages/MapPage.tsx": "t.shell.nav.map.label",
    "src/pages/KeepsakePage.tsx": "t.shell.nav.keepsake.label",
    "src/pages/PeoplePage.tsx": "t.shell.nav.people.label",
    "src/pages/FamilyDaysPage.tsx": "t.shell.nav.itinerary.label",
  };
  it.each(Object.entries(pages))("%s", (file, expr) => {
    expect(sources[`/${file}`], file).toContain(expr);
  });
  it("the catalogs keep no second name for a destination", async () => {
    for (const lang of LANGS) {
      const { t } = await load(lang);
      expect(t.shell).not.toHaveProperty("tabs");
      expect(t.shell).not.toHaveProperty("prepareTab");
      expect(t.family.nav).not.toHaveProperty("days");
      expect(t.prepare).not.toHaveProperty("title");
      expect(t.map).not.toHaveProperty("title");
      expect(t.money.budget).not.toHaveProperty("title");
      expect(t.itinerary.decisions).not.toHaveProperty("title");
      expect(t.family.journal).not.toHaveProperty("title");
    }
  });
});
