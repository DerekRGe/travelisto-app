// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Availability } from "@/shared/availability";

const people = vi.hoisted(() => ({ value: {} as PeopleData }));
vi.mock("@/lib/people", () => ({ usePeople: () => people.value, initials: (n: string) => n.slice(0, 1), travelerFill: () => "var(--accent)" } satisfies PeopleMock));
vi.mock("@/lib/roster", () => ({ nameOfId: (id?: string) => (id === "u-blair" ? "Blair" : undefined) }));
vi.mock("@/lib/trip", () => ({
  useToday: () => "2027-02-10",
  useTripDays: () => [
    { date: "2027-02-09", n: 1, city: "porto" },
    { date: "2027-02-10", n: 2, city: "porto", title: "Market day" },
    { date: "2027-02-11", n: 3 },
  ],
}));
vi.mock("@/lib/journey-zones", () => ({ useJourneyTimes: () => () => undefined }));
vi.mock("@/lib/items", () => ({
  useCities: () => [],
  useItemIndex: () => new Map([["rest-1", { href: "/eat/rest-1" }]]),
  cityName: (_c: unknown, s?: string) => ({ en: s === "porto" ? "Porto" : (s ?? "") }),
} satisfies ItemsMock));
const stops: Record<string, { time?: string; end?: string; title: string; ref?: string }[]> = {
  "2027-02-10": [
    { time: "09:30", end: "11:00", title: "Old market" },
    { time: "13:00", title: "Lunch (booked)", ref: "rest-1" },
    { title: "Pack the day bag" },
  ],
};
vi.mock("@/lib/day-plan", () => ({ useDayOverlay: () => ({}), useStopsOf: () => (d: string) => stops[d] }));

import { TripCalendar } from "./TripCalendar";
import type { ItemsMock, PeopleData, PeopleMock } from "@/test/typed-mocks";

const away = (over: Partial<Availability>): Availability => ({ id: "av-1", user_id: "u-blair", user: "Blair", date: "2027-02-10", start: "12:30", end: "17:00", reason: "Work", created_at: "", updated_at: "", ...over });
const show = () =>
  render(
    <MemoryRouter>
      <TripCalendar />
    </MemoryRouter>,
  );
beforeEach(() => {
  people.value = { isTraveler: true, state: { availability: [away({}), away({ id: "av-2", date: "2027-02-11", start: "08:00", end: "09:00", reason: "Concert", user_id: "u-casey", user: "Casey" })] } };
});
afterEach(cleanup);

const day = (date: string) => document.querySelector<HTMLElement>(`[data-cal-day="${date}"]`) as HTMLElement;

describe("the itinerary week view", () => {
  it("shows each day as a column with a link to its date page, today marked", () => {
    show();
    expect(screen.getByRole("heading", { level: 2, name: "Trip calendar" })).toBeInTheDocument();
    expect(within(day("2027-02-10")).getByRole("link", { name: /Open/ })).toHaveAttribute("href", "/itinerary/2027-02-10");
    expect(day("2027-02-10")).toHaveAttribute("aria-current", "date");
    expect(day("2027-02-09")).not.toHaveAttribute("aria-current");
    expect(document.querySelectorAll("[data-cal-day]")).toHaveLength(3);
  });

  it("draws timed stops as labelled boxes at their hours, linked where the list links, and untimed ones in the any-time row", () => {
    show();
    const d17 = day("2027-02-10");
    const market = within(d17).getByRole("link", { name: /09:30 to 11:00: Old market/ });
    expect(market).toHaveAttribute("href", "/itinerary/2027-02-10");
    // 09:30 on an axis that starts at 08:00 (the 18th's concert) and ends at 20:00.
    expect(market.style.top).toBe(`${(90 / 720) * 100}%`);
    expect(within(d17).getByRole("link", { name: /13:00 to 14:00: Lunch/ })).toHaveAttribute("href", "/eat/rest-1");
    const any = within(d17).getByRole("list", { name: /any time/ });
    expect(within(any).getByText("Pack the day bag")).toBeInTheDocument();
  });

  it("draws unavailable hours as strips told apart in words, and marks the stop they overlap", () => {
    show();
    const d17 = day("2027-02-10");
    const strip = d17.querySelector("[data-away]") as HTMLElement;
    expect(strip).toHaveAccessibleName("Blair unavailable on Wed 10 Feb, 12:30 to 17:00: Work");
    expect(strip.className).toContain("border-dashed");
    expect(strip.tagName).toBe("BUTTON");
    // Lunch is in Blair's hours: the stop says so, in words.
    const lunch = within(d17).getByRole("link", { name: /Lunch/ });
    expect(lunch).toHaveAccessibleName(/Blair unavailable/);
    expect(lunch).toHaveTextContent("Blair unavailable");
    expect(lunch).toHaveAttribute("data-clash");
    expect(within(d17).getByRole("link", { name: /Old market/ })).not.toHaveAttribute("data-clash");
    // A day with no stops still shows its strip.
    expect(day("2027-02-11").querySelector("[data-away]")).not.toBeNull();
  });

  it("opens a strip's details on a tap and closes them again", () => {
    show();
    fireEvent.click(day("2027-02-10").querySelector("[data-away]") as HTMLElement);
    const detail = document.querySelector("[data-away-detail]") as HTMLElement;
    expect(detail).toHaveTextContent("Blair");
    expect(detail).toHaveTextContent("Unavailable");
    expect(detail).toHaveTextContent("12:30 to 17:00");
    expect(detail).toHaveTextContent("Work");
    fireEvent.click(within(detail).getByRole("button", { name: "Close" }));
    expect(document.querySelector("[data-away-detail]")).toBeNull();
  });

  it("keeps paging, the range, the zone and the help in one sticky bar, with the legend behind the ? and not in the bar", () => {
    show();
    const bar = document.querySelector<HTMLElement>("[data-cal-bar]") as HTMLElement;
    expect(bar.className).toContain("sticky");
    expect(within(bar).getByRole("button", { name: "Earlier days" })).toBeInTheDocument();
    expect(within(bar).getByRole("button", { name: "Later days" })).toBeInTheDocument();
    expect(within(bar).getByRole("combobox", { name: "Show flights in" })).toBeInTheDocument();
    expect(screen.queryByText(/Striped strips/)).toBeNull();
    fireEvent.click(within(bar).getByRole("button", { name: "About this calendar" }));
    expect(screen.getByText(/Striped strips are hours someone can't join/)).toBeInTheDocument();
  });

  it("a follower's note leaves out the striped strips", () => {
    people.value = { isTraveler: false, isFamily: true, state: null };
    show();
    fireEvent.click(screen.getByRole("button", { name: "About this calendar" }));
    expect(screen.getByText(/A box with a plane is a flight/)).toBeInTheDocument();
    expect(screen.queryByText(/Striped strips/)).toBeNull();
  });

  it("covers 08:00 to 20:00 at least", () => {
    show();
    expect(screen.getByText("08:00")).toBeInTheDocument();
    expect(screen.getByText("19:00")).toBeInTheDocument();
    expect(screen.queryByText("20:00")).toBeNull();
  });

  it("a follower sees the plan and none of the hours", () => {
    people.value = { isTraveler: false, isFamily: true, state: null };
    show();
    expect(within(day("2027-02-10")).getByRole("link", { name: /Old market/ })).toBeInTheDocument();
    expect(screen.queryByText(/unavailable/i)).toBeNull();
    expect(screen.queryByText("Work")).toBeNull();
    expect(document.querySelector("[data-away]")).toBeNull();
  });

  it("even if the follower's state somehow carried hours, they are not drawn", () => {
    people.value = { isTraveler: false, isFamily: true, state: { availability: [away({})] } };
    show();
    expect(document.querySelector("[data-away]")).toBeNull();
    expect(screen.queryByText("Work")).toBeNull();
  });

  it("draws no hours when the state has none", () => {
    people.value = { isTraveler: true, state: {} };
    show();
    expect(document.querySelector("[data-away]")).toBeNull();
    expect(within(day("2027-02-10")).getByRole("link", { name: /Old market/ })).toBeInTheDocument();
  });
});
