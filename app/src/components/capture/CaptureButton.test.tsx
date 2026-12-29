// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  people: { isFamily: false, isTraveler: true, me: { name: "Blair" } } as PeopleData,
  track: vi.fn(),
  journal: vi.fn(),
  spend: vi.fn(),
  explore: vi.fn(),
  mode: "planning" as string,
}));
vi.mock("@/lib/people", () => ({ usePeople: () => m.people } satisfies PeopleMock));
vi.mock("@/lib/track", () => ({ track: m.track }));
vi.mock("@/components/journal/PhotoButton", () => ({ openJournalComposer: m.journal }));
vi.mock("@/components/explore/QuickAdd", () => ({ openQuickAdd: m.explore }));
vi.mock("@/components/spend/PaidButton", () => ({ openSpendDialog: m.spend }));
vi.mock("@/components/Dialog", () => ({ Dialog: ({ open, title, children }: { open: boolean; title: string; children: React.ReactNode }) => (open ? <div role="dialog" aria-label={title}>{children}</div> : null) }));
vi.mock("@/lib/phase", () => ({ usePhase: () => ({ mode: m.mode }) }));
vi.mock("@/lib/clock", () => ({ useToday: () => "2026-11-13" }));
vi.mock("@/components/family/CheckInButton", () => ({ CheckInButton: ({ onDone }: { onDone: () => void }) => <button type="button" onClick={onDone}>check-in form</button> }));
vi.mock("@/components/capture/EventForm", () => ({ EventForm: ({ onDone }: { onDone: () => void }) => <button type="button" onClick={onDone}>event form</button> }));
vi.mock("@/components/collab/BacklogComposer", () => ({ BacklogComposer: ({ onAdded, heading }: { onAdded: () => void; heading: string }) => <button type="button" onClick={onAdded}>composer:{heading}</button> }));

import { CaptureButton } from "./CaptureButton";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

beforeEach(() => {
  m.people = { isFamily: false, isTraveler: true, me: { name: "Blair" } };
  m.mode = "planning";
  for (const f of [m.track, m.journal, m.spend, m.explore]) f.mockReset();
});
afterEach(cleanup);

describe("CaptureButton", () => {
  const choices = () => screen.getAllByRole("listitem").map((li) => li.querySelector("span span")?.textContent);

  it("follows the trip: planning offers ideas, the trip the day's things, after only photos and spends", () => {
    render(<CaptureButton variant="header" />);
    fireEvent.click(screen.getByRole("button", { name: "Add to the trip" }));
    expect(m.track).toHaveBeenCalledWith("capture.open");
    expect(choices()).toEqual(["Link or idea", "Add to Explore", "Event on a day", "Spend", "Photo or note"]);
    cleanup();
    for (const [mode, want] of [
      ["final-week", ["Link or idea", "Add to Explore", "Event on a day", "Spend", "Photo or note"]],
      ["trip", ["Photo or note", "Spend", "Event on a day", "Add to Explore", "Tell family where you are", "Idea for later"]],
      ["after", ["Photo or note", "Spend"]],
    ] as const) {
      m.mode = mode;
      render(<CaptureButton variant="header" />);
      fireEvent.click(screen.getByRole("button", { name: "Add to the trip" }));
      expect(choices()).toEqual(want);
      cleanup();
    }
  });

  it("Event on a day opens its form in the sheet, and only travelers who can write are offered it", () => {
    render(<CaptureButton variant="sidebar" />);
    fireEvent.click(screen.getByRole("button", { name: "Add to the trip" }));
    fireEvent.click(screen.getByRole("button", { name: /Event on a day/ }));
    expect(m.track).toHaveBeenCalledWith("capture.pick", { detail: "event" });
    expect(screen.getByRole("dialog", { name: "Add an event" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "event form" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    cleanup();
    for (const people of [{ isFamily: false, isTraveler: false, me: { name: "Blair" } }, { isFamily: false, isTraveler: true, readOnly: true, me: { name: "Blair" } }]) {
      m.people = people;
      render(<CaptureButton variant="sidebar" />);
      fireEvent.click(screen.getByRole("button", { name: "Add to the trip" }));
      expect(choices()).not.toContain("Event on a day");
      cleanup();
    }
  });

  it("an idea opens the idea composer; on the trip the check-in opens its form; each closes the sheet when done", () => {
    render(<CaptureButton variant="sidebar" />);
    fireEvent.click(screen.getByRole("button", { name: "Add to the trip" }));
    fireEvent.click(screen.getByRole("button", { name: /Link or idea/ }));
    expect(m.track).toHaveBeenCalledWith("capture.pick", { detail: "link" });
    fireEvent.click(screen.getByRole("button", { name: /composer:Add an idea/ }));
    expect(screen.queryByRole("dialog")).toBeNull();
    m.mode = "trip";
    cleanup();
    render(<CaptureButton variant="sidebar" />);
    fireEvent.click(screen.getByRole("button", { name: "Add to the trip" }));
    fireEvent.click(screen.getByRole("button", { name: /Tell family where you are/ }));
    expect(screen.getByRole("dialog", { name: "Tell family where you are" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "check-in form" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Photo and Spend hand over to the other dialogs", () => {
    render(<CaptureButton variant="header" />);
    fireEvent.click(screen.getByRole("button", { name: "Add to the trip" }));
    fireEvent.click(screen.getByRole("button", { name: /Photo/ }));
    expect(m.journal).toHaveBeenCalledWith({});
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add to the trip" }));
    fireEvent.click(screen.getByRole("button", { name: /Spend/ }));
    expect(m.spend).toHaveBeenCalledWith({});
    expect(m.track).toHaveBeenCalledWith("capture.pick", { detail: "spend" });
  });

  it("Add to Explore closes the sheet and opens the Explore add form; the odd last tile spans the row", () => {
    render(<CaptureButton variant="header" />);
    fireEvent.click(screen.getByRole("button", { name: "Add to the trip" }));
    fireEvent.click(screen.getByRole("button", { name: /Add to Explore/ }));
    expect(m.track).toHaveBeenCalledWith("capture.pick", { detail: "explore" });
    expect(m.explore).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    cleanup();
    // Planning offers five: the fifth takes the whole row. On the trip there are six, and no tile spans.
    render(<CaptureButton variant="header" />);
    fireEvent.click(screen.getByRole("button", { name: "Add to the trip" }));
    expect(screen.getAllByRole("listitem").map((li) => li.className.includes("col-span-2"))).toEqual([false, false, false, false, true]);
    cleanup();
    m.mode = "trip";
    render(<CaptureButton variant="header" />);
    fireEvent.click(screen.getByRole("button", { name: "Add to the trip" }));
    expect(screen.getAllByRole("listitem").some((li) => li.className.includes("col-span-2"))).toBe(false);
  });

  it("does not offer Add to Explore to someone who cannot write", () => {
    m.people = { isFamily: false, readOnly: true, me: { name: "Blair" } };
    render(<CaptureButton variant="header" />);
    fireEvent.click(screen.getByRole("button", { name: "Add to the trip" }));
    expect(choices()).toEqual(["Link or idea", "Spend", "Photo or note"]);
  });

  it("is not there for family or a preview", () => {
    m.people = { isFamily: true, me: null };
    const { container, rerender } = render(<CaptureButton variant="header" />);
    expect(container.innerHTML).toBe("");
    m.people = { isFamily: false, me: { name: "Blair", preview: true } };
    rerender(<CaptureButton variant="header" />);
    expect(container.innerHTML).toBe("");
  });
});
