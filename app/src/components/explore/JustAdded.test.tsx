// @vitest-environment jsdom
/**
 * An Explore option added by hand shows in its list at once with a plain mark, "New · details coming", until the routine has filled
 * it in; with no coordinates the mark also says it is not on the map yet. The mark is read from the people layer's `explore_added`
 * (src/shared/explore-added.ts), in the list's card and in the item's sheet, where it can already take reactions.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ExploreAdded } from "@/shared/explore-added";
import type { CardItem } from "../itemView";

const h = vi.hoisted(() => ({ added: [] as NonNullable<PeopleData["state"]>["explore_added"], isFamily: false }));

/** The people layer as a list of cards needs it: nobody has reacted, commented or booked anything. */
const people = () =>
  new Proxy(
    { isFamily: h.isFamily, isTraveler: !h.isFamily, readOnly: h.isFamily, online: true, me: { name: "Alex" }, itemOwners: new Map(), state: { backlog: [], explore_added: h.added }, isMe: () => false, myVote: () => 0 } satisfies PeopleData as Record<string, unknown>,
    { get: (target, prop: string) => (prop in target ? target[prop] : () => []) },
  );
vi.mock("@/lib/people", async (orig) => ({ ...(await orig<typeof import("@/lib/people")>()), usePeople: () => people(), useOptionalPeople: () => people() } satisfies PeopleMock));
vi.mock("@/lib/content", async (orig) => ({ ...(await orig<typeof import("@/lib/content")>()), useContent: () => ({ data: { destinations: [], hotels: [], restaurants: [], experiences: [], shopping: [], transport: [], days: [], images: {}, pages: [] }, status: "ready", reload: () => {} } satisfies ContentResult) } satisfies ContentMock));
vi.mock("@/lib/read-only", () => ({ explainReadOnly: () => {} }));
vi.mock("@/lib/feedback-item", () => ({ useOpenItemForFeedback: () => {} }));
vi.mock("@/components/CommentThread", () => ({ CommentThread: () => null }));
vi.mock("@/components/family/ItemPosts", () => ({ ItemPosts: () => null }));

import { ItemCard } from "../ItemCard";
import { JustAdded } from "./JustAdded";
import type { ContentMock, ContentResult, PeopleData, PeopleMock } from "@/test/typed-mocks";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
});
afterEach(() => {
  cleanup();
  h.added = [];
  h.isFamily = false;
});

const noodles: CardItem = { id: "corner-noodles", status: "suggested", name_en: "Corner Noodles", city: "lisbon", lat: 41.4, lng: 2.17 };
const cafe: CardItem = { id: "no-pin-cafe", status: "suggested", name_en: "No Pin Cafe", city: "lisbon" };
const diner: CardItem = { id: "old-diner", status: "suggested", name_en: "Old Diner", city: "lisbon", lat: 41.5, lng: 2.2 };
const entry = (id: string, details_coming = true): ExploreAdded => ({ id, kind: "restaurant", details_coming });
const list = (items: CardItem[], onLocate?: () => void) =>
  render(
    <MemoryRouter>
      {items.map((item) => (
        <ItemCard key={item.id} item={item} kind="restaurant" onLocate={onLocate} />
      ))}
    </MemoryRouter>,
  );
/** One coordinate of the two, as a half-filled row can hold: no place on the map. */
const halfPin: CardItem = { id: "half-pin", status: "suggested", name_en: "Half Pin", city: "lisbon", lat: 41.4 };
const card = (id: string) => within(document.getElementById(id) as HTMLElement);

describe("the Explore list shows an option added by hand at once, with its mark", () => {
  it("marks the new ones, says when one is not on the map yet, and leaves the others as they were", () => {
    h.added = [entry("corner-noodles"), entry("no-pin-cafe")];
    list([diner, noodles, cafe]);
    expect(card("corner-noodles").getByText("New · details coming")).toBeTruthy();
    expect(card("no-pin-cafe").getByText("New · details coming · not on the map yet")).toBeTruthy();
    expect(card("old-diner").queryByText(/details coming/)).toBeNull();
  });

  it("is never colour alone: a small mark before the words", () => {
    h.added = [entry("corner-noodles")];
    list([noodles]);
    expect(card("corner-noodles").getByText("New · details coming").querySelector("svg")).not.toBeNull();
  });

  it("the mark clears once the routine has filled the option in, whether or not it has been published", () => {
    h.added = [entry("corner-noodles", false)];
    list([noodles]);
    expect(card("corner-noodles").queryByText(/details coming/)).toBeNull();
  });

  it("the item's sheet says it in a sentence, above the reactions it can already take", () => {
    h.added = [entry("no-pin-cafe")];
    list([cafe]);
    fireEvent.click(card("no-pin-cafe").getByRole("button", { name: /No Pin Cafe/ }));
    const sheet = within(screen.getByRole("dialog"));
    expect(sheet.getByText("Just added. Its details are still being filled in, and it is not on the map yet.")).toBeTruthy();
    expect(sheet.getByRole("button", { name: /Top pick/ })).toBeTruthy();
  });
});

describe("one test of \"is it on the map\" for the mark and for the sheet's map action", () => {
  it("with one coordinate of the two, the mark says not on the map yet and the sheet offers no Show on map", () => {
    h.added = [entry("half-pin")];
    list([halfPin], () => {});
    expect(card("half-pin").getByText("New · details coming · not on the map yet")).toBeTruthy();
    fireEvent.click(card("half-pin").getByRole("button", { name: /Half Pin/ }));
    const sheet = within(screen.getByRole("dialog"));
    expect(sheet.getByText("Just added. Its details are still being filled in, and it is not on the map yet.")).toBeTruthy();
    expect(sheet.queryByRole("button", { name: "Show on map" })).toBeNull();
  });

  it("with both, the mark says nothing of the map and the sheet offers Show on map", () => {
    h.added = [entry("corner-noodles")];
    list([noodles], () => {});
    fireEvent.click(card("corner-noodles").getByRole("button", { name: /Corner Noodles/ }));
    const sheet = within(screen.getByRole("dialog"));
    expect(sheet.getByText("Just added. Its details are still being filled in.")).toBeTruthy();
    expect(sheet.getByRole("button", { name: "Show on map" })).toBeTruthy();
  });
});

describe("JustAdded", () => {
  it("renders nothing for an option nobody added by hand, and nothing without a people layer's list", () => {
    const { container } = render(<JustAdded item={noodles} />);
    expect(container.innerHTML).toBe("");
  });

  it("says the plotted and the unplotted sentence", () => {
    h.added = [entry("corner-noodles"), entry("no-pin-cafe")];
    render(
      <>
        <JustAdded item={noodles} sentence />
        <JustAdded item={cafe} sentence />
      </>,
    );
    expect(screen.getByText("Just added. Its details are still being filled in.")).toBeTruthy();
    expect(screen.getByText("Just added. Its details are still being filled in, and it is not on the map yet.")).toBeTruthy();
  });
});
