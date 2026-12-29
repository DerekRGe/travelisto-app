// @vitest-environment jsdom
/**
 * "New in Explore" on Home (decided 2026-12-10): a row for each Explore list with options planning help found that this person has not
 * looked at, what each row says and opens, the compact form for the trip, and nothing when nothing is new. What counts as new is
 * src/shared/explore-new.ts (its own test); where each phase's Home puts the card is tested with that Home.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NewInExplore as News } from "@/lib/explore-new";

const s = vi.hoisted(() => ({ news: { restaurant: [], experience: [], shop: [], hotel: [] } as News }));
vi.mock("@/lib/explore-new", () => ({ useNewInExplore: () => s.news }));

import { home as en } from "@/i18n/en/home";
import { home as es } from "@/i18n/es-MX/home";
import { NewInExplore } from "./NewInExplore";

const NOW = Date.parse("2026-12-03T12:00:00Z");
const ago = (days: number) => new Date(NOW - days * 24 * 3_600_000).toISOString();
const opt = (name: string, days = 1) => ({ id: name.toLowerCase().replace(/\W+/g, "-"), name, at: ago(days) });
const none = (): News => ({ restaurant: [], experience: [], shop: [], hotel: [] });

const show = (compact = false) =>
  render(
    <MemoryRouter>
      <NewInExplore compact={compact} />
    </MemoryRouter>,
  );

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  s.news = none();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("New in Explore on Home", () => {
  it("is not there when nothing is new", () => {
    const { container } = show();
    expect(container.innerHTML).toBe("");
    expect(show(true).container.innerHTML).toBe("");
  });

  it("has a row for each list with something new, in Explore's order, each opening its list", () => {
    s.news = { ...none(), experience: [opt("Harbour lights")], restaurant: [opt("Corner Noodles"), opt("Quay Bakery", 2), opt("Fish Counter", 3), opt("Tea Room", 3)], hotel: [opt("Quay Inn")] };
    show();
    const card = screen.getByRole("region", { name: "New in Explore" });
    const rows = within(card).getAllByRole("link");
    expect(rows.map((r) => r.getAttribute("href"))).toEqual(["/food", "/experiences", "/hotels"]);
    // How many, one or two names and how many more, and when they were found.
    expect(rows[0].textContent).toBe("4 new places to eatCorner Noodles, Quay Bakery and 2 more · found this week");
    expect(rows[1].textContent).toBe("1 new thing to doHarbour lights · found this week");
    expect(rows[2].textContent).toBe("1 new place to stayQuay Inn · found this week");
    // It asks for a reaction, in the app's own word for it.
    expect(within(card).getByText("React to the ones you'd like in the plan.")).toBeTruthy();
    expect(card.textContent).not.toMatch(/\bvot/i);
  });

  it("names two as a pair, and says when the finds are older than a week", () => {
    s.news = { ...none(), shop: [opt("Old Market", 9), opt("Paper Shop", 2)] };
    show();
    expect(screen.getByRole("link").textContent).toBe("2 new shopsOld Market and Paper Shop · found in the last 14 days");
  });

  it("during the trip it is one quiet row: the counts, and the way into Explore", () => {
    s.news = { ...none(), restaurant: [opt("Corner Noodles"), opt("Quay Bakery")], experience: [opt("Harbour lights")] };
    show(true);
    const row = screen.getByRole("link");
    expect(row.getAttribute("href")).toBe("/explore");
    expect(row.textContent).toBe("New in Explore2 new places to eat · 1 new thing to do");
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.queryByText(/Corner Noodles/)).toBeNull();
    cleanup();
    // With one list only, straight to it.
    s.news = { ...none(), shop: [opt("Old Market")] };
    show(true);
    expect(screen.getByRole("link").getAttribute("href")).toBe("/shopping");
  });

  it("counts read right for one and for many, in both languages", () => {
    expect([1, 3].map(en.newPlaces.kinds.restaurant)).toEqual(["1 new place to eat", "3 new places to eat"]);
    expect([1, 3].map(en.newPlaces.kinds.experience)).toEqual(["1 new thing to do", "3 new things to do"]);
    expect([1, 3].map(en.newPlaces.kinds.shop)).toEqual(["1 new shop", "3 new shops"]);
    expect([1, 3].map(en.newPlaces.kinds.hotel)).toEqual(["1 new place to stay", "3 new places to stay"]);
    expect([1, 3].map(es.newPlaces.kinds.restaurant)).toEqual(["1 lugar nuevo para comer", "3 lugares nuevos para comer"]);
    expect([1, 3].map(es.newPlaces.kinds.experience)).toEqual(["1 cosa nueva que hacer", "3 cosas nuevas que hacer"]);
    expect([1, 3].map(es.newPlaces.kinds.shop)).toEqual(["1 tienda nueva", "3 tiendas nuevas"]);
    expect([1, 3].map(es.newPlaces.kinds.hotel)).toEqual(["1 lugar nuevo para hospedarse", "3 lugares nuevos para hospedarse"]);
    expect(en.newPlaces.names(["A"], 0)).toBe("A");
    expect(en.newPlaces.names(["A", "B"], 0)).toBe("A and B");
    expect(en.newPlaces.names(["A", "B"], 3)).toBe("A, B and 3 more");
    expect(es.newPlaces.names(["A", "B"], 0)).toBe("A y B");
    expect(es.newPlaces.names(["A", "B"], 3)).toBe("A, B y 3 más");
  });
});
