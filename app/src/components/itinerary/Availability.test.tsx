// @vitest-environment jsdom
/** Unavailable hours in the app (issue 73, redesigned 2026-12-09): the day page's control, the form, and the hours page. */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const people = vi.hoisted(() => ({ value: {} as PeopleData }));
vi.mock("@/lib/people", () => ({ usePeople: () => people.value, useOptionalPeople: () => people.value, initials: (n: string) => n.slice(0, 1), travelerFill: () => "var(--accent)" } satisfies PeopleMock));

import { addAvailabilityWrite, deleteAvailabilityWrite, updateAvailabilityWrite } from "@/lib/availability-writes";
import { setRoster } from "@/lib/roster";
import HoursPage from "@/pages/HoursPage";
import type { Availability } from "@/shared/availability";
import { installFixtureSettings } from "@/test/trip-settings";
import { DayHours, HoursLink, zoneNote } from "./Availability";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const D = "2027-02-11";
const row = (over: Partial<Availability>): Availability => ({ id: "av-1", user_id: "u-blair", user: "Blair", date: D, start: "09:00", end: "17:00", reason: "Work", created_at: "", updated_at: "", ...over });
const write = vi.fn();
const as = (blocks: Availability[], over: Record<string, unknown> = {}) => {
  people.value = {
    isTraveler: true,
    readOnly: false,
    connection: "online",
    myName: "Blair",
    viewer: { id: "u-blair", name: "Blair" },
    isMe: (id?: string) => id === "u-blair",
    write,
    state: { availability: blocks },
    ...over,
  };
};
const day = (blocks: Availability[], over: Record<string, unknown> = {}) => {
  as(blocks, over);
  return render(
    <MemoryRouter>
      <DayHours date={D} />
    </MemoryRouter>,
  );
};
const page = (blocks: Availability[], over: Record<string, unknown> = {}) => {
  as(blocks, over);
  return render(
    <MemoryRouter initialEntries={["/itinerary/hours"]}>
      <Routes>
        <Route path="/itinerary/hours" element={<HoursPage />} />
        <Route path="/itinerary" element={<p>Itinerary</p>} />
      </Routes>
    </MemoryRouter>,
  );
};
beforeEach(() => {
  write.mockReset().mockResolvedValue({ queued: false });
  setRoster([
    { id: "u-alex", name: "Alex" },
    { id: "u-blair", name: "Blair" },
    { id: "u-casey", name: "Casey" },
  ]);
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: function (this: HTMLDialogElement) { this.setAttribute("open", ""); } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value: function (this: HTMLDialogElement) { this.removeAttribute("open"); } });
});
afterEach(cleanup);

describe("the day page's control", () => {
  it("on a day with no hours is one button and nothing else: no section, no empty state", () => {
    day([]);
    const box = screen.getByTestId("day-hours");
    expect(within(box).getAllByRole("button")).toHaveLength(1);
    expect(within(box).getByRole("button", { name: /Add unavailable hours on/ })).toHaveTextContent("Add unavailable hours");
    // A bordered button, not a line of text (2026-12-02), with a 44px target.
    expect(within(box).getByRole("button", { name: /Add unavailable hours on/ })).toHaveClass("btn", "btn-secondary", "min-h-11");
    expect(screen.queryByText(/Nobody has marked/)).toBeNull();
    expect(screen.queryByRole("heading")).toBeNull();
    expect(within(box).queryByRole("listitem")).toBeNull();
  });

  it("adds hours on that day, date filled in, with a quick pick for the reason", () => {
    day([]);
    fireEvent.click(screen.getByRole("button", { name: /Add unavailable hours on/ }));
    const dlg = screen.getByRole("dialog");
    expect(within(dlg).getByRole("button", { name: /11 Feb/, pressed: true })).toBeInTheDocument();
    fireEvent.change(within(dlg).getByLabelText("From"), { target: { value: "13:30" } });
    fireEvent.change(within(dlg).getByLabelText("Until"), { target: { value: "15:00" } });
    fireEvent.click(within(dlg).getByRole("button", { name: "Work" }));
    expect((within(dlg).getByLabelText("Reason") as HTMLTextAreaElement).value).toBe("Work");
    fireEvent.click(within(dlg).getByRole("button", { name: "Save hours" }));
    expect(write).toHaveBeenCalledTimes(1);
    const [kind, args] = write.mock.calls[0];
    expect(kind).toBe(addAvailabilityWrite);
    expect(args.input).toEqual({ date: D, start: "13:30", end: "15:00", reason: "Work" });
    expect(args.temp).toMatchObject({ user_id: "u-blair", user: "Blair", start: "13:30" });
  });

  it("refuses an end that is not after the start, in words, and sends nothing", () => {
    day([]);
    fireEvent.click(screen.getByRole("button", { name: /Add unavailable hours on/ }));
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "15:00" } });
    fireEvent.change(screen.getByLabelText("Until"), { target: { value: "15:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Save hours" }));
    expect(screen.getByRole("alert")).toHaveTextContent("The end has to be after the start.");
    expect(screen.getByLabelText("Until")).toHaveAttribute("aria-invalid", "true");
    expect(write).not.toHaveBeenCalled();
  });

  it("shows the day's hours as slim chips; only the person's own opens its form, and someone else's is plain text", () => {
    day([row({}), row({ id: "av-2", user_id: "u-casey", user: "Casey", start: "18:00", end: "19:30", reason: "Concert", entered_by: "u-alex", entered_by_name: "Alex" })]);
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("Blair");
    expect(items[0]).toHaveTextContent("09:00–17:00");
    expect(items[0]).toHaveTextContent("Unavailable");
    expect(items[1]).toHaveTextContent("Concert");
    expect(items[1]).toHaveTextContent("added by Alex");
    expect(within(items[1]).queryByRole("button")).toBeNull();
    fireEvent.click(within(items[0]).getByRole("button", { name: /Change Blair's hours, 09:00–17:00/ }));
    fireEvent.change(screen.getByLabelText("Until"), { target: { value: "16:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(write).toHaveBeenCalledWith(updateAvailabilityWrite, { id: "av-1", patch: { end: "16:00" } }, expect.anything());
    expect(screen.getByRole("link", { name: "All unavailable hours" })).toHaveAttribute("href", "/itinerary/hours");
    expect(screen.getByRole("link", { name: "All unavailable hours" })).toHaveClass("btn", "btn-secondary", "min-h-11");
  });

  it("an owner can open anyone's hours", () => {
    day([row({ user_id: "u-casey", user: "Casey" })], { viewer: { id: "u-alex", name: "Alex", admin: true }, myName: "Alex" });
    expect(screen.getByRole("button", { name: /Change Casey's hours/ })).toBeInTheDocument();
  });

  it("shows nothing at all on a trip with unavailable hours turned off, nor to a follower", () => {
    installFixtureSettings({ unavailableHours: undefined });
    const { container } = day([row({})]);
    expect(container).toBeEmptyDOMElement();
    cleanup();
    installFixtureSettings();
    const follower = day([row({})], { isTraveler: false, isFamily: true });
    expect(follower.container).toBeEmptyDOMElement();
  });

  it("shows the hours but no controls when the trip is read-only", () => {
    day([row({})], { readOnly: true });
    expect(screen.getByText("09:00–17:00")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("the form", () => {
  it("says the hours are trip time, and the same hours on this device's clock when that is another zone", () => {
    // The fixture trip is in Europe/Lisbon; a device in Toronto is five hours behind in February.
    const far = zoneNote(D, "09:00", "17:00", "America/Toronto");
    expect(far.trip).toMatch(/^Times are trip time \(Lisbon/);
    expect(far.here).toMatch(/04:00–12:00/);
    expect(far.here).toMatch(/Toronto/);
    // Past midnight there: the day is said.
    expect(zoneNote(D, "09:00", "17:00", "Pacific/Apia").here).toMatch(/22:00–06:00 \(next day\)/);
    // The same clock: no second line.
    expect(zoneNote(D, "09:00", "17:00", "Europe/Lisbon").here).toBeNull();
    expect(zoneNote(D, "09:00", "17:00", "Atlantic/Canary").here).toBeNull();
  });

  it("an owner enters the same hours for another traveler on several days at once, one block per day", async () => {
    page([], { viewer: { id: "u-alex", name: "Alex", admin: true }, myName: "Alex", isMe: (id?: string) => id === "u-alex" });
    fireEvent.click(screen.getAllByRole("button", { name: "Add hours" })[0]);
    const dlg = screen.getByRole("dialog");
    const who = within(dlg).getByLabelText("Whose hours") as HTMLSelectElement;
    expect(who.value).toBe("u-alex");
    expect(within(dlg).getByRole("option", { name: "Alex (you)" })).toBeInTheDocument();
    fireEvent.change(who, { target: { value: "u-casey" } });
    for (const d of ["9 Feb", "10 Feb", "11 Feb"]) fireEvent.click(within(dlg).getByRole("button", { name: new RegExp(d) }));
    fireEvent.change(within(dlg).getByLabelText("From"), { target: { value: "09:00" } });
    fireEvent.change(within(dlg).getByLabelText("Until"), { target: { value: "17:00" } });
    fireEvent.click(within(dlg).getByRole("button", { name: "Save for 3 days" }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(3));
    expect(write.mock.calls.map((c) => c[1].input)).toEqual(["2027-02-09", "2027-02-10", "2027-02-11"].map((date) => ({ date, start: "09:00", end: "17:00", reason: "", user_id: "u-casey" })));
    expect(write.mock.calls[0][1].temp).toMatchObject({ user: "Casey", entered_by: "u-alex", entered_by_name: "Alex" });
  });

  it("a traveler who is not an owner is not offered anyone else, and must pick a day", () => {
    page([]);
    fireEvent.click(screen.getAllByRole("button", { name: "Add hours" })[0]);
    expect(screen.queryByLabelText("Whose hours")).toBeNull();
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "09:00" } });
    fireEvent.change(screen.getByLabelText("Until"), { target: { value: "10:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Save hours" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Choose at least one day.");
    expect(write).not.toHaveBeenCalled();
  });

  it("the reason is a field that wraps, kept to the length limit", () => {
    day([]);
    fireEvent.click(screen.getByRole("button", { name: /Add unavailable hours on/ }));
    const reason = screen.getByLabelText("Reason");
    expect(reason.tagName).toBe("TEXTAREA");
    expect(reason).toHaveAttribute("maxLength", "80");
  });
});

describe("the hours page", () => {
  it("lists every block grouped by day in date order, each day leading into its page", () => {
    page([row({ id: "b", date: "2027-02-12" }), row({ id: "a", user_id: "u-casey", user: "Casey", reason: "Concert" }), row({ id: "c", start: "07:00", end: "08:00" })]);
    const days = screen.getAllByRole("heading", { level: 2 });
    expect(days.map((h) => h.textContent)).toEqual([expect.stringContaining("11 Feb"), expect.stringContaining("12 Feb")]);
    expect(within(days[0]).getByRole("link")).toHaveAttribute("href", "/itinerary/2027-02-11");
    const first = document.querySelector<HTMLElement>("[data-hours-day=\"2027-02-11\"] ul")!;
    expect(within(first).getAllByRole("listitem").map((li) => li.textContent)).toEqual([expect.stringContaining("07:00–08:00"), expect.stringContaining("Concert")]);
    // A traveler changes and removes their own only.
    const casey = within(first).getAllByRole("listitem")[1];
    expect(within(casey).queryByRole("button")).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: /Remove Blair's hours/ })[0]);
    expect(write).toHaveBeenCalledWith(deleteAvailabilityWrite, { id: "c" }, expect.anything());
    expect(screen.getByTestId("hours-zone")).toHaveTextContent(/trip time/);
  });

  it("with none says what to do", () => {
    page([]);
    expect(screen.getByText("Nobody has marked any hours yet.")).toBeInTheDocument();
  });

  it("goes back to the itinerary on a trip with them turned off", () => {
    installFixtureSettings({ unavailableHours: undefined });
    page([row({})]);
    expect(screen.getByText("Itinerary")).toBeInTheDocument();
  });
});

describe("the itinerary's way to the hours page", () => {
  it("is a bordered button with the count, among the page's actions (2026-12-02)", () => {
    installFixtureSettings();
    as([row({}), row({ id: "av-2", date: "2027-02-12" })]);
    render(
      <MemoryRouter>
        <HoursLink />
      </MemoryRouter>,
    );
    const link = screen.getByRole("link", { name: "Unavailable hours (2)" });
    expect(link).toHaveAttribute("href", "/itinerary/hours");
    // Its 44px target comes from btn-sm (an invisible ::after, src/index.css "Touch target"), exactly as the neighbouring header buttons get it: no min-h-11, which would make it taller than they are.
    expect(link).toHaveClass("btn", "btn-secondary", "btn-sm");
    expect(link).not.toHaveClass("min-h-11");
    // On a phone the clock and its count alone fit the header on one line; the words (count included) are the name and tooltip at every width.
    expect(link).toHaveAttribute("title", "Unavailable hours (2)");
    expect(link).toHaveAttribute("data-icon-only", "hours");
    expect(within(link).getByText("2")).toHaveClass("sm:hidden");
    expect(within(link).getByText("Unavailable hours (2)")).toHaveClass("hidden", "sm:inline");
  });
});
