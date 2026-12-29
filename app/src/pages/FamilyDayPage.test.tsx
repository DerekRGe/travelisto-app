// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JournalPost } from "@/shared/api";

// 10 Feb, trip time: 09:00 and 10:00 stops.
const NINE = Date.UTC(2027, 1, 9, 20, 0);
const data: ContentData = {
  transport: [],
  hotels: [],
  images: { x: { file: "temple.jpg" }, m: { file: "museum.jpg" } },
  experiences: [],
  restaurants: [],
  shopping: [],
  places: [],
  days: [
    { date: "2027-02-09", city: "lisbon", title: "Day one", stops: [{ time: "09:00", title: "Temple", ref: "x" }] },
    { date: "2027-02-10", city: "lisbon", title: "Day two", stops: [{ time: "09:00", title: "Temple", ref: "x" }, { time: "10:00", title: "Museum", ref: "m" }, { time: "11:00", title: "Temple again", ref: "x" }, { time: "12:00", title: "Lunch" }] },
  ],
};
type Loaded = { data: ContentData | undefined; status: "ready"; reload: () => void } | { data: undefined; status: "error"; reload: () => void };
const content = vi.hoisted(() => ({ value: { data: undefined, status: "ready", reload: () => {} } as Loaded }));
const posts = vi.hoisted(() => ({ value: [] as unknown[] }));
const presence = vi.hoisted(() => ({ value: { checkins: [], outcomes: [] } as unknown }));
vi.mock("@/lib/family-presence", async (orig) => ({ ...(await orig<typeof import("@/lib/family-presence")>()), usePresence: () => presence.value }));
vi.mock("@/lib/content", () => ({ useContent: () => content.value } satisfies ContentMock));
vi.mock("@/lib/items", () => ({ useCities: () => [], cityName: () => ({ en: "" }), citySlug: (s?: string) => s ?? "" } satisfies ItemsMock));
vi.mock("@/lib/journal", () => ({ useJournal: () => ({ posts: posts.value }) }));
vi.mock("@/lib/people", () => ({ usePeople: () => ({ viewer: {}, accountGeneration: 0 } satisfies PeopleData), useOptionalPeople: () => ({ isFamily: true } satisfies PeopleData) } satisfies PeopleMock));
vi.mock("@/components/family/Tonight", () => ({ Tonight: () => null }));
vi.mock("@/components/family/JournalPostCard", () => ({ JournalPostCard: ({ post }: { post: JournalPost }) => <div data-testid="post">{post.id}</div> }));

import FamilyDayPage from "./FamilyDayPage";
import type { ContentData, ContentMock, ItemsMock, PeopleData, PeopleMock } from "@/test/typed-mocks";

const show = (date = "2027-02-10") =>
  render(
    <MemoryRouter initialEntries={[`/itinerary/${date}`]}>
      <Routes>
        <Route path="/itinerary/:date" element={<FamilyDayPage />} />
      </Routes>
    </MemoryRouter>,
  );
const post = (id: string, trip_date: string, item?: string) => ({ id, trip_date, item: item ? { id: item, kind: "experience", name: item } : null });

beforeEach(() => {
  content.value = { data, status: "ready", reload: () => {} };
  posts.value = [];
  presence.value = { checkins: [], outcomes: [] };
  vi.useFakeTimers();
  vi.setSystemTime(NINE + 60_000);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("FamilyDayPage", () => {
  it("shows the clock as the plan only, and a traveler's confirmation as fact", () => {
    show();
    // 09:00 has passed by the clock, but nothing confirms it.
    expect(screen.queryByText("They went")).toBeNull();
    expect(document.querySelectorAll("[data-status]")).toHaveLength(0);
    // The planned-times note is said once, on Now, not on every day (O-F30).
    expect(screen.queryByText(/planned times/)).toBeNull();
    presence.value = { checkins: [], outcomes: [{ stop_key: "2027-02-10~x", outcome: "done", at: "2027-02-09T21:00:00Z" }] };
    cleanup();
    show();
    expect(screen.getAllByText("They went").length).toBeGreaterThan(0);
  });

  it("doesn't tick on its own", () => {
    const { unmount } = show();
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps a post on its own day when a place is on two days", () => {
    posts.value = [post("other-day", "2027-02-09", "x"), post("today", "2027-02-10", "m")];
    show();
    expect(screen.getAllByTestId("post").map((p) => p.textContent)).toEqual(["today"]);
  });

  it("shows a repeated stop's post once, and keeps the day's other posts in the feed", () => {
    posts.value = [post("on-temple", "2027-02-10", "x"), post("loose", "2027-02-10"), post("other-item", "2027-02-10", "not-a-stop")];
    show();
    const seen = screen.getAllByTestId("post").map((p) => p.textContent).sort();
    expect(seen).toEqual(["loose", "on-temple", "other-item"]);
  });

  it("a failed load offers Retry rather than an endless skeleton, and Retry reloads", () => {
    const reload = vi.fn();
    content.value = { data: undefined, status: "error", reload };
    const { rerender } = show();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(reload).toHaveBeenCalledOnce();
    content.value = { data, status: "ready", reload };
    rerender(
      <MemoryRouter initialEntries={["/itinerary/2027-02-10"]}>
        <Routes>
          <Route path="/itinerary/:date" element={<FamilyDayPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByText("Day two")).toBeTruthy();
  });

  it("keeps the last copy on screen when a refresh failed, and offers Retry", () => {
    content.value = { data, status: "ready", stale: true, reload: vi.fn() } as never;
    show();
    expect(screen.getByText("Day two")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
});

describe("FamilyDayPage after the trip", () => {
  beforeEach(() => {
    vi.setSystemTime(Date.UTC(2027, 1, 18, 4, 0));
  });
  it("shows what happened, no stock plan photo, and the rest as one planned line", () => {
    presence.value = { checkins: [], outcomes: [{ stop_key: "2027-02-10~x", outcome: "done", at: "2027-02-09T21:00:00Z" }] };
    show();
    expect(screen.getByText("Temple")).toBeTruthy();
    expect(screen.queryByText("Museum")).toBeNull();
    expect(screen.getByText(/^Planned: Museum, Temple again, Lunch/)).toBeTruthy();
    expect(document.querySelector("img")).toBeNull();
    expect(screen.queryByText(/No photos/)).toBeNull();
  });
  it("keeps a post on a stop nobody marked, in the day's feed", () => {
    posts.value = [{ ...post("on-museum", "2027-02-10", "m"), photos: ["p"] }];
    show();
    expect(screen.getAllByTestId("post").map((p) => p.textContent)).toEqual(["on-museum"]);
  });
});
