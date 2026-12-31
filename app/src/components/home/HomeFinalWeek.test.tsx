// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LeftRow } from "@/lib/before-trip";

const s = vi.hoisted(() => ({
  rows: [] as unknown[],
  saved: null as unknown,
  data: {} as Record<string, unknown>,
  daysUntil: 5,
  traveler: true,
  hasWeather: true,
}));
const firstDay = (transport: unknown[]) => ({
  days: [{ date: "2026-11-08", city: "lisbon", title: "Arrive", overnight: "h1", weather: "Cold", stops: [] }],
  hotels: [{ id: "h1", name_en: "Courtyard Hotel", address_local: "12 Kahu Street, Otautahi" }],
  transport,
  restaurants: [], experiences: [], shopping: [], places: [], destinations: [],
});
const FLIGHTS = [
  { id: "tr-me", kind: "flight", date: "2026-11-08", status: "booked", travelers: "Alex", from_city: "faraway", to_city: "lisbon", number: "CX134", depart_time: "08:40", arrive_time: "20:30" },
  { id: "tr-other", kind: "flight", date: "2026-11-08", status: "booked", travelers: "Blair", from_city: "faraway", to_city: "lisbon", number: "AC1", depart_time: "10:00", arrive_time: "22:00" },
];
vi.mock("@/lib/phase", () => ({ usePhase: () => ({ mode: "final-week", daysUntil: s.daysUntil, end: "2026-11-21" }) }));
vi.mock("@/lib/content", () => ({ useContent: () => ({ data: s.data } satisfies ContentResult) } satisfies ContentMock));
vi.mock("@/lib/people", () => ({ useOptionalPeople: () => null, usePeople: () => ({ me: { name: "Alex" }, isTraveler: s.traveler, readOnly: false, online: true, state: { bookings: [] }, itemOwners: new Map() } satisfies PeopleData) } satisfies PeopleMock));
vi.mock("@/lib/before-trip", () => ({ useBeforeTrip: () => ({ rows: s.rows, toBook: [], ready: true }) }));
vi.mock("@/components/prepare/usePrep", () => ({ usePrep: () => ({ tasks: [], people: {} }) }));
vi.mock("@/components/BookingReportDialog", () => ({ BookingReportDialog: () => null }));
vi.mock("@/lib/offline", async (original) => ({ ...(await original<typeof import("@/lib/offline")>()), offlineSupported: () => true, lastSaved: () => s.saved }));
vi.mock("@/components/itinerary/Weather", () => ({ DayWeather: ({ date }: { date: string }) => <span>weather-{date}</span>, useHasDayWeather: () => s.hasWeather }));
// The card has its own tests (NewInExplore.test.tsx): here, where this Home puts it, and in which form.
vi.mock("@/components/home/NewInExplore", () => ({ NewInExplore: ({ compact }: { compact?: boolean }) => <a href="/explore" data-testid="new-in-explore" data-compact={String(!!compact)}>New in Explore</a> }));

// The map draws itself (RouteHeroMap.tsx): here, that this Home has it, under the cards above and round the countdown.
vi.mock("@/components/home/RouteHeroMap", () => ({ RouteHeroMap: ({ children }: { children: ReactNode }) => <div data-testid="route-map">{children}</div> }));

import { HomeFinalWeek } from "./HomeFinalWeek";
import type { ContentMock, ContentResult, PeopleData, PeopleMock } from "@/test/typed-mocks";

const show = () =>
  render(
    <MemoryRouter>
      <HomeFinalWeek />
    </MemoryRouter>,
  );

const row = (over: Partial<LeftRow>): LeftRow => ({ key: `booking:${over.id}`, kind: "booking", id: "x", title: "A booking", act: "bookBy", date: "2026-11-05", late: 0, who: { kind: "nobody" }, action: "booked", href: "/bookings?open=x", ...over });

beforeEach(() => {
  s.rows = [];
  s.saved = { at: "2026-11-01T00:00:00Z" };
  s.data = firstDay(FLIGHTS);
  s.daysUntil = 5;
  s.traveler = true;
  s.hasWeather = true;
});
afterEach(cleanup);

describe("HomeFinalWeek", () => {
  it("counts down in words that name no kind of transport, and says so plainly when nothing is left", () => {
    show();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("5 days to go");
    expect(screen.getByText("Nothing left to do before we go")).toBeInTheDocument();
  });

  it("keeps the route map, with the countdown on it, inside the look's pattern (decided 2026-12-30)", () => {
    render(<MemoryRouter><HomeFinalWeek top={<p>A proposal waits</p>} /></MemoryRouter>);
    const map = screen.getByTestId("route-map");
    expect(within(map).getByRole("heading", { level: 1 })).toHaveTextContent("5 days to go");
    expect(document.querySelector(".home-backdrop")?.parentElement).toContainElement(map);
    expect(screen.getByText("A proposal waits").compareDocumentPosition(map) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("says 'Tomorrow we leave' and 'We leave today'", () => {
    s.daysUntil = 1;
    show();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Tomorrow we leave");
    cleanup();
    s.daysUntil = 0;
    show();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("We leave today");
  });

  it("shows the first rows of Prepare's one list (a task, a booking, a payment), each with its date and its one action, and See all to Prepare", () => {
    s.rows = [
      row({ key: "task:visa", kind: "task", id: "visa", title: "Check your visa", act: "due", date: "2026-11-05", late: 5, who: { kind: "me" }, action: "done", href: "/prepare/tasks" }),
      row({ id: "tr1", title: "Lisbon → Lagos", date: "2026-11-04" }),
      row({ key: "payment:bk1", kind: "payment", id: "bk1", title: "Courtyard Hotel", act: "payAt", date: "2026-11-08", who: { kind: "me" }, amount: { value: 790, currency: "XYZ" }, action: "paid" }),
      ...Array.from({ length: 4 }, (_, i) => row({ id: `b${i}`, title: `Booking ${i}`, date: "2026-11-06" })),
    ];
    s.saved = null;
    show();
    const list = screen.getByRole("list", { name: "Before we go" });
    expect(within(list).getAllByRole("listitem").filter((li) => li.dataset.row)).toHaveLength(5);
    expect(within(list).getByRole("checkbox", { name: "Done: Check your visa" })).toBeInTheDocument();
    expect(within(list).getByText("5 days late")).toBeInTheDocument();
    expect(within(list).getByRole("button", { name: "I booked this: Lisbon → Lagos" })).toBeInTheDocument();
    expect(within(list).getByText("Book by Wed 4 Nov")).toBeInTheDocument();
    expect(within(list).getByRole("button", { name: "Mark as paid: Courtyard Hotel" })).toBeInTheDocument();
    expect(within(list).getByText("790 XYZ to pay")).toBeInTheDocument();
    expect(within(list).getByRole("link", { name: /See all \(7\)/ })).toHaveAttribute("href", "/prepare");
    // Saving for offline is a step for this phone, not an item: one small row to where it lives on Prepare.
    expect(screen.getByRole("link", { name: /Save the plan for offline/ })).toHaveAttribute("href", "/prepare#save-offline");
  });

  it("puts what is new in Explore under Before we go, which stays first this week (decided 2026-12-10)", () => {
    show();
    const news = screen.getByTestId("new-in-explore");
    expect(news).toHaveAttribute("data-compact", "false");
    const before = screen.getByRole("heading", { name: "Before we go" });
    expect(before.compareDocumentPosition(news) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("leaves the offline card out once this phone has saved the plan", () => {
    show();
    expect(screen.queryByText("Save the plan for offline")).toBeNull();
  });

  it("shows a leg that starts and ends at one place (a hire car) as that place, not 'X → X'", () => {
    s.data = firstDay([{ id: "tr-car", kind: "car", date: "2026-11-08", status: "booked", travelers: "all", from_city: "lakehouse", to_city: "lakehouse" }]);
    show();
    const first = screen.getByRole("region", { name: /First day/ });
    expect(within(first).getByText("Car: Lakehouse")).toBeInTheDocument();
    expect(first.textContent).not.toMatch(/Lakehouse → Lakehouse/);
  });

  it("leaves out the weather heading when there is no weather to show", () => {
    s.hasWeather = false;
    show();
    const first = screen.getByRole("region", { name: /First day/ });
    expect(within(first).queryByText("Weather on the first day")).toBeNull();
    expect(within(first).getByText("Courtyard Hotel")).toBeInTheDocument();
  });

  it("shows no First day card when it has no legs, no hotel and no weather", () => {
    s.hasWeather = false;
    s.data = { ...firstDay([]), days: [{ date: "2026-11-08", city: "lisbon", title: "Arrive", stops: [] }], hotels: [], transport: [] };
    show();
    expect(screen.queryByRole("region", { name: /First day/ })).toBeNull();
  });

  it("shows a follower no list", () => {
    s.traveler = false;
    show();
    expect(screen.queryByRole("region", { name: /^Before we go/ })).toBeNull();
  });

  it("previews the first day: my legs (not Blair's) in their mode word, the first night's hotel with its local-script address, and the weather", () => {
    show();
    const first = screen.getByRole("region", { name: /First day/ });
    expect(within(first).getByText(/Flight: /)).toBeInTheDocument();
    expect(within(first).getByText(/08:40/)).toBeInTheDocument();
    expect(within(first).queryByText(/22:00/)).toBeNull();
    expect(within(first).getByText("Courtyard Hotel")).toBeInTheDocument();
    expect(within(first).getByText("12 Kahu Street, Otautahi")).not.toHaveAttribute("lang");
    expect(within(first).getByText("weather-2026-11-08")).toBeInTheDocument();
  });

  it.each([
    ["a plan that starts by train", [{ id: "tr-train", kind: "train", date: "2026-11-08", status: "booked", travelers: "all", from_city: "faraway", to_city: "lisbon", depart_time: "08:10", arrive_time: "11:30" }]],
    ["a plan with no legs", []],
  ])("for %s, says nothing of flying or landing (S-F6)", (_name, legs) => {
    s.data = firstDay(legs);
    s.daysUntil = 1;
    s.rows = [row({ id: "h1", title: "Courtyard Hotel", act: "bookBefore", date: "2026-11-08", forDate: { what: "checkIn", date: "2026-11-08" } })];
    show();
    expect(document.body.textContent).not.toMatch(/\bfl(y|ies|ight|ew)\b|\bland(s|ing)?\b/i);
    expect(screen.queryAllByText(/^Train: /)).toHaveLength(legs.length ? 1 : 0);
  });

  it("ends with a quiet line of the pages that are not tabs, for phones only: no tiles repeating the navigation (roadmap D.10)", () => {
    show();
    const links = screen.getByRole("navigation", { name: "The rest of the plan" });
    expect(within(links).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/bookings", "/budget", "/backlog"]);
    expect(links).toHaveClass("lg:hidden");
    expect(within(links).queryAllByRole("link").filter((a) => a.classList.contains("card"))).toEqual([]);
  });
});
