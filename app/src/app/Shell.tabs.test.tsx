// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContentMock, ContentResult, PeopleData, PeopleMock } from "@/test/typed-mocks";

let family = false;
vi.mock("@/lib/people", async (orig) => ({ ...(await orig<typeof import("@/lib/people")>()), usePeople: () => ({ isFamily: family } satisfies PeopleData) } satisfies PeopleMock));
vi.mock("@/lib/content", () => ({ useContent: () => ({ data: { transport: [], changesets: [], pages: [] }, status: "ready" } satisfies ContentResult) } satisfies ContentMock));
vi.mock("@/components/collab/NavBadge", () => ({ usePendingApprovals: () => 0, CountBadge: () => null }));

const { TabBar } = await import("./Shell");

/** Noon on the trip's clock on a date, so the trip's calendar day is that date. */
const at = (date: string) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${date}T12:00:00+13:00`));
};
const tabNames = () =>
  within(screen.getByRole("navigation", { name: "Sections" }))
    .getAllByRole("link")
    .map((a) => a.textContent);

afterEach(() => {
  vi.useRealTimers();
  family = false;
});

const show = () =>
  render(
    <MemoryRouter>
      <TabBar active="home" />
    </MemoryRouter>,
  );

describe("the phone tabs follow the trip's phase", () => {
  it("while planning", () => {
    at("2026-12-03");
    show();
    expect(tabNames()).toEqual(["Home", "Days", "Explore", "Prepare", "More"]);
  });
  it("on the trip", () => {
    at("2027-02-11");
    show();
    expect(tabNames()).toEqual(["Home", "Days", "Map", "Spend", "More"]);
    expect(screen.getByRole("link", { name: "More" })).toHaveAttribute("href", "/more");
  });
  it("after the trip", () => {
    at("2027-02-18");
    show();
    expect(tabNames()).toEqual(["Home", "Days", "Journal", "Spend", "More"]);
  });
  it("family keep their four tabs", () => {
    family = true;
    at("2027-02-11");
    show();
    expect(tabNames()).toEqual(["Now", "Days", "Journal", "Map"]);
  });
  it("lights no tab on a page that is in no section (the not-found page, roadmap D.5)", () => {
    at("2026-12-03");
    render(
      <MemoryRouter>
        <TabBar active="" />
      </MemoryRouter>,
    );
    const links = within(screen.getByRole("navigation", { name: "Sections" })).getAllByRole("link");
    expect(links.filter((a) => a.hasAttribute("aria-current"))).toEqual([]);
  });
  it("family get the Keepsake as a fifth tab after the trip, after the Map", () => {
    family = true;
    at("2027-02-18");
    show();
    expect(tabNames()).toEqual(["Now", "Days", "Journal", "Map", "Keepsake"]);
  });
});
