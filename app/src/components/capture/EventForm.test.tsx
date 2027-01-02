// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { en } from "@/i18n/en";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const m = vi.hoisted(() => ({
  edit: vi.fn(),
  photo: vi.fn(),
  scope: "near" as "near" | "any",
  today: "2027-02-10",
  byHand: false,
  open: false,
  after: "locked" as "locked" | "admin",
  admin: false,
}));
vi.mock("@/lib/own-photo", () => ({ useStopPhoto: () => m.photo }));
vi.mock("@/lib/switches", () => ({ useSwitch: () => m.open }));
vi.mock("@/components/itinerary/StopEdits", () => ({ useEditWriter: () => ({ edit: m.edit, revert: vi.fn() }) }));
vi.mock("@/lib/people", () => ({ useOptionalPeople: () => ({ state: { triage: { enabled: false, running: false, by_hand: m.byHand } } } as PeopleData), usePeople: () => ({ isTraveler: true, readOnly: false, viewer: { admin: m.admin } } satisfies PeopleData) } satisfies PeopleMock));
vi.mock("@/lib/group-rules", () => ({ useGroupRules: () => ({ proposal_rule: "majority", stop_edits: m.scope, after_trip: m.after }) }));
vi.mock("@/lib/clock", () => ({ useToday: () => m.today }));
vi.mock("@/lib/trip", () => ({
  useTripDays: () => ["2027-02-09", "2027-02-10", "2027-02-11", "2027-02-12", "2027-02-13"].map((date, i) => ({ date, n: i + 1, title: date === "2027-02-11" ? "Harbour day" : undefined })),
}));
vi.mock("@/shared/trip-settings", async (orig) => {
  const real = await orig<typeof import("@/shared/trip-settings")>();
  return { ...real, tripSettings: () => ({ ...real.tripSettings(), dates: { ...real.tripSettings().dates, start: "2027-02-09", end: "2027-02-13" } }) };
});
const { EventForm } = await import("./EventForm");

beforeEach(() => {
  m.edit.mockReset().mockImplementation(async () => true);
  m.photo.mockReset();
  // jsdom has no object URLs.
  Object.assign(URL, { createObjectURL: () => "blob:picked", revokeObjectURL: () => {} });
  m.scope = "near";
  m.today = "2027-02-10";
  m.byHand = false;
  m.open = false;
  m.after = "locked";
  m.admin = false;
});
afterEach(cleanup);

const open = (path = "/") => {
  const onDone = vi.fn();
  render(
    <MemoryRouter initialEntries={[path]}>
      <EventForm onDone={onDone} />
    </MemoryRouter>,
  );
  return onDone;
};
const days = () => [...(screen.getByRole("combobox", { name: /Day/ }) as HTMLSelectElement).options].map((o) => o.value);
const type = (name: RegExp, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });

/** jsdom does not toggle a <details> on a click: open it the way the browser does. */
const openMore = () => {
  const more = screen.getByText("Where and a note").closest("details")!;
  more.open = true;
  fireEvent(more, new Event("toggle"));
};

describe("Event on a day", () => {
  it("promises that an address becomes a pin only where an assistant runs (roadmap G.9)", () => {
    open();
    openMore();
    expect(document.body.textContent).toContain(en.capture.event.whereHint);
    cleanup();
    m.byHand = true;
    open();
    openMore();
    expect(document.body.textContent).toContain(en.byHand.whereHint);
    expect(document.body.textContent).not.toContain(en.capture.event.whereHint);
  });

  it("lists only the days the group rule opens now: under the trip with 'near', today to the last day", () => {
    open();
    expect(days()).toEqual(["2027-02-10", "2027-02-11", "2027-02-12", "2027-02-13"]);
    expect(screen.getByRole("option", { name: /Harbour day/ })).toBeTruthy();
  });

  it("with past days open, offers them and starts on today; once they are locked, only an owner is offered them (switch past-days-open)", () => {
    Object.assign(m, { open: true, after: "admin", today: "2027-02-11" });
    open();
    expect(days().slice(0, 3)).toEqual(["2027-02-09", "2027-02-10", "2027-02-11"]);
    expect((screen.getByRole("combobox", { name: /Day/ }) as HTMLSelectElement).value).toBe("2027-02-11");
    cleanup();
    m.after = "locked";
    open();
    expect(days()[0]).toBe("2027-02-11");
    cleanup();
    m.admin = true;
    open();
    expect(days()[0]).toBe("2027-02-09");
  });

  it("starts on the day open on screen when it can take one", () => {
    open("/itinerary/2027-02-12");
    expect((screen.getByRole("combobox", { name: /Day/ }) as HTMLSelectElement).value).toBe("2027-02-12");
  });

  it("before the trip with 'near' no trip day is open: it says so and points to Days", () => {
    m.today = "2027-01-03";
    open();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByRole("link", { name: "Open Days" })).toBeTruthy();
  });

  it("adds the event with its times, address and note as one stop edit, and closes", () => {
    const onDone = open();
    type(/^What/, "  Potluck dinner ");
    fireEvent.change(screen.getByRole("combobox", { name: /Day/ }), { target: { value: "2027-02-11" } });
    type(/^Starts/, "18:00");
    type(/^Ends/, "22:00");
    // jsdom doesn't open a <details> on a click: open it as the browser would.
    const more = screen.getByText("Where and a note").closest("details")!;
    more.open = true;
    fireEvent(more, new Event("toggle"));
    type(/^Where/, "12 Rose St");
    type(/^Note for the group/, "Bring a dish");
    fireEvent.click(screen.getByRole("button", { name: "Add to the day" }));
    expect(m.edit).toHaveBeenCalledWith(
      expect.objectContaining({ date: "2027-02-11", action: "add", title: "Potluck dinner", kind: "show", time: "18:00", end_time: "22:00", address: "12 Rose St", note: "Bring a dish" }),
      expect.stringContaining("Added to"),
      expect.objectContaining({ label: "Open the day" }),
    );
    expect(onDone).toHaveBeenCalled();
  });

  it("an event is an Event until someone says what it is, and its photo goes with it (switch day-in-place)", () => {
    Object.assign(m, { open: true, after: "admin" });
    open();
    expect((screen.getByRole("radio", { name: "Event" }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "Meal" }));
    const photo = new File(["x"], "table.jpg", { type: "image/jpeg" });
    fireEvent.change(screen.getByLabelText("Add a photo"), { target: { files: [photo] } });
    type(/^What/, "Potluck dinner");
    type(/^Starts/, "18:00");
    fireEvent.click(screen.getByRole("button", { name: "Add to the day" }));
    const [edit] = m.edit.mock.calls[0] as [{ id: string; kind: string }];
    expect(edit.kind).toBe("meal");
    expect(m.photo).toHaveBeenCalledExactlyOnceWith({ id: edit.id }, photo, expect.any(Promise));
    // The stop's own save, so a stop that is refused gets no photo (own-photo.test.tsx).
    expect(m.photo.mock.calls[0][2]).toBe(m.edit.mock.results[0].value);
  });

  it("needs a name, a start, and an end after the start", () => {
    open();
    const add = screen.getByRole("button", { name: "Add to the day" });
    expect(add).toHaveProperty("disabled", true);
    type(/^What/, "Potluck");
    // A name alone is not enough: an event has a time.
    expect(add).toHaveProperty("disabled", true);
    type(/^Ends/, "20:00");
    expect(screen.getByRole("alert").textContent).toMatch(/start time first/);
    type(/^Starts/, "21:00");
    expect(screen.getByRole("alert").textContent).toMatch(/before the start/);
    expect(add).toHaveProperty("disabled", true);
    type(/^Ends/, "");
    expect(add).toHaveProperty("disabled", false);
    fireEvent.click(add);
    expect(m.edit.mock.calls[0][0]).toMatchObject({ time: "21:00" });
    expect(m.edit.mock.calls[0][0]).not.toHaveProperty("end_time");
  });

  it("when the chosen day closes while the form is open, it asks for another and keeps what was typed", () => {
    const view = render(
      <MemoryRouter>
        <EventForm onDone={() => {}} />
      </MemoryRouter>,
    );
    type(/^What/, "Potluck");
    type(/^Starts/, "18:00");
    expect((screen.getByRole("combobox", { name: /Day/ }) as HTMLSelectElement).value).toBe("2027-02-10");
    // Midnight: the 17th is over.
    m.today = "2027-02-11";
    view.rerender(
      <MemoryRouter>
        <EventForm onDone={() => {}} />
      </MemoryRouter>,
    );
    expect(screen.getByRole("alert").textContent).toMatch(/Pick another/);
    expect(screen.getByRole("button", { name: "Add to the day" })).toHaveProperty("disabled", true);
    expect(screen.getByLabelText(/^What/)).toHaveProperty("value", "Potluck");
    fireEvent.change(screen.getByRole("combobox", { name: /Day/ }), { target: { value: "2027-02-12" } });
    expect(screen.getByRole("button", { name: "Add to the day" })).toHaveProperty("disabled", false);
  });
});
