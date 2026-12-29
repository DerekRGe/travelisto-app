/**
 * One list pattern serves Food, Hotels, Experiences and Shopping (roadmap D.11, W-F18): each page is TrackedCollection
 * with its own words and facts, and the component has one layout. A second layout, a page's own list, or a two-column
 * grid would bring back four look-alikes.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const src = (p: string) => readFileSync(join(__dirname, "..", p), "utf8");
const PAGES = ["pages/FoodPage.tsx", "pages/HotelsPage.tsx", "pages/ExperiencesPage.tsx", "pages/ShoppingPage.tsx"];

describe("the Explore lists are one pattern", () => {
  it.each(PAGES)("%s is a TrackedCollection, with no layout of its own", (page) => {
    const code = src(page);
    expect(code.match(/<TrackedCollection\b/g)).toHaveLength(1);
    expect(code).not.toMatch(/\blayout=/);
    expect(code).not.toMatch(/<(CardGrid|ItemCard|StatusTabs)\b/);
  });

  it("TrackedCollection has one layout: city groups, one column, Other options and Show rejected", () => {
    const code = src("components/TrackedCollection.tsx");
    expect(code).not.toMatch(/\blayout\b/);
    expect(code).not.toMatch(/<StatusTabs\b/);
    // Every grid it draws is one column.
    const grids = code.match(/<CardGrid\b[^>]*>/g) ?? [];
    expect(grids.length).toBeGreaterThan(0);
    for (const g of grids) expect(g).toMatch(/\bsingle\b/);
    expect(code).toContain("t.explore.collection.otherOptions");
    expect(code).toContain("w.showRejected");
  });
});
