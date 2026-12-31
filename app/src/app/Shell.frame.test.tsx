// @vitest-environment jsdom
/**
 * The frame around every page after the navigation review (docs/evidence/navigation/README.md): the laptop sidebar's rows by
 * phase and role, its foot in words (Help, Feedback, Settings; no appearance shortcut, no "Drop an idea"), and a follower's
 * way to Settings in words on a phone. The rows themselves are app/nav.test.ts; this is what is drawn.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContentMock, ContentResult, PeopleData, PeopleMock } from "@/test/typed-mocks";

type Role = "owner" | "traveler" | "follower" | "loading";
let role: Role = "traveler";
let pending = 0;
const openFeedback = vi.fn();
function people() {
  const family = role === "follower";
  const viewer = role === "loading" ? null : { name: family ? "Mum" : "Blair", email: "x@example.com", admin: role === "owner" || undefined, portal_url: "https://portal.example.test/" };
  return { isFamily: family, isTraveler: !family && !!viewer, viewer, me: family ? null : viewer, connection: role === "loading" ? ("loading" as const) : ("online" as const) } satisfies PeopleData;
}
vi.mock("@/lib/people", async (orig) => ({ ...(await orig<typeof import("@/lib/people")>()), usePeople: () => people(), useOptionalPeople: () => people() } satisfies PeopleMock));
vi.mock("@/lib/content", () => ({ useContent: () => ({ data: { transport: [], changesets: [], pages: [] }, status: "ready" } satisfies ContentResult) } satisfies ContentMock));
vi.mock("@/components/collab/NavBadge", () => ({ usePendingApprovals: () => pending, CountBadge: ({ n }: { n: number }) => (n ? <span data-testid="count">{n}</span> : null) }));
vi.mock("@/components/journal/JournalActivityBadge", () => ({ JournalActivityBadge: () => null }));
vi.mock("@/components/capture/CaptureButton", () => ({ CaptureButton: ({ variant }: { variant: string }) => <button type="button">{variant === "sidebar" ? "Add" : "Add to the trip"}</button> }));
vi.mock("@/components/FeedbackHost", () => ({ useFeedback: () => openFeedback, FeedbackProvider: ({ children }: { children: React.ReactNode }) => children }));

const { HeaderAdd } = await import("@/components/HeaderAdd");
const { MobileHeader, Sidebar } = await import("./Shell");

const at = (date: string) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${date}T12:00:00+13:00`));
};
const DAYS = { planning: "2026-12-03", "final-week": "2027-02-05", trip: "2027-02-11", after: "2027-02-18" } as const;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  role = "traveler";
  pending = 0;
  openFeedback.mockClear();
});

const sidebar = (active: string | null = "/", path = "/") =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Sidebar active={active} />
    </MemoryRouter>,
  );
const main = () => within(screen.getByRole("navigation", { name: "Main" }));
const rows = () => main().getAllByRole("link").map((a) => a.textContent);

describe("the laptop sidebar", () => {
  it.each([
    ["planning", ["Home", "Days", "Documents", "Prepare", "Bookings", "Trip", "Explore"]],
    ["final-week", ["Home", "Days", "Documents", "Prepare", "Bookings", "Trip", "Explore"]],
    ["trip", ["Home", "Days", "Documents", "Map", "Spend", "Trip", "Explore"]],
    ["after", ["Home", "Days", "Journal", "Spend", "Trip", "Explore", "Past planning"]],
  ] as const)("%s: Home, Days, the two shortcuts, then the hubs as full rows", (mode, want) => {
    at(DAYS[mode]);
    sidebar();
    expect(rows()).toEqual(want);
    // Explore is a row like the others (it was a 12px heading): a link with its icon, to its hub.
    const explore = main().getByRole("link", { name: "Explore" });
    expect(explore).toHaveAttribute("href", "/explore");
    expect(explore.className).toContain("h-10");
    expect(explore.querySelector("svg")).not.toBeNull();
    // One Trip, no Together heading opening the same page, and nothing that only drops an idea.
    expect(main().getAllByRole("link", { name: "Trip" })).toHaveLength(1);
    expect(screen.queryByText("Together")).toBeNull();
    expect(screen.queryByText("Drop an idea")).toBeNull();
    expect(screen.getByRole("button", { name: "Add" })).toBeInTheDocument();
  });

  it("lights the hub for a page listed on it, and says so to a screen reader", () => {
    at(DAYS.planning);
    sidebar("/explore", "/hotels");
    expect(main().getByRole("link", { name: "Explore" })).toHaveAttribute("aria-current", "true");
    cleanup();
    sidebar("/explore", "/explore");
    expect(main().getByRole("link", { name: "Explore" })).toHaveAttribute("aria-current", "page");
    expect(main().getAllByRole("link").filter((a) => a.hasAttribute("aria-current"))).toHaveLength(1);
  });

  it("the foot says Help, Feedback and Settings in words; there is no appearance shortcut", () => {
    at(DAYS.planning);
    sidebar();
    const side = within(screen.getByRole("complementary", { name: "Sidebar" }));
    expect(side.getByRole("link", { name: "Help" })).toHaveAttribute("href", "https://portal.example.test/help");
    expect(side.getByRole("link", { name: /^Settings/ })).toHaveAttribute("href", "/settings");
    expect(side.getByRole("link", { name: /^Settings/ })).toHaveTextContent("Blair");
    const feedback = side.getByRole("button", { name: "Feedback" });
    expect(feedback).toHaveAttribute("title", "Report a problem with the app or suggest an improvement (Alt + Shift + F)");
    fireEvent.click(feedback);
    expect(openFeedback).toHaveBeenCalledWith(true);
    expect(side.queryByRole("button", { name: /Appearance/ })).toBeNull();
    expect(document.querySelector("[data-icon-only]")).toBeNull();
  });

  it("Settings is lit across its whole area", () => {
    at(DAYS.planning);
    sidebar("/settings", "/settings/display");
    expect(screen.getByRole("link", { name: /^Settings/ })).toHaveAttribute("aria-current", "true");
    expect(main().getAllByRole("link").filter((a) => a.hasAttribute("aria-current"))).toEqual([]);
  });

  it("answers waiting for this person are counted on the row that leads to Approvals: Trip, and Past planning after the trip", () => {
    pending = 2;
    at(DAYS.trip);
    sidebar();
    expect(within(main().getByRole("link", { name: /^Trip/ })).getByTestId("count")).toHaveTextContent("2");
    cleanup();
    at(DAYS.after);
    sidebar();
    expect(within(main().getByRole("link", { name: /^Past planning/ })).getByTestId("count")).toHaveTextContent("2");
    expect(within(main().getByRole("link", { name: /^Trip/ })).queryByTestId("count")).toBeNull();
  });

  it("a follower: their four places (Keepsake after the Map once the trip is over), and the same foot, in words", () => {
    role = "follower";
    at(DAYS.trip);
    sidebar();
    expect(rows()).toEqual(["Now", "Days", "Journal", "Map"]);
    const side = within(screen.getByRole("complementary", { name: "Sidebar" }));
    expect(side.getByText("Following this trip")).toBeInTheDocument();
    expect(side.getByRole("link", { name: "Help" })).toBeInTheDocument();
    expect(side.getByRole("button", { name: "Feedback" })).toBeInTheDocument();
    expect(side.getByRole("link", { name: /^Settings/ })).toHaveTextContent("Mum");
    cleanup();
    at(DAYS.after);
    sidebar();
    expect(rows()).toEqual(["Now", "Days", "Journal", "Map", "Keepsake"]);
  });

  it("while it is not yet known who is signed in: the travelers' rows, no name, and the plain status", () => {
    role = "loading";
    at(DAYS.planning);
    sidebar();
    expect(rows()).toEqual(["Home", "Days", "Documents", "Prepare", "Bookings", "Trip", "Explore"]);
    expect(screen.getByText("Connecting…")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Settings" })).toBeInTheDocument();
  });
});

describe("the phone header's way to Settings", () => {
  const header = (add = true) =>
    render(
      <MemoryRouter>
        <MobileHeader add={add} />
      </MemoryRouter>,
    );
  it("a traveler: the avatar (Settings is also a named row in More), beside Add and Search", () => {
    header();
    expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute("data-icon-only", "account");
    expect(screen.getByRole("button", { name: "Add to the trip" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Search" })).toBeInTheDocument();
  });
  it("with the Add button switched off the header keeps Search and Settings", () => {
    header(false);
    expect(screen.queryByRole("button", { name: "Add to the trip" })).toBeNull();
    expect(screen.getByRole("link", { name: "Settings" })).toBeInTheDocument();
  });
  it("a follower, who has no More tab: the word Settings, not an avatar to interpret", () => {
    role = "follower";
    header(false);
    const link = screen.getByRole("link", { name: "Settings" });
    expect(link).toHaveTextContent("Settings");
    expect(link).not.toHaveAttribute("data-icon-only");
    expect(link).not.toHaveAttribute("aria-label");
  });
});

describe("a page's own + in the phone header", () => {
  it("takes the place of the app's Add, and does the page's one thing", () => {
    const add = vi.fn();
    render(<MemoryRouter initialEntries={["/spend"]}><MobileHeader add={false} /><HeaderAdd label="Add a spend" onClick={add} /></MemoryRouter>);
    const header = within(screen.getByRole("banner"));
    expect(header.queryByRole("button", { name: "Add to the trip" })).toBeNull();
    fireEvent.click(header.getByRole("button", { name: "Add a spend" }));
    expect(add).toHaveBeenCalledOnce();
  });
});
