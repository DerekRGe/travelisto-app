// @vitest-environment jsdom
/** The way between two stops is a note on the timeline's line, not a numbered card (data/README.md → Day file front matter). */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BookingReport } from "@/shared/api";
import type { Day, TransportLeg } from "@/shared/schema";

const people = vi.hoisted(() => ({ value: {} as PeopleData }));
vi.mock("@/lib/people", () => ({ usePeople: () => people.value, useOptionalPeople: () => people.value } satisfies PeopleMock));
vi.mock("@/lib/phase", () => ({ usePhase: () => ({ mode: "planning" }) }));

import { StopTimeline, type StopView } from "./Timeline";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

type Stop = Day["stops"][number];
const drive = { id: "tr-chc-sintra", kind: "car", part_of: "tr-car-chc" } as TransportLeg;
const view = (stop: Stop, extra: Partial<StopView> = {}): StopView => ({ stop, name: stop.title, key: `2027-02-10~${stop.ref}`, ...extra });
const views: StopView[] = [
  view({ time: "09:40", title: "Coffee stop at Dunsandel Store", kind: "meal", ref: "ch-dunsandel-store" }, { leg: "Leave the motel about 09:00. First, about 40 minutes south on State Highway 1.", drive }),
  view({ time: "11:30", title: "Lunch at Barker's", kind: "meal", ref: "gr-barkers" }, { leg: "About 1 h 20 min from Dunsandel." }),
  view({ time: "14:15", title: "Church of the Good Shepherd", kind: "sight", ref: "tk-good-shepherd" }, { leg: "Leave Millbrook about 12:45: about 1½ hours through Fairview. Fuel and a stretch in Fairview if we need them, or carry on." }),
  view({ time: "15:15", title: "Sintra Springs", kind: "activity", ref: "tk-sintra-springs" }, { leg: { mode: "walk", minutes: 12, km: 0.9 } }),
];
const booking = (over: Partial<BookingReport> = {}) => ({ id: "b1", target_id: "tr-car-chc", confirmation_ref: "GO-48213", status: "active", user: "Alex", ...over }) as BookingReport;

beforeEach(() => {
  people.value = { isTraveler: true, readOnly: false, bookingsFor: (id: string) => (id === "tr-car-chc" ? [booking()] : []), commentsFor: () => [], stopEdits: [], state: { checkins: [] } };
});
afterEach(cleanup);

const show = (v = views, onOpen = () => {}) =>
  render(
    <MemoryRouter>
      <StopTimeline stops={v} onOpen={onOpen} />
    </MemoryRouter>,
  );

describe("travel notes between the cards", () => {
  it("numbers only the stops; each drive reads in full between them, the first one above the first card", () => {
    const { container } = show();
    const rows = [...container.querySelectorAll("li")];
    expect(rows).toHaveLength(4);
    expect(rows.map((li) => li.querySelector("[aria-hidden].rounded-full")?.textContent)).toEqual(["1", "2", "3", "4"]);
    const notes = [...container.querySelectorAll("[data-travel-note]")].map((n) => n.textContent);
    expect(notes).toHaveLength(3);
    expect(notes[0]).toContain("Leave the motel about 09:00");
    // The fuel stop is advice inside the note, not a stop of its own.
    expect(notes[2]).toContain("Fuel and a stretch in Fairview if we need them");
    // The note sits before its card, in the same row.
    expect(rows[0].firstElementChild!.querySelector("[data-travel-note]")).not.toBeNull();
    // A map estimate stays a few words.
    expect(within(rows[3]).getByRole("button", { name: /Walk/ })).toHaveTextContent("12 min");
  });

  it("a drive in the hire car shows the hire's booking reference, linked to the booking", () => {
    show();
    const link = screen.getByRole("link", { name: /Hire car booked · GO-48213/ });
    expect(link).toHaveAttribute("href", "/bookings?open=tr-car-chc");
  });

  it("no reference until the hire is booked, and none for family", () => {
    people.value = { ...people.value, bookingsFor: () => [] };
    show();
    expect(screen.queryByText(/Hire car booked/)).toBeNull();
    cleanup();
    people.value = { ...people.value, isTraveler: false, bookingsFor: () => [booking()] };
    show();
    expect(screen.queryByText(/Hire car booked/)).toBeNull();
  });

  it("every note and estimate is a tap target at least 44 px tall (S-F31): the button itself, not a pseudo-element", () => {
    const { container } = show();
    const notes = [...container.querySelectorAll("[data-travel-note] > button")];
    const gaps = screen.getAllByRole("button", { name: /Walk/ });
    expect(notes).toHaveLength(3);
    for (const b of [...notes, ...gaps]) expect(b.className).toMatch(/(^|\s)min-h-11(\s|$)/);
  });

  it("tapping a note opens the stop it leads to", () => {
    const onOpen = vi.fn();
    show(views, onOpen);
    fireEvent.click(screen.getByRole("button", { name: /Getting here: Leave Millbrook/ }));
    expect(onOpen).toHaveBeenCalledWith(2);
  });
});
