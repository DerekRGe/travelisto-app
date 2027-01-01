// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const D = "2027-02-11";
const people = vi.hoisted(() => ({ value: {} as PeopleData }));
const tracked = vi.hoisted(() => vi.fn());
const data = vi.hoisted(() => ({
  generatedAt: "2027-02-10T00:00:00Z",
  destinations: [],
  hotels: [
    { id: "h-tk", name_en: "Lakeside Lodge", city: "sintra", status: "chosen", lat: -44.0, lng: 170.48 },
    { id: "h-mid", name_en: "Airport Inn", city: "midhaven", status: "chosen" },
  ],
  restaurants: [{ id: "r-kohan", name_en: "Kohan", city: "sintra", status: "chosen", lat: -44.0, lng: 170.48 }],
  shopping: [],
  experiences: [{ id: "x-church", name_en: "Church of the Good Shepherd", city: "sintra", kind: "sight", status: "chosen", lat: -44.0, lng: 170.49 }],
  transport: [{ id: "t-nz5120", kind: "flight", travelers: "all", date: "2027-02-12", from_city: "lisbon", to_city: "midhaven", from_place: "Lisbon Airport", to_place: "Midhaven Airport", from_lat: -43.49, from_lng: 172.53, number: "NZ5120", depart_time: "08:40", status: "booked" }],
  places: [],
  images: {},
  days: [
    {
      date: "2027-02-11",
      city: "sintra",
      title: "The lake and the church",
      overnight: "h-tk",
      stops: [
        { time: "09:00", title: "Church of the Good Shepherd", kind: "sight", ref: "x-church" },
        { title: "Coffee by the lake", kind: "free" },
        { time: "12:30", title: "Lunch: Kohan (book ahead)", kind: "meal", ref: "r-kohan" },
      ],
    },
    {
      date: "2027-02-12",
      city: "lisbon",
      title: "To Midhaven",
      overnight: "h-mid",
      stops: [
        { time: "08:40", title: "NZ5120 to Midhaven", kind: "transport", ref: "t-nz5120" },
        { time: "13:00", title: "Belém riverside walk", kind: "free" },
      ],
    },
  ],
} satisfies ContentData));

vi.mock("@/lib/content", () => ({ useContent: () => ({ data, status: "ready", reload: vi.fn() } satisfies ContentResult) } satisfies ContentMock));
vi.mock("@/lib/people", () => ({ usePeople: () => people.value, useOptionalPeople: () => people.value } satisfies PeopleMock));
// What is still to book comes from the one list (lib/before-trip.ts); here, whatever the test puts in it.
const left = vi.hoisted(() => ({ toBook: [] as unknown[] }));
vi.mock("@/lib/before-trip", async (orig) => ({ ...(await orig<typeof import("@/lib/before-trip")>()), useBeforeTrip: () => ({ rows: [], toBook: left.toBook, ready: true }) }));
vi.mock("@/lib/track", () => ({ track: tracked }));
vi.mock("@/lib/items", async (orig) => ({ ...(await orig<typeof import("@/lib/items")>()), useCities: () => [] } satisfies ItemsMock));
// Below the fold, tested on their own.
vi.mock("@/components/spend/TodayPaidPrompts", () => ({ TodayPaidPrompts: () => null }));
vi.mock("@/components/collab/YourIdeas", () => ({ YourIdeas: () => null }));
vi.mock("@/components/home/HomePlanning", () => ({ NeedsAction: () => null, GroupQuestions: () => null }));
vi.mock("@/components/home/Family", () => ({ FamilyRequests: () => null }));
vi.mock("@/components/home/WrapUpCard", () => ({ WrapUpCard: () => null })); // the wrap-up card has its own tests
vi.mock("@/components/itinerary/Weather", () => ({ DayWeather: () => <span data-testid="weather" />, WeatherChip: () => <span data-testid="weather" /> }));
// The card has its own tests (NewInExplore.test.tsx): here, where this Home puts it, and in which form.
vi.mock("@/components/home/NewInExplore", () => ({ NewInExplore: ({ compact }: { compact?: boolean }) => <a href="/explore" data-testid="new-in-explore" data-compact={String(!!compact)}>New in Explore</a> }));
vi.mock("@/components/family/TripRibbon", () => ({ TripRibbon: () => null }));
// The whole-trip map has its own tests (JourneyMap, family-map): here only where Home puts it.
vi.mock("@/components/family/JourneyMap", () => ({ JourneyMap: ({ data: d }: { data: { transport: { id: string }[] } }) => <div data-testid="trip-map" data-legs={d.transport.map((l) => l.id).join(",")} /> }));
vi.mock("@/components/family/CheckInButton", () => ({ CheckInButton: () => null }));
vi.mock("@/lib/journal-social", () => ({ useJournalActivity: () => ({ newPosts: 0, reactions: 0, replies: 0, total: 0 }) }));
vi.mock("@/components/journal/PhotoButton", () => ({ PhotoButton: ({ itemId }: { itemId?: string }) => <button type="button" data-item={itemId}>Photo</button> }));

import { wentCheckInWrite } from "@/lib/people-writes";
import { HomeTrip } from "./HomeTrip";
import { inFarEastZone } from "../../test/trip-settings";
import type { BookingsData, ContentData, ContentMock, ContentResult, ItemsMock, PeopleData, PeopleMock } from "@/test/typed-mocks";

inFarEastZone();

const setStopOutcome = vi.fn();
const write = vi.fn();
const bookings: Record<string, BookingsData> = {};
const at = (iso: string) => vi.setSystemTime(new Date(iso));
const show = () =>
  render(
    <MemoryRouter>
      <HomeTrip />
    </MemoryRouter>,
  );
const card = () => screen.getByRole("region", { name: /^(Now|Next|Tonight)/ });

beforeEach(() => {
  left.toBook = [];
  vi.useFakeTimers({ toFake: ["Date"] });
  setStopOutcome.mockReset().mockResolvedValue(undefined);
  write.mockReset().mockResolvedValue({ queued: false });
  for (const k of Object.keys(bookings)) delete bookings[k];
  people.value = {
    isTraveler: true,
    isFamily: false,
    readOnly: false,
    myName: "Alex",
    me: {},
    state: { checkins: [] },
    stopOrders: new Map(),
    stopEdits: [],
    stopOutcomes: new Map(),
    setStopOutcome,
    write,
    bookingsFor: (id: string) => bookings[id] ?? [],
    commentsFor: () => [],
  };
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.setAttribute("open", ""); } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute("open"); } });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

describe("HomeTrip by time of day", () => {
  it("before the first stop: Next is the temple, with the four actions", () => {
    at("2027-02-10T19:30:00Z"); // 08:30 on the trip's clock
    show();
    const c = card();
    expect(c).toHaveTextContent(/^Next 09:00/);
    expect(within(c).getByRole("heading", { level: 2 })).toHaveTextContent("Church of the Good Shepherd");
    for (const name of ["Directions", "We went to Church of the Good Shepherd", "Paid", "Photo"]) expect(within(c).getByRole("button", { name })).toBeInTheDocument();
  });

  it("with `clear-pages`, Next shows the place's photo beside its name: never a logo, and nothing while it has none (issue 43)", () => {
    at("2027-02-10T19:30:00Z");
    const shown = (image: object | undefined, on = true) => {
      people.value = { ...people.value, viewer: { switches: { "clear-pages": on } } } as PeopleData;
      Object.assign(data, { images: image ? { "x-church": image } : {} });
      show();
      const src = card().querySelector("img")?.getAttribute("src");
      cleanup();
      return src;
    };
    try {
      expect(shown({ file: "0123456789ab", credit: "Photo: A. Person" })).toBe("/api/img/0123456789ab-t.webp");
      expect(shown({ file: "0123456789ab", kind: "logo" })).toBeUndefined();
      expect(shown(undefined)).toBeUndefined();
      expect(shown({ file: "0123456789ab" }, false)).toBeUndefined();
    } finally {
      Object.assign(data, { images: {} });
    }
  });

  it("leads with the whole trip's map, then the day's card (decided 2026-12-14)", () => {
    at("2027-02-10T19:30:00Z"); // 08:30
    show();
    expect(screen.getByTestId("trip-map").compareDocumentPosition(card()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("puts on the map only the journeys family follow: a booked flight, not a shortlisted or rejected one", () => {
    const saved = data.transport;
    data.transport = [...saved, { ...saved[0], id: "t-maybe", status: "shortlisted" }, { ...saved[0], id: "t-no", status: "rejected" }] as typeof saved;
    try {
      at("2027-02-10T19:30:00Z");
      show();
      expect(screen.getByTestId("trip-map")).toHaveAttribute("data-legs", "t-nz5120");
    } finally {
      data.transport = saved;
    }
  });

  it("says what is new in Explore in its compact form, after today's own business (decided 2026-12-10)", () => {
    at("2027-02-10T19:30:00Z"); // 08:30
    show();
    const news = screen.getByTestId("new-in-explore");
    expect(news).toHaveAttribute("data-compact", "true");
    expect(news.previousElementSibling).toContainElement(screen.getByTestId("weather"));
    expect(card().compareDocumentPosition(news) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("the card's stop is not listed again: the rest of today starts after it, and the card says nothing of what follows (roadmap D.10, S-F23)", () => {
    at("2027-02-10T19:30:00Z"); // 08:30
    show();
    expect(card()).not.toHaveTextContent(/Then|Coffee by the lake/);
    const rest = screen.getByRole("region", { name: /Rest of today/ });
    expect(within(rest).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["·Coffee by the lake", "12:30Lunch: Kohan"]);
  });

  it("the stop whose time has come is Now, and the untimed stop after it is next in line", () => {
    at("2027-02-10T20:15:00Z"); // 09:15
    show();
    expect(card()).toHaveTextContent(/^Now 09:00/);
    const rest = screen.getByRole("region", { name: /Rest of today/ });
    expect(within(rest).getAllByRole("listitem")[0]).toHaveTextContent("Coffee by the lakeNext");
  });

  it("a stop marked Went is never next", () => {
    at("2027-02-10T20:15:00Z");
    people.value = { ...people.value, stopOutcomes: new Map([[`${D}~x-church`, { stop_key: `${D}~x-church`, outcome: "done" as const }], [`${D}~n1`, { stop_key: `${D}~n1`, outcome: "skipped" as const }]]) };
    show();
    expect(within(card()).getByRole("heading", { level: 2 })).toHaveTextContent("Lunch: Kohan");
    // Nothing is left after lunch: the rest of today is tonight's bed and tomorrow.
    const rest = screen.getByRole("region", { name: /Rest of today/ });
    expect(within(rest).queryAllByRole("listitem")).toEqual([]);
    expect(within(rest).getByRole("link", { name: "Lakeside Lodge" })).toBeInTheDocument();
  });

  it("Went marks the stop for everyone and tells family, in one queued write; Skip is behind Change…", () => {
    at("2027-02-10T20:15:00Z");
    show();
    expect(within(card()).queryByRole("button", { name: /^(We're here|Skip)/ })).toBeNull();
    fireEvent.click(within(card()).getByRole("button", { name: "We went to Church of the Good Shepherd" }));
    expect(write).toHaveBeenCalledWith(wentCheckInWrite, { stop_key: `${D}~x-church`, checkin: expect.objectContaining({ date: D, stop_key: `${D}~x-church` }) }, expect.anything());
    fireEvent.click(within(card()).getByRole("button", { name: "Change Church of the Good Shepherd" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Skip" }));
    expect(setStopOutcome).toHaveBeenLastCalledWith(`${D}~x-church`, "skipped", expect.anything());
  });

  it("Directions opens for this stop, not a guess", () => {
    at("2027-02-10T23:40:00Z"); // 12:40: lunch is now
    show();
    fireEvent.click(within(card()).getByRole("button", { name: "Directions" }));
    expect(tracked).toHaveBeenCalledWith("home.next_directions");
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Kohan");
  });

  it("after the last stop: Tonight, with the hotel to show a driver", () => {
    at("2027-02-11T09:00:00Z"); // 22:00
    show();
    const c = card();
    expect(c).toHaveTextContent(/^Tonight/);
    expect(c).toHaveTextContent("Lakeside Lodge");
  });

  it("with stops still to come, the rest of today ends with tonight's bed and Directions", () => {
    at("2027-02-10T19:30:00Z"); // 08:30
    show();
    const rest = screen.getByRole("region", { name: /^Rest of today/ });
    expect(within(rest).getByRole("link", { name: "Lakeside Lodge" })).toHaveAttribute("href", expect.stringContaining("h-tk"));
    expect(within(rest).getByRole("button", { name: "Directions to Lakeside Lodge" })).toBeInTheDocument();
  });

  it("tomorrow names the day, its first and last stop, and where we sleep when the bed changes", () => {
    at("2027-02-10T19:30:00Z");
    show();
    const link = screen.getByRole("link", { name: /^Tomorrow/ });
    expect(link).toHaveAttribute("href", "/itinerary/2027-02-12");
    expect(link).toHaveTextContent("To Midhaven");
    expect(link).toHaveTextContent("First stop: 08:40 · NZ5120 to Midhaven");
    expect(link).toHaveTextContent("Last stop: 13:00 · Belém riverside walk");
    expect(link).toHaveTextContent("Sleep at Airport Inn");
  });

  it("on a travel day: the leg, where it leaves from, and the booking reference to copy", () => {
    at("2027-02-11T19:00:00Z"); // 08:00
    bookings["t-nz5120"] = [
      { id: "b1", target_id: "t-nz5120", user: "Alex", confirmation_ref: "E12345", created_at: "" },
      { id: "b2", target_id: "t-nz5120", user: "Blair", confirmation_ref: "E67890", created_at: "" },
    ];
    show();
    const c = card();
    expect(c).toHaveTextContent("Leaves 08:40");
    expect(c).toHaveTextContent("NZ5120 · Lisbon Airport → Midhaven Airport");
    expect(within(c).getByRole("button", { name: "Copy booking reference E12345" })).toBeInTheDocument();
    expect(within(c).getByRole("button", { name: "Copy booking reference E67890" })).toBeInTheDocument();
    expect(within(c).getByRole("link", { name: /Open the booking/ })).toHaveAttribute("href", "/bookings?open=t-nz5120");
  });
});

describe("HomeTrip: still to book (roadmap D.8, S-F5)", () => {
  it('says "Book by" with its date, in the same words as every other list, never a bare "Book by"', () => {
    at("2027-02-11T08:00:00+13:00");
    left.toBook = [
      {
        entry: { id: "x-tour", kind: "experience", name_en: "Sintra coast tour", status: "chosen", item: { date: "2027-02-13", book_by: "2027-02-12" } },
        due: "2027-02-12",
        dueKind: "deadline",
        sortKey: "2027-02-12",
        maybe: false,
      },
    ];
    show();
    const row = screen.getByRole("link", { name: /1 thing still to book/ });
    expect(row).toHaveTextContent("Next: Sintra coast tour · Book by Fri 12 Feb");
  });

  it("with `clear-pages`: the day it opens while that is ahead, else the day it is for, and no book-by date", () => {
    at("2027-02-11T08:00:00+13:00");
    people.value = { ...people.value, viewer: { switches: { "clear-pages": true } } } as PeopleData;
    const next = (kind: string, item: object, due: string, dueKind: string) => {
      left.toBook = [{ entry: { id: "x", kind, name_en: "The one", status: "chosen", item }, due, dueKind, sortKey: due, maybe: false }];
      show();
      const text = screen.getByRole("link", { name: /1 thing still to book/ }).textContent;
      cleanup();
      return text;
    };
    expect(next("experience", { date: "2027-02-13", booking_opens: "2027-02-12", book_by: "2027-02-13" }, "2027-02-13", "deadline")).toContain("The one · Opens Fri 12 Feb");
    expect(next("experience", { date: "2027-02-13", book_by: "2027-02-12" }, "2027-02-12", "deadline")).toContain("The one · On Sat 13 Feb");
    expect(next("hotel", { check_in: "2027-02-12" }, "2027-02-12", "date")).toContain("The one · Check-in Fri 12 Feb");
  });
});

describe("HomeTrip: another traveler's own journey (decided 2026-12-14)", () => {
  const solo = { id: "t-solo", kind: "flight", status: "booked", travelers: "Blair", traveler_ids: ["acct-blair"], date: D, from_city: "faraway", to_city: "sintra", from_place: "Faraway Airport", to_place: "Sintra Airport", number: "TT9", depart_time: "10:00" };
  const stop = { time: "10:00", title: "Faraway Airport: TT9 to Sintra", kind: "transport", ref: "t-solo" };
  beforeEach(() => {
    data.transport.push(solo as never);
    data.days[0].stops.splice(1, 0, stop as never);
    people.value = { ...people.value, me: { id: "acct-alex", name: "Alex" } };
  });
  afterEach(() => {
    data.transport.splice(data.transport.indexOf(solo as never), 1);
    data.days[0].stops.splice(data.days[0].stops.indexOf(stop as never), 1);
  });

  it("is not my next stop nor in my rest of today: it has its own card under the traveler's name", () => {
    at("2027-02-11T08:00:00+13:00");
    show();
    expect(card()).toHaveTextContent("Church of the Good Shepherd");
    expect(card()).not.toHaveTextContent("TT9");
    const rest = screen.getByRole("region", { name: /^Rest of today/ });
    expect(rest).not.toHaveTextContent("TT9");
    const theirs = screen.getByRole("region", { name: "Blair today" });
    expect(theirs).toHaveTextContent("Next");
    expect(theirs).toHaveTextContent("Leaves 10:00");
    expect(theirs).toHaveTextContent("Faraway Airport: TT9 to Sintra");
  });

  it("tomorrow's first stop is mine, not another traveler's journey", () => {
    const early = { time: "06:00", title: "Faraway Airport: TT9 onwards", kind: "transport", ref: "t-solo" };
    const late = { time: "20:00", title: "Sintra Airport: TT9 lands", kind: "transport", ref: "t-solo" };
    data.days[1].stops.unshift(early as never);
    data.days[1].stops.push(late as never);
    try {
      at("2027-02-11T08:00:00+13:00");
      show();
      const link = screen.getByRole("link", { name: /^Tomorrow/ });
      expect(link).toHaveTextContent("First stop: 08:40 · NZ5120 to Midhaven");
      expect(link).toHaveTextContent("Last stop: 13:00 · Belém riverside walk");
    } finally {
      data.days[1].stops.shift();
      data.days[1].stops.pop();
    }
  });

  it("for the traveler on it, it is their own next stop, and nothing is apart", () => {
    people.value = { ...people.value, me: { id: "acct-blair", name: "Blair" } };
    at("2027-02-11T09:30:00+13:00");
    show();
    expect(card()).toHaveTextContent("Church of the Good Shepherd");
    expect(screen.getByRole("region", { name: /^Rest of today/ })).toHaveTextContent("Faraway Airport: TT9 to Sintra");
    expect(screen.queryByRole("region", { name: /^(Alex|Blair).* today$/ })).toBeNull();
  });
});
