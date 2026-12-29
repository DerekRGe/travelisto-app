// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { journeyTimes, type JourneyLeg, type ZoneAt } from "@/shared/journey-times";

// Flights in the week view, and the zone they are drawn in (issue 98). The device's zone is injected, never read from the machine.
const ZONES: Record<string, string> = { ORD: "America/Chicago", LAX: "America/Los_Angeles", TBU: "Pacific/Tongatapu", HNL: "Pacific/Honolulu" };
const byCode: ZoneAt = ({ code }) => (code ? ZONES[code] : undefined);
const legs = vi.hoisted(() => ({ segments: "" }));

vi.mock("@/lib/people", () => ({ usePeople: () => ({ isTraveler: false, isFamily: true, state: null } satisfies PeopleData), initials: (n: string) => n.slice(0, 1), travelerFill: () => "var(--accent)" } satisfies PeopleMock));
vi.mock("@/lib/roster", () => ({ nameOfId: () => undefined }));
vi.mock("@/lib/trip", () => ({
  useToday: () => "2027-01-13",
  useTripDays: () => [
    { date: "2027-01-08", n: 1, city: "faraway" },
    { date: "2027-01-09", n: 2, city: "lisbon" },
  ],
}));
vi.mock("@/lib/items", () => ({
  useCities: () => [],
  useItemIndex: () => new Map([["leg-1", { href: "/transport#leg-1", kind: "transport", item: { id: "leg-1", kind: "flight", date: "2027-01-08", from_city: "faraway", to_city: "lisbon", segments: legs.segments } }]]),
  cityName: (_c: unknown, s?: string) => ({ en: s ?? "" }),
} satisfies ItemsMock));
vi.mock("@/lib/day-plan", () => ({
  useDayOverlay: () => ({}),
  useStopsOf: () => (d: string) =>
    d === "2027-01-08"
      ? [
          { time: "07:15", title: "Fly to Test Airport", ref: "leg-1" },
          { title: "Land at Test Airport", ref: "leg-1" },
          { time: "13:00", title: "Lunch" },
        ]
      : [{ time: "09:00", title: "In flight", ref: "leg-1" }],
}));
vi.mock("@/lib/journey-zones", () => ({ useJourneyTimes: () => (leg: JourneyLeg) => journeyTimes(leg, byCode) }));

import { TripCalendar } from "./TripCalendar";
import type { ItemsMock, PeopleData, PeopleMock } from "@/test/typed-mocks";

const show = () =>
  render(
    <MemoryRouter>
      <TripCalendar device="Australia/Sydney" />
    </MemoryRouter>,
  );
const day = (date: string) => document.querySelector<HTMLElement>(`[data-cal-day="${date}"]`) as HTMLElement;
const select = () => screen.getByRole("combobox", { name: "Show flights in" }) as HTMLSelectElement;
const flights = (date: string) => [...day(date).querySelectorAll<HTMLElement>("[data-cal-flight]")];

beforeEach(() => {
  legs.segments = "TT101 ORD 07:15 → LAX 10:45";
  localStorage.clear();
});
afterEach(cleanup);

describe("flights in the week view", () => {
  it("draws the flight on the device's zone by default, one block for the stops that refer to it, linked to the leg", () => {
    show();
    expect(select().value).toBe("Australia/Sydney");
    expect(select().selectedOptions[0]).toHaveTextContent(/^This device: Sydney/);
    // 07:15 in Chicago is 00:15 on the 16th in Sydney: the 15th has none, the 16th has it, from 00:15 to 05:45.
    expect(flights("2027-01-08")).toHaveLength(0);
    const [box] = flights("2027-01-09");
    expect(box).toHaveAccessibleName("Sat 9 Jan: flight, 00:15 to 05:45 in Sydney time, 5h30. TT101, ORD to LAX");
    expect(box).toHaveTextContent("00:15 → 05:45 · 5h30");
    expect(box).toHaveTextContent("Sydney time");
    expect(box).toHaveAttribute("href", "/transport#leg-1");
    expect(box.querySelector("svg")).not.toBeNull();
    // The plan's own boxes for the journey are gone, other stops stay.
    expect(screen.queryByText(/Fly to Test Airport|Land at Test Airport|In flight/)).toBeNull();
    expect(within(day("2027-01-08")).getByRole("link", { name: /Lunch/ })).toBeInTheDocument();
    // The note says which clock is which.
    expect(screen.getByText(/Plan items are in the trip's local time/)).toHaveTextContent("Flights are shown in Sydney time.");
  });

  it("moves both ends to another zone and keeps the length and link, and goes back to the device's zone", () => {
    show();
    fireEvent.change(select(), { target: { value: "America/Los_Angeles" } });
    expect(flights("2027-01-09")).toHaveLength(0);
    const [box] = flights("2027-01-08");
    expect(box).toHaveAccessibleName(/05:15 to 10:45 in Los Angeles time, 5h30/);
    expect(box).toHaveAttribute("href", "/transport#leg-1");
    expect(localStorage.length).toBe(1);

    fireEvent.change(select(), { target: { value: "Australia/Sydney" } });
    expect(select().value).toBe("Australia/Sydney");
    expect(flights("2027-01-08")).toHaveLength(0);
    expect(flights("2027-01-09")[0]).toHaveTextContent("00:15 → 05:45 · 5h30");
    expect(localStorage.length).toBe(0);
  });

  it("shows the chosen zone's short name on the compact control, and the select is the labelled control", () => {
    show();
    const bar = document.querySelector<HTMLElement>("[data-cal-zone]") as HTMLElement;
    expect(bar).toContainElement(select());
    const before = bar.textContent;
    fireEvent.change(select(), { target: { value: "America/Chicago" } });
    expect(bar.textContent).not.toBe(before);
    expect(bar.textContent).toMatch(/C[SD]T|GMT-|UTC-/);
  });

  it("keeps the chosen zone when the calendar is opened again", () => {
    const first = show();
    fireEvent.change(select(), { target: { value: "America/Chicago" } });
    first.unmount();
    show();
    expect(select().value).toBe("America/Chicago");
    expect(flights("2027-01-08")[0]).toHaveTextContent("07:15 → 12:45 · 5h30");
  });

  it("splits a flight that crosses midnight over two columns, each linked, the end naming its date", () => {
    show();
    fireEvent.change(select(), { target: { value: "Asia/Tokyo" } });
    // 13:15 UTC: 22:15 on the 15th in Tokyo, landing 03:45 on the 16th.
    const [first] = flights("2027-01-08");
    const [second] = flights("2027-01-09");
    expect(first).toHaveTextContent("22:15 → 03:45 9 Jan · 5h30");
    expect(second).toHaveTextContent("22:15 8 Jan → 03:45 · 5h30");
    expect(first.getAttribute("href")).toBe(second.getAttribute("href"));
    expect(first).toHaveAttribute("data-cal-leg", "leg-1");
  });

  it("adds a column for a date the trip has no day for", () => {
    legs.segments = "TT2 TBU 00:30 → HNL 10:45";
    show();
    fireEvent.change(select(), { target: { value: "Pacific/Honolulu" } });
    // Left Tongatapu at 00:30 on the 15th: in Honolulu that is 01:30 on the 14th, the day before the trip's first.
    const col = day("2027-01-07");
    expect(col).toHaveTextContent("Outside the trip");
    expect(within(col).queryByRole("link", { name: /Open/ })).toBeNull();
    expect(flights("2027-01-07")[0]).toHaveTextContent("01:30 → 10:45 · 9h15");
    expect(document.querySelectorAll("[data-cal-day]")).toHaveLength(3);
  });

  it("keeps the plan's boxes for a flight it cannot time, and says so", () => {
    legs.segments = "TT12 ORD 22:00 → XXX 06:10";
    show();
    expect(document.querySelector("[data-cal-flight]")).toBeNull();
    const box = within(day("2027-01-08")).getByRole("link", { name: /Fly to Test Airport/ });
    expect(box).toHaveAccessibleName(/Flight length not known/);
    expect(box).toHaveTextContent("Flight length not known");
    expect(within(day("2027-01-08")).getByRole("list", { name: /any time/ })).toHaveTextContent("Flight length not known");
  });
});
