// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const settle = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
const recap = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
const markPaid = vi.hoisted(() => vi.fn());
vi.mock("@/lib/settle-up", () => ({ useSettleUp: () => settle.value }));
vi.mock("@/lib/use-recap", () => ({ useRecap: () => recap.value }));
vi.mock("@/lib/journal-social", () => ({ useJournalActivity: () => ({ newPosts: 0, reactions: 2, replies: 1, total: 3 }) }));
vi.mock("@/lib/phase", () => ({ usePhase: () => ({ mode: "after", end: "2026-11-21" }) }));
vi.mock("@/lib/trip", () => ({ useToday: () => "2026-11-28" }));
vi.mock("@/lib/switches", async (orig) => {
  const real = await orig<typeof import("@/lib/switches")>();
  return { ...real, useSwitch: (name: Parameters<typeof real.useSwitch>[0]) => real.useSwitch(name) || name === "page-words" };
});
const CITIES: CitiesData = [
  { slug: "lisbon", name_en: "Lisbon", name_local: "\u5317\u4eac", order: 1, status: "chosen", lat: 39.9, lng: 116.4, arrive: "2026-11-16", depart: "2026-11-18", nights: 2, stays: [{ city: "lisbon", checkIn: "2026-11-16", checkOut: "2026-11-18", nights: 2 }] },
  { slug: "lagos", name_en: "Lagos", name_local: "\u897f\u5b89", order: 2, status: "chosen", lat: 34.3, lng: 108.9 },
];
const cities = vi.hoisted(() => ({ value: null as CitiesData | null }));
vi.mock("@/lib/items", async (orig) => ({
  ...(await orig<typeof import("@/lib/items")>()),
  useCities: () => cities.value ?? CITIES,
} satisfies ItemsMock));
// The map itself needs a real layout engine (e2e covers it); here it only carries the heading.
vi.mock("@/components/home/RouteHeroMap", () => ({ RouteHeroMap: ({ children, route }: { children: React.ReactNode; route: unknown[] }) => <div data-testid="route-map" data-stops={route.length}>{children}</div> }));
vi.mock("@/components/keepsake/KeepsakePhotos", () => ({
  KeepsakeViewer: ({ view }: { view: { list: { id: string }[]; index: number } | null }) => (view ? <div role="dialog">{`${view.index + 1} of ${view.list.length}`}</div> : null),
}));
vi.mock("@/components/home/Family", () => ({ FamilyRequests: () => <section aria-label="Family to approve" /> }));
vi.mock("@/components/journal/PhotoButton", () => ({ PhotoButton: ({ date }: { date: string }) => <button type="button">add-{date}</button> }));

import { HomeAfter } from "./HomeAfter";
import { installFixtureSettings } from "@/test/trip-settings";
import type { CitiesData, ItemsMock } from "@/test/typed-mocks";

const day = (date: string, city = "lisbon") => ({ date, city, title: date, stops: [] });
const post = (id: string, trip_date: string, photos: string[], over: Record<string, unknown> = {}) => ({ id, author: "Blair", trip_date, created_at: `${trip_date}T09:00:00Z`, photos, travelers_only: false, items: [], ...over });
const base = { loaded: true, me: "Alex", label: (who: string) => who, money: (v: number) => `¥${v}`, whole: (v: number) => `¥${Math.round(v)}`, spent: 3000, perPerson: 1000, canMark: true, markPaid };

function setRecap(posts: ReturnType<typeof post>[]) {
  recap.value = {
    data: { transport: [], trip: { start: "2026-11-16", end: "2026-11-19" } },
    days: [day("2026-11-16"), day("2026-11-17"), day("2026-11-18", "lagos"), day("2026-11-19", "lagos")],
    presence: { checkins: [], outcomes: [{ stop_key: "x", outcome: "done", at: "2026-11-16T01:00:00Z" }] },
    posts,
    shared: posts.filter((p) => !p.travelers_only),
    loaded: true,
    people: { viewer: { preview: false } },
  };
}

beforeEach(() => setRecap([post("p1", "2026-11-16", ["a", "b"], { travelers_only: true })]));
afterEach(() => {
  cleanup();
  markPaid.mockReset();
});

const show = () =>
  render(
    <MemoryRouter>
      <HomeAfter />
    </MemoryRouter>,
  );

describe("HomeAfter: the route we travelled", () => {
  it("opens on the route map with Home again and the trip in one line", () => {
    settle.value = { ...base, transfers: [] };
    show();
    const map = screen.getByTestId("route-map");
    expect(map).toHaveAttribute("data-stops", "2");
    expect(within(map).getByRole("heading", { level: 1, name: "Home again" })).toBeInTheDocument();
    expect(map).toHaveTextContent("16–19 Nov 2026 · 4 days · 2 cities");
    expect(map.compareDocumentPosition(screen.getByRole("region", { name: "Your balance" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it("puts the trip's own word for Home after the trip before the title, not the one for Home before it", () => {
    installFixtureSettings({ localScript: { lang: "ja", driverPhrase: "x", pageWords: { home: "旅先", "home-after": "ただいま" } } });
    settle.value = { ...base, transfers: [] };
    show();
    expect(screen.getByRole("heading", { level: 1, name: "Home again" }).textContent).toBe("ただいまHome again");
    installFixtureSettings();
  });
  it("puts the Keepsake before the money: the balance follows it (S-F21)", () => {
    settle.value = { ...base, transfers: [{ from: "Alex", to: "Casey", amount: 420 }] };
    show();
    const keepsake = screen.getByRole("link", { name: /Keepsake/ });
    expect(keepsake.compareDocumentPosition(screen.getByRole("region", { name: "Your balance" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("HomeAfter: family waiting for approval", () => {
  it("still shows them, under the balance (relatives are added after the trip too)", () => {
    settle.value = { ...base, transfers: [] };
    show();
    const balance = screen.getByRole("region", { name: "Your balance" });
    const requests = screen.getByRole("region", { name: "Family to approve" });
    expect(balance.compareDocumentPosition(requests) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("HomeAfter: my balance", () => {
  it("says what I owe, and marks it paid", () => {
    settle.value = { ...base, transfers: [{ from: "Alex", to: "Casey", amount: 420 }] };
    show();
    expect(screen.getByText("You owe Casey ¥420")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Mark as paid/ }));
    expect(markPaid).toHaveBeenCalledWith({ from: "Alex", to: "Casey", amount: 420 });
    expect(screen.getByRole("link", { name: /See all the spending/ })).toHaveAttribute("href", "/spend");
  });
  it("says what I'm owed", () => {
    settle.value = { ...base, transfers: [{ from: "Blair", to: "Alex", amount: 75.5 }] };
    show();
    expect(screen.getByText("Blair owes you ¥75.5")).toBeInTheDocument();
  });
  it("settled, is one quiet line with the way to Spend, not a card (S-F21)", () => {
    settle.value = { ...base, transfers: [{ from: "Blair", to: "Casey", amount: 10 }] };
    show();
    const balance = screen.getByRole("region", { name: "Your balance" });
    expect(balance).toHaveTextContent("Money's all settled: nobody owes you and you owe nobody.");
    expect(balance).not.toHaveClass("card");
    expect(within(balance).queryByRole("heading")).toBeNull();
    expect(within(balance).getByRole("link", { name: /See all the spending/ })).toHaveAttribute("href", "/spend");
    expect(screen.queryByRole("button", { name: /Mark as paid/ })).toBeNull();
  });
  it("when who owes whom cannot be worked out yet, says so and never that money is settled (Q.3)", () => {
    settle.value = { ...base, transfers: null, unavailable: true, spent: null };
    show();
    const balance = screen.getByRole("region", { name: "Your balance" });
    expect(balance).toHaveTextContent("Settle up can't be worked out yet");
    expect(balance).not.toHaveTextContent("settled");
    expect(within(balance).getByRole("link", { name: /See all the spending/ })).toHaveAttribute("href", "/spend");
    expect(screen.queryByRole("button", { name: /Mark as paid/ })).toBeNull();
  });
});

describe("HomeAfter: the trip's photos", () => {
  beforeEach(() => {
    settle.value = { ...base, transfers: [] };
  });
  it("with none to share yet, is the Keepsake row", () => {
    show();
    expect(screen.queryByRole("region", { name: "Photos from the trip" })).toBeNull();
    expect(screen.getByRole("link", { name: /Keepsake/ })).toHaveAttribute("href", "/keepsake");
  });
  it("shows a few from across the trip, opens the viewer on all of them, and the rest in the Keepsake", () => {
    setRecap([
      post("p1", "2026-11-16", ["a", "b"]),
      post("p2", "2026-11-17", ["c"]),
      post("p3", "2026-11-18", ["d", "e"]),
      post("p4", "2026-11-19", ["f", "g"]),
      post("secret", "2026-11-19", ["h"], { travelers_only: true }),
    ]);
    show();
    const photos = screen.getByRole("region", { name: "Photos from the trip" });
    // Five tiles: four open the viewer, the fifth says how many there are (the Keepsake's: no travelers-only photo).
    const tiles = within(photos).getAllByRole("button", { name: /^Open photo/ });
    expect(tiles).toHaveLength(4);
    expect(within(photos).getByRole("link", { name: "See all 7 photos" })).toHaveAttribute("href", "/keepsake?view=photos");
    expect(within(photos).getByRole("link", { name: "Open the Keepsake" })).toHaveAttribute("href", "/keepsake");
    fireEvent.click(tiles[1]);
    expect(screen.getByRole("dialog")).toHaveTextContent("2 of 7");
  });
  it("with a single photo, shows it alone with no See all tile", () => {
    setRecap([post("p1", "2026-11-16", ["a"])]);
    show();
    const photos = screen.getByRole("region", { name: "Photos from the trip" });
    expect(within(photos).getAllByRole("button", { name: /^Open photo/ })).toHaveLength(1);
    expect(within(photos).queryByRole("link", { name: /See all/ })).toBeNull();
  });
});

describe("HomeAfter: the rest", () => {
  beforeEach(() => {
    settle.value = { ...base, transfers: [] };
  });
  it("tells the trip city by city, with each stay's dates and its photos", () => {
    setRecap([post("p1", "2026-11-16", ["a", "b"]), post("p2", "2026-11-18", ["c"])]);
    show();
    const chapters = within(screen.getByRole("region", { name: "City by city" })).getAllByRole("link");
    expect(chapters.map((l) => l.getAttribute("href"))).toEqual(["/itinerary/2026-11-16", "/itinerary/2026-11-18"]);
    expect(chapters[0]).toHaveTextContent("Lisbon\u5317\u4eac16–18 Nov · 2 nights2 photos");
    // A city with no stay dates falls back to the days filed under it.
    expect(chapters[1]).toHaveTextContent("Lagos\u897f\u5b8918–19 Nov · 2 days1 photo");
  });
  it("a city with no photo shows its local name, or with none its initial: never a blank square (S-F20)", () => {
    cities.value = CITIES.map((c) => (c.slug === "lagos" ? { ...c, name_local: "" } : c));
    try {
      setRecap([post("p1", "2026-11-16", [])]);
      show();
      const marks = [...within(screen.getByRole("region", { name: "City by city" })).getAllByRole("link")].map((l) => l.querySelector("[data-cover-mark]"));
      expect(marks.map((m) => m?.textContent)).toEqual(["北京", "L"]);
      expect(marks[1]).not.toHaveAttribute("lang");
    } finally {
      cities.value = null;
    }
  });
  it("shows the trip in numbers, with money per person", () => {
    show();
    const nums = screen.getByRole("region", { name: "The trip in numbers" });
    expect(nums).toHaveTextContent("Photos2");
    expect(nums).toHaveTextContent("Spent each¥1000");
  });
  it("offers photos for days with nothing in the journal, and not for days with a post", () => {
    show();
    expect(screen.getByText("Nothing yet for " + "Tue 17 Nov")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "add-2026-11-17" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "add-2026-11-16" })).toBeNull();
  });
  it("says what family did, links the archive, and asks for nothing to book or vote on", () => {
    show();
    expect(screen.getByText("2 new reactions · 1 new reply")).toBeInTheDocument();
    for (const to of ["/documents", "/backlog", "/approvals", "/prepare"]) expect(document.querySelector(`a[href="${to}"]`)).not.toBeNull();
    expect(screen.queryByText(/to book|vote/i)).toBeNull();
  });
});
