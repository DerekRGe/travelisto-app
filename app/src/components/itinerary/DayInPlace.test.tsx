// @vitest-environment jsdom
/** Changing a day on the day itself (roadmap E.4 to E.6): what each form sends, and what it asks. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Day } from "@/shared/schema";
import { planDay, type StopEdit } from "@/shared/stop-edits";
import type { ContentData, ContentMock, ContentResult, IndexedItemData, ItemIndexData, ItemsMock, PeopleData, PeopleMock } from "@/test/typed-mocks";

const TODAY = "2027-02-11";
const people = vi.hoisted(() => ({ value: {} as PeopleData }));
const write = vi.hoisted(() => vi.fn());
const api = vi.hoisted(() => vi.fn());
vi.mock("@/lib/content", () => ({ useContent: () => ({ data: {} as ContentData }) satisfies ContentResult }) satisfies ContentMock);
vi.mock("@/lib/people", () => ({ useOptionalPeople: () => null, usePeople: () => people.value }) satisfies PeopleMock);
vi.mock("@/lib/people-api", async (orig) => ({ ...(await orig<typeof import("@/lib/people-api")>()), api }));
vi.mock("@/lib/switches", () => ({ useSwitch: () => true }));
vi.mock("@/lib/clock", async (orig) => ({ ...(await orig<typeof import("@/lib/clock")>()), useToday: () => TODAY }));
vi.mock("@/lib/trip", () => ({ useTripDays: () => [{ date: TODAY }, { date: "2027-02-12" }] }));
const index = vi.hoisted(() => ({ value: new Map() as ItemIndexData }));
vi.mock("@/lib/items", async (orig) => ({ ...(await orig<typeof import("@/lib/items")>()), useItemIndex: () => index.value, useCities: () => [] }) satisfies ItemsMock);

import { dayChangeWrite } from "@/lib/stop-edit-writes";
import { changeWords, DayHistory, DayWordsForm, historyRows, QuickAddStop } from "./DayInPlace";
import { StopChangeMenu } from "./StopEdits";
import type { StopView } from "./Timeline";

type Stop = Day["stops"][number];
const stops = [
  { time: "09:00", title: "Temple", kind: "sight", ref: "temple" },
  { time: "12:00", end: "13:00", title: "Lunch (optional)", kind: "meal", notes: "Cash only", travel: "On foot", group: "Blair", group_ids: ["u-b"] },
] as Stop[];
const LUNCH = `${TODAY}~n1`;
const view = (key: string, edits: StopEdit[] = [], outcome?: "done" | "skipped"): StopView => {
  const p = planDay<Stop>(TODAY, () => stops, { edits }).stops.find((x) => x.key === key)!;
  return { key, plan: p, stop: p.stop, name: p.stop.title, ...(outcome ? { outcome } : {}) };
};
const sent = () => write.mock.calls.map(([kind, args]) => (expect(kind).toBe(dayChangeWrite), args));
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  write.mockReset().mockResolvedValue({ queued: false });
  api.mockReset();
  index.value = new Map();
  people.value = { isTraveler: true, readOnly: false, write, stopEdits: [], myName: "Alex", bookingsFor: () => [], setStopOutcome: vi.fn().mockResolvedValue(undefined), roster: [{ id: "u-a", name: "Alex" }, { id: "u-b", name: "Blair" }] };
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.setAttribute("open", ""); } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute("open"); } });
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

describe("the day's own words", () => {
  it("Enter saves only what changed; Escape sends nothing; a title cannot be emptied, a summary can", () => {
    const close = vi.fn();
    const form = () => render(<DayWordsForm date={TODAY} title="On foot" summary="A slow day" focus="title" onClose={close} />);
    form();
    type("Title of the day", " Along the river ");
    fireEvent.keyDown(screen.getByLabelText("Title of the day"), { key: "Enter" });
    expect(sent()).toEqual([{ edits: [expect.objectContaining({ date: TODAY, action: "day_title", title: "Along the river" })] }]);
    cleanup();
    form();
    type("Title of the day", "  ");
    expect((button("Save") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(screen.getByLabelText("Title of the day"), { key: "Escape" });
    cleanup();
    form();
    type("Summary", "");
    fireEvent.click(button("Save"));
    expect(sent()[1]).toEqual({ edits: [expect.objectContaining({ action: "day_summary", summary: "" })] });
    expect(write).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(3);
  });
});

describe("one stop", () => {
  it("one Save sends every change of a planned stop as one, and only what changed", () => {
    render(<StopChangeMenu view={view(LUNCH)} date={TODAY} />, { wrapper: MemoryRouter });
    fireEvent.click(button("Edit Lunch (optional)"));
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Lunch");
    type("Name", "Lunch at the market");
    type("Ends", "14:00");
    type(/^Note/, "Cards too");
    fireEvent.click(button(/^More/));
    expect((screen.getByLabelText("Blair") as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByLabelText("Blair"));
    type("How you get there", "");
    fireEvent.click(button("Save"));
    const [change] = sent();
    expect(change.edits.map(({ id: _id, ...e }: StopEdit) => e)).toEqual([
      { date: TODAY, stop_key: LUNCH, action: "rename", title: "Lunch at the market", kind: "meal" },
      { date: TODAY, stop_key: LUNCH, action: "retime", time: "12:00", end_time: "14:00" },
      { date: TODAY, stop_key: LUNCH, action: "notes", note: "Cards too" },
      { date: TODAY, stop_key: LUNCH, action: "travel", travel: "" },
      { date: TODAY, stop_key: LUNCH, action: "people", stop_group: "", stop_group_ids: [] },
    ]);
    expect(write.mock.calls[0][2]).toEqual({ toast: "Stop saved for everyone." });
  });

  it("nothing changed, nothing sent; an end before its start cannot be saved", () => {
    render(<StopChangeMenu view={view(LUNCH)} date={TODAY} />, { wrapper: MemoryRouter });
    fireEvent.click(button("Edit Lunch (optional)"));
    type("Ends", "11:00");
    expect((button("Save") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("alert").textContent).toBeTruthy();
    type("Ends", "13:00");
    fireEvent.click(button("Save"));
    expect(write).not.toHaveBeenCalled();
  });

  it("taking off a booked stop asks first: Keep it sends nothing, and only a yes drops it", () => {
    render(<StopChangeMenu view={{ ...view(LUNCH), booking: { state: "booked" as const } }} date={TODAY} />, { wrapper: MemoryRouter });
    const takeOff = () => {
      fireEvent.click(button(/^Edit Lunch/));
      fireEvent.click(button("Take off the day"));
    };
    takeOff();
    expect(screen.getByText("This is booked — drop it for everyone?")).toBeTruthy();
    fireEvent.click(button("Keep it"));
    expect(write).not.toHaveBeenCalled();
    takeOff();
    fireEvent.click(button("Drop for everyone"));
    expect(write).toHaveBeenCalledOnce();
    expect(write.mock.calls[0][1]).toMatchObject({ edit: { action: "drop", stop_key: LUNCH } });
  });

  it("someone viewing as a follower gets no Edit", () => {
    people.value = { ...people.value, readOnly: true };
    render(<StopChangeMenu view={view(LUNCH)} date={TODAY} />, { wrapper: MemoryRouter });
    expect(screen.queryByRole("button")).toBeNull();
  });
});

it("a new stop needs only a name", () => {
  render(<QuickAddStop date={TODAY} onList={() => {}} />);
  fireEvent.click(button("Add a stop"));
  type("What", "Coffee");
  fireEvent.click(button("Add"));
  expect(sent()[0].edits[0]).toEqual({ id: expect.any(String), date: TODAY, action: "add", title: "Coffee", kind: "free" });
});

describe("Didn't go", () => {
  const place = (id: string, name: string, lat: number, kind = "place") => [id, { id, kind, name_en: name, lat, lng: 10 } as IndexedItemData] as const;
  const page = (v: StopView) => <StopChangeMenu view={v} date={TODAY} />;
  const temple = `${TODAY}~temple`;
  const didntGo = () => {
    const r = render(page(view(temple)), { wrapper: MemoryRouter });
    fireEvent.click(button("We didn't go to Temple"));
    expect(people.value.setStopOutcome).toHaveBeenCalledWith(temple, "skipped", { toast: "Marked as didn't go." });
    expect(screen.queryByText(/instead/)).toBeNull();
    r.rerender(page(view(temple, [], "skipped")));
    return r;
  };

  it("asks, never assumes: 'No' leaves the stop marked and changes nothing else", () => {
    didntGo();
    expect(screen.getByLabelText("Did you go somewhere else instead?", { selector: "input" })).toBeTruthy();
    fireEvent.click(button("No, we just skipped it"));
    expect(screen.queryByText(/instead/)).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });

  it("a typed name takes the stop's time and is Went, in one change whose Undo puts the first stop back to not marked", () => {
    didntGo();
    type("Did you go somewhere else instead?", "The garden");
    fireEvent.click(button("Add it to the day"));
    const [c] = sent();
    expect(c.edits).toEqual([expect.objectContaining({ action: "add", title: "The garden", time: "09:00", kind: "sight" })]);
    const added = `${TODAY}~${c.edits[0].id}`;
    expect(c.marks).toEqual([{ stop_key: temple, outcome: "skipped" }, { stop_key: added, outcome: "done" }]);
    const before = { stop_outcomes: [{ stop_key: temple, outcome: "skipped", set_by: "Alex", set_at: "x" }] };
    expect(dayChangeWrite.def.inverse!(c, before as never, { user: "Alex" } as never)).toMatchObject({ args: { undo: [c.edits[0].id], marks: [{ stop_key: temple, outcome: null }, { stop_key: added, outcome: null }] } });
  });

  it("offers places near by, nearest first, never the stop itself or one far away", () => {
    index.value = new Map([place("temple", "Temple", 50), place("far", "Far away", 51), place("b", "Second", 50.02), place("a", "First", 50.01), place("inn", "An inn", 50.001, "hotel")]);
    didntGo();
    expect(screen.getAllByRole("listitem").map((x) => x.textContent)).toEqual([expect.stringContaining("First"), expect.stringContaining("Second")]);
    fireEvent.click(button(/First/));
    expect(sent()[0].edits[0]).toMatchObject({ title: "First", item_id: "a", time: "09:00" });
  });
});

describe("the day's history", () => {
  const e = (id: string, at: string, x: Partial<StopEdit>): StopEdit => ({ id, date: TODAY, action: "rename", set_by: "Blair", set_at: `2027-02-11T0${at}:00:00Z`, ...x }) as StopEdit;
  const rows = [
    e("se-1", "1", { stop_key: LUNCH, title: "First" }),
    e("se-2", "2", { stop_key: LUNCH, title: "Second" }),
    e("se-3", "3", { action: "day_title", title: "Along the river", reverted_at: "x", reverted_by: "Casey" }),
    e("se-4", "4", { action: "day_summary", summary: "Slow", applied_at: "x" }),
  ];
  it("newest first; only what the day still shows can be put back", async () => {
    expect(historyRows(rows).map((r) => [r.edit.id, r.holds])).toEqual([["se-4", true], ["se-3", false], ["se-2", true], ["se-1", false]]);
    api.mockResolvedValue({ edits: rows });
    render(<DayHistory date={TODAY} nameOf={() => "Lunch"} />);
    await act(async () => fireEvent.click(button("History")));
    expect(api).toHaveBeenCalledWith("GET", `/api/stops/history/${TODAY}`);
    expect(screen.getAllByRole("button", { name: /^Put back/ })).toHaveLength(1);
    expect(screen.getByText(/Taken back by Casey/)).toBeTruthy();
    fireEvent.click(button(/^Put back/));
    expect(sent()).toEqual([{ undo: ["se-2"] }]);
  });
  it("says when it could not be read, with a way to try again", async () => {
    api.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ edits: [] });
    render(<DayHistory date={TODAY} nameOf={() => undefined} />);
    await act(async () => fireEvent.click(button("History")));
    await act(async () => fireEvent.click(button("Try again")));
    expect(screen.getByText("Nothing has been changed on this day yet.")).toBeTruthy();
  });
  it("names every kind of change", () => {
    expect(changeWords(e("x", "1", { action: "move", to_date: "2027-02-12" }), "Lunch")).toContain("Moved Lunch to");
    expect(changeWords(e("x", "1", { action: "people", stop_group: "" }), "Lunch")).toBe("Lunch is for everyone");
  });
});

it("the page still opens the older menu for a place inside a block", () => {
  render(<StopChangeMenu view={{ stop: stops[0], key: `${LUNCH}#a`, name: "Shop", member: { blockKey: LUNCH, itemId: "a" } } as StopView} date={TODAY} />, { wrapper: MemoryRouter });
  expect(button("Change Shop")).toBeTruthy();
});
