// @vitest-environment jsdom
/** Issue #76: a traveler saves who is actually going on a to-book item, and puts it back to everyone. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BookingParty, PeopleState } from "@/shared/api";
import { rosterTokens } from "@/lib/roster";
import type { IndexedItem } from "@/lib/items";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const write = vi.fn(async () => ({}));
let saved: BookingParty[] = [];
let traveler = true;
let byHand = false;
vi.mock("@/lib/people", () => ({
  usePeople: () => ({ isTraveler: traveler, readOnly: false, me: { name: "Blair" }, state: { booking_parties: saved, triage: { enabled: false, running: false, by_hand: byHand } }, write } satisfies PeopleData),
} satisfies PeopleMock));
const { PartyControl } = await import("./PartyControl");
const { bookingPartyWrite } = await import("@/lib/booking-party-write");

const hotel = { id: "h-1", kind: "hotel", name_en: "Test Stays", item: {} } as unknown as IndexedItem;
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  saved = [];
  traveler = true;
  byHand = false;
});

describe("who is going", () => {
  it("says everyone until someone changes it, then saves the people picked, by id", () => {
    const [alex, blair, casey] = rosterTokens();
    render(<PartyControl entry={hotel} />);
    expect(screen.getByText("For everyone on it")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Change who's going" }));
    fireEvent.click(screen.getByRole("button", { name: "Alex", pressed: true }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(write).toHaveBeenCalledWith(bookingPartyWrite, { item_id: "h-1", traveler_ids: [blair, casey] }, { toast: "Booking for Blair & Casey" });
    expect(alex).toBeDefined();
  });

  it("shows a saved party and resets it to everyone", () => {
    const [, blair] = rosterTokens();
    saved = [{ item_id: "h-1", traveler_ids: [blair], set_by_id: blair, set_at: "2026-12-01T00:00:00Z" }];
    render(<PartyControl entry={hotel} />);
    expect(screen.getByText("For Blair")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Change who's going" }));
    fireEvent.click(screen.getByRole("button", { name: "Back to everyone on it" }));
    expect(write).toHaveBeenCalledWith(bookingPartyWrite, { item_id: "h-1", traveler_ids: null }, { toast: "Back to everyone on it" });
  });

  it("says a forwarded confirmation is checked only where an assistant runs (roadmap G.9)", () => {
    const { container } = render(<PartyControl entry={hotel} />);
    fireEvent.click(screen.getByRole("button", { name: "Change who's going" }));
    expect(container.textContent).toContain("A forwarded confirmation is checked against them");
    cleanup();
    byHand = true;
    const none = render(<PartyControl entry={hotel} />).container;
    fireEvent.click(screen.getByRole("button", { name: "Change who's going" }));
    expect(none.textContent).toContain("Anyone without a ticket stays on the list.");
    expect(none.textContent).not.toContain("forwarded");
  });

  it("will not save nobody", () => {
    render(<PartyControl entry={hotel} />);
    fireEvent.click(screen.getByRole("button", { name: "Change who's going" }));
    for (const name of ["Alex", "Blair", "Casey"]) fireEvent.click(screen.getByRole("button", { name, pressed: true }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Pick at least one person.");
    expect(write).not.toHaveBeenCalled();
  });

  it("family never see it", () => {
    traveler = false;
    const { container } = render(<PartyControl entry={hotel} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("the queued write", () => {
  const base = { me: { name: "Blair", id: "id-b" }, booking_parties: [] } as unknown as PeopleState;
  it("shows the saved party at once, and its Undo puts back what was there", () => {
    const after = bookingPartyWrite.def.apply(base, { item_id: "h-1", traveler_ids: ["id-b"] }, { user: "Blair" });
    expect(after.booking_parties).toMatchObject([{ item_id: "h-1", traveler_ids: ["id-b"], set_by_id: "id-b" }]);
    expect(bookingPartyWrite.def.inverse?.({ item_id: "h-1", traveler_ids: ["id-b"] }, base, { user: "Blair" })?.args).toEqual({ item_id: "h-1", traveler_ids: null });
    expect(bookingPartyWrite.def.apply(after, { item_id: "h-1", traveler_ids: null }, { user: "Blair" }).booking_parties).toEqual([]);
  });
});
