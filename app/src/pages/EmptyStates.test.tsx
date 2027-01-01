// @vitest-environment jsdom
/**
 * D.12: each page with nothing in it, as an owner, a traveler and a follower. It says what will appear there and offers at most one
 * next step, the one this person can take; a follower is never offered an action, and the filters and the header's own button wait.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EmptyRole } from "@/lib/empty-role";
import { tripSettings } from "@/shared/trip-settings";
import type { Availability } from "@/shared/availability";
import { emptyPeople, EMPTY_ROLES } from "@/test/empty-people";

const role = vi.hoisted(() => ({ value: "traveler" as EmptyRole }));
const empty = vi.hoisted(() => ({
  posts: [] as unknown[],
  availability: [] as Availability[],
  data: {
    generatedAt: "2027-01-25T00:00:00Z",
    trip: { start: "2027-05-01", end: "2027-05-10" },
    transport: [], hotels: [], images: {}, experiences: [], restaurants: [], shopping: [], places: [], destinations: [], days: [], changesets: [],
  },
}));

vi.mock("@/lib/people", async (orig) => ({
  ...(await orig<typeof import("@/lib/people")>()),
  usePeople: () => {
    const people = emptyPeople(role.value);
    return { ...people, state: { ...people.state, availability: empty.availability }, commentsFor: () => [], isMe: () => false } satisfies PeopleData;
  },
  useOptionalPeople: () => emptyPeople(role.value),
} satisfies PeopleMock));
vi.mock("@/lib/content", async (orig) => ({
  ...(await orig<typeof import("@/lib/content")>()),
  useContent: () => ({ data: empty.data, status: "ready", reload: () => {} } satisfies ContentResult),
  usePage: () => ({ page: { html: "" }, pages: [], status: "ready", reload: () => {} } satisfies PageResult),
} satisfies ContentMock));
vi.mock("@/lib/switches", async (orig) => {
  const real = await orig<typeof import("@/lib/switches")>();
  return { ...real, useSwitch: (name: Parameters<typeof real.useSwitch>[0]) => real.useSwitch(name) || name === "page-words" };
});
vi.mock("@/lib/journal", () => ({ useJournal: () => ({ posts: empty.posts, seen: { feed: null, activity: null }, waiting: [], failed: false, canCompose: role.value !== "follower", delivery: { state: "idle" } }) }));
vi.mock("@/lib/journal-composer", () => ({ openJournalComposer: () => {}, useJournalComposer: () => ({ available: true, composing: false, open: false }) }));
vi.mock("@/components/journal/JournalComposerHost", () => ({ reopenJournalDraft: () => {} }));
vi.mock("@/components/NotifyPrompt", () => ({ NotifyPrompt: () => null }));
vi.mock("@/lib/phase", () => ({ usePhase: () => ({ mode: "after" }) }));
vi.mock("@/lib/use-recap", () => ({
  useRecap: () => ({
    data: empty.data,
    status: "ready",
    reload: () => {},
    days: [{ date: "2027-05-01", city: "", title: "", stops: [] }, { date: "2027-05-02", city: "", title: "", stops: [] }],
    presence: { checkins: [], outcomes: [] },
    shared: [],
  }),
}));
vi.mock("@/lib/nights", async (orig) => ({ ...(await orig<typeof import("@/lib/nights")>()), nightsOf: () => ({ runs: [] }) }));
vi.mock("@/components/Map", () => ({ MapSkeleton: () => null, TripMap: () => <div data-testid="map" /> }));
vi.mock("@/components/explore/ViewToggle", () => ({ useMedia: () => false, useIsDesktop: () => false }));

vi.mock("@/components/prepare/usePrep", () => ({ usePrep: () => ({ myTasks: [], isDone: () => false, loaded: true }) }));

import { NeedsAction } from "@/components/home/HomePlanning";
import { MemberList } from "@/components/members/MemberList";
import BacklogPage from "./BacklogPage";
import FamilyDaysPage from "./FamilyDaysPage";
import ItineraryPage from "./ItineraryPage";
import DecisionsPage from "./DecisionsPage";
import JournalPage from "./JournalPage";
import KeepsakePage from "./KeepsakePage";
import MapPage from "./MapPage";
import { installFixtureSettings } from "@/test/trip-settings";
import type { ContentMock, ContentResult, PageResult, PeopleData, PeopleMock } from "@/test/typed-mocks";

afterEach(() => {
  cleanup();
  empty.availability = [];
});

const show = (page: React.ReactNode) =>
  render(
    <MemoryRouter>
      {page}
    </MemoryRouter>,
  );
/** What the person can do from the empty block itself: its links and buttons. */
const steps = (container: HTMLElement) => within(container).queryAllByRole("link").concat(within(container).queryAllByRole("button"));

describe.each(EMPTY_ROLES)("an empty trip, as %s", (who) => {
  const reads = (name: RegExp) => screen.getByText(name).closest("div")!.parentElement!;
  const only = (expected: string[]) => (container: HTMLElement) => {
    expect(steps(container).map((s) => s.textContent?.trim())).toEqual(expected);
  };

  it("Journal: says no posts yet, with one button for a person who can post, and none for a follower; no second Post button", () => {
    role.value = who;
    show(<JournalPage />);
    expect(screen.getByText("No posts yet")).toBeTruthy();
    only(who === "follower" ? [] : ["Write the first post"])(reads(/^No posts yet$/));
    // The header's own "+ Post" waits until there is a post: the page holds the empty block's button and nothing else.
    expect(screen.queryAllByRole("button")).toHaveLength(who === "follower" ? 0 : 1);
  });

  it("Decisions: one empty page for nothing decided and nothing open, no 'Roadmap'", () => {
    role.value = who;
    show(<DecisionsPage />);
    expect(screen.getAllByText("Nothing decided or waiting yet")).toHaveLength(1);
    expect(screen.queryByText(/roadmap/i)).toBeNull();
    expect(screen.queryByText("Open questions")).toBeNull();
    only(who === "follower" ? [] : ["Drop an idea"])(reads(/^Nothing decided or waiting yet$/));
  });

  it("Keepsake: one empty block instead of identical empty days; the steps are the person's own", () => {
    role.value = who;
    show(<KeepsakePage />);
    expect(screen.getByText("Nothing has been written down yet")).toBeTruthy();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryAllByRole("article")).toHaveLength(0);
    only(who === "follower" ? [] : ["Write a post"])(reads(/^Nothing has been written down yet$/));
  });

  it("Map: no map and no 'layers' until something is picked; the step is the person's own", () => {
    role.value = who;
    show(<MapPage />);
    expect(screen.getByText("Nothing on the map yet")).toBeTruthy();
    expect(screen.queryByTestId("map")).toBeNull();
    expect(screen.queryByText(/layers/i)).toBeNull();
    only(who === "owner" ? ["Add a place"] : who === "traveler" ? ["Drop an idea"] : [])(reads(/^Nothing on the map yet$/));
  });

  it("Ideas: no filters, tabs or search over an empty list, and no button (the box above is the step)", () => {
    role.value = who;
    show(<BacklogPage />);
    expect(screen.getByText("No ideas yet")).toBeTruthy();
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByRole("button", { name: /filter/i })).toBeNull();
    expect(screen.queryByText("Everyone's")).toBeNull();
    only([])(reads(/^No ideas yet$/));
  });

  it("Days: one empty block, not a card for every date; the step is the person's own", () => {
    role.value = who;
    show(who === "follower" ? <FamilyDaysPage /> : <ItineraryPage />);
    expect(screen.getAllByText("The days are not planned yet")).toHaveLength(1);
    expect(screen.queryByText("To be planned")).toBeNull();
    only(who === "owner" ? ["Plan the days"] : who === "traveler" ? ["Drop an idea"] : [])(reads(/^The days are not planned yet$/));
  });

  it("Home: a new trip's 'needs action' block does not say it is all caught up, and offers one step", () => {
    role.value = who;
    show(<NeedsAction beforeTrip />);
    expect(screen.queryByText(/all caught up/i)).toBeNull();
    expect(screen.getByText("Nothing to book yet")).toBeTruthy();
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });
});

it("People: an empty section does not repeat its count, and says what to do", () => {
  role.value = "owner";
  const members = [{ user_id: "u1", name: "Alex", role: "owner", email: "alex@example.com" }] as never;
  const api = {} as never;
  render(<MemoryRouter><MemberList members={members} myRole="owner" myName="Alex" myId="u1" api={api} fam={{ state: null } as never} /></MemoryRouter>);
  expect(screen.getByText("No travelers yet. Invite them above.")).toBeTruthy();
  expect(screen.getByText("No followers yet. Invite them above.")).toBeTruthy();
  expect(screen.queryByText("0 people")).toBeNull();
});

it.each(["traveler", "follower"] as const)("opens the calendar of a blank published itinerary as a %s", (who) => {
  role.value = who;
  empty.availability = [{ id: "av-1", user_id: "u1", user: "Alex", date: tripSettings().dates.start, start: "12:30", end: "17:00", reason: "Work", created_at: "", updated_at: "" }];
  show(who === "traveler" ? <ItineraryPage /> : <FamilyDaysPage />);
  fireEvent.click(screen.getByRole("radio", { name: "Calendar" }));
  expect(screen.getByRole("heading", { name: "Trip calendar" })).toBeInTheDocument();
  if (who === "traveler") {
    expect(document.querySelector("[data-away]")).toHaveAccessibleName(/Alex unavailable on .*12:30 to 17:00: Work/);
  } else {
    expect(document.querySelector("[data-away]")).toBeNull();
  }
  fireEvent.click(screen.getByRole("radio", { name: "List" }));
  expect(screen.getByText("The days are not planned yet")).toBeInTheDocument();
});

it("shows the trip's own word beside a page's title, a follower's Days included", () => {
  installFixtureSettings({ localScript: { lang: "ja", driverPhrase: "x", pageWords: { itinerary: "日程", map: "地図" } } });
  try {
    for (const [who, page, word] of [["follower", <FamilyDaysPage key="d" />, "日程"], ["traveler", <ItineraryPage key="i" />, "日程"], ["traveler", <MapPage key="m" />, "地図"]] as const) {
      role.value = who;
      show(page);
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(word);
      cleanup();
    }
  } finally {
    installFixtureSettings();
  }
});
