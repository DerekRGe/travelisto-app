// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JournalPost } from "@/shared/api";
import { DayPosts, ItemPosts } from "./ItemPosts";
import { inFarEastZone } from "../../test/trip-settings";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

inFarEastZone();

const journal = vi.hoisted(() => ({ posts: [] as JournalPost[] }));
const people = vi.hoisted(() => ({ readOnly: false as boolean, viewer: {}, accountGeneration: 0 } satisfies PeopleData));
vi.mock("@/lib/journal", () => ({ useJournal: () => journal }));
vi.mock("@/lib/people", () => ({ usePeople: () => people } satisfies PeopleMock));
vi.mock("./JournalPostCard", () => ({
  JournalPostCard: ({ post, onItem }: { post: JournalPost; onItem?: string }) => (
    <div data-testid="post" data-on-item={onItem}>{post.id}</div>
  ),
  useMoveToComment: () => () => undefined,
}));

/** Noon on the trip's clock on this date. */
const nzNoon = (date: string) => vi.setSystemTime(new Date(`${date}T12:00:00+13:00`));

const post = (id: string, trip_date: string, itemId?: string): JournalPost => ({
  id,
  trip_date,
  items: itemId ? [{ id: itemId, kind: "experience", name: itemId }] : [],
  item: itemId ? { id: itemId, kind: "experience", name: itemId } : null,
  author: "Alex",
  kind: null,
  body: id,
  travelers_only: false,
  created_at: `${trip_date}T12:00:00Z`,
  mine: false,
  photos: [],
});
const visiblePosts = () => screen.queryAllByTestId("post").map((p) => p.textContent);

beforeEach(() => {
  journal.posts = [];
  people.readOnly = false;
  vi.useFakeTimers({ toFake: ["Date"] });
  nzNoon("2027-02-14");
});
afterEach(() => {
  vi.useRealTimers();
});

describe("DayPosts", () => {
  it("keeps repeated stop references on their filed day when navigating between days", () => {
    journal.posts = [
      post("first-visit", "2027-02-13", "repeated-stop"),
      post("second-visit", "2027-02-14", "repeated-stop"),
      post("unlinked", "2027-02-14"),
      post("other-item", "2027-02-14", "not-a-stop"),
    ];
    const { rerender } = render(<DayPosts date="2027-02-13" />);
    expect(visiblePosts()).toEqual(["first-visit"]);

    rerender(<DayPosts date="2027-02-14" />);
    expect(visiblePosts()).toEqual(["second-visit", "unlinked", "other-item"]);

    rerender(<DayPosts date="2027-02-13" />);
    expect(visiblePosts()).toEqual(["first-visit"]);
  });

  it("omits the section when all posts belong to other dates", () => {
    journal.posts = [post("previous-day", "2027-02-13", "repeated-stop")];
    const { container } = render(<DayPosts date="2027-02-14" />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("ItemPosts", () => {
  it("preserves an item's history across dates while prefilling the current day for new posts", () => {
    journal.posts = [
      post("first-visit", "2027-02-13", "repeated-stop"),
      post("second-visit", "2027-02-14", "repeated-stop"),
      post("unlinked", "2027-02-14"),
      post("other-item", "2027-02-14", "other-stop"),
    ];
    render(<MemoryRouter><ItemPosts itemId="repeated-stop" date="2027-02-14" /></MemoryRouter>);
    expect(visiblePosts()).toEqual(["first-visit", "second-visit"]);
    expect(screen.getAllByTestId("post").every((p) => p.dataset.onItem === "repeated-stop")).toBe(true);
    const href = screen.getByRole("link").getAttribute("href")!;
    const params = new URL(href, "https://example.test").searchParams;
    expect(params.get("item")).toBe("repeated-stop");
    expect(params.get("date")).toBe("2027-02-14");
  });

  it("shows a post about several items on each of them", () => {
    const both = { ...post("dinner-and-show", "2027-02-14", "cruise"), items: [{ id: "cruise", kind: "restaurant" as const, name: "Cruise" }, { id: "museum", kind: "experience" as const, name: "Museum" }] };
    journal.posts = [both];
    const { rerender } = render(<MemoryRouter><ItemPosts itemId="cruise" date="2027-02-14" /></MemoryRouter>);
    expect(visiblePosts()).toEqual(["dinner-and-show"]);
    rerender(<MemoryRouter><ItemPosts itemId="museum" date="2027-02-14" /></MemoryRouter>);
    expect(visiblePosts()).toEqual(["dinner-and-show"]);
    expect(screen.getByTestId("post").dataset.onItem).toBe("museum");
  });

  it("offers posting only from the item's day on the trip's clock onward", () => {
    nzNoon("2027-02-10");
    const { container, rerender } = render(<MemoryRouter><ItemPosts itemId="cruise" date="2027-02-11" /></MemoryRouter>);
    expect(container).toBeEmptyDOMElement();
    rerender(<MemoryRouter><ItemPosts itemId="cruise" date="2027-02-10" /></MemoryRouter>);
    expect(screen.getByRole("link", { name: /Journal about this/i })).toBeTruthy();
  });

  it("uses the trip's date, not the viewer's", () => {
    // 11:30 on the 17th in UTC is already the 18th on the trip's clock (UTC+13).
    vi.setSystemTime(new Date("2027-02-10T11:30:00Z"));
    render(<MemoryRouter><ItemPosts itemId="cruise" date="2027-02-11" /></MemoryRouter>);
    expect(screen.getByRole("link", { name: /Journal about this/i })).toBeTruthy();
  });

  it("an undated item opens for posting once the trip starts", () => {
    nzNoon("2027-02-08");
    const { container, rerender } = render(<MemoryRouter><ItemPosts itemId="hotel" /></MemoryRouter>);
    expect(container).toBeEmptyDOMElement();
    nzNoon("2027-02-09");
    rerender(<MemoryRouter><ItemPosts itemId="hotel" key="again" /></MemoryRouter>);
    expect(screen.getByRole("link", { name: /Journal about this/i })).toBeTruthy();
  });

  it("still shows earlier posts when posting isn't open, and never offers it when read-only (family view)", () => {
    nzNoon("2027-02-03");
    journal.posts = [post("planning-note", "2027-02-12", "cruise")];
    render(<MemoryRouter><ItemPosts itemId="cruise" date="2027-02-12" /></MemoryRouter>);
    expect(visiblePosts()).toEqual(["planning-note"]);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("hides the link for read-only viewers even on the day", () => {
    people.readOnly = true;
    const { container } = render(<MemoryRouter><ItemPosts itemId="cruise" date="2027-02-14" /></MemoryRouter>);
    expect(container).toBeEmptyDOMElement();
  });
});
