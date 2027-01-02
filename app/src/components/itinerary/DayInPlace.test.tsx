// @vitest-environment jsdom
/** Changing a day on the day itself (roadmap E.4 to E.6): what each form sends, and what it asks. */
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Day } from "@/shared/schema";
import { planDay, type StopEdit } from "@/shared/stop-edits";
import type { ContentData, ContentMock, ContentResult, IndexedItemData, ItemIndexData, ItemsMock, PeopleData, PeopleMock } from "@/test/typed-mocks";

const TODAY = "2027-02-11";
const people = vi.hoisted(() => ({ value: {} as PeopleData }));
const write = vi.hoisted(() => vi.fn());
const api = vi.hoisted(() => vi.fn());
vi.mock("@/lib/content", () => ({ useContent: () => ({ data: { transport: [] } as ContentData }) satisfies ContentResult }) satisfies ContentMock);
vi.mock("@/lib/people", () => ({ useOptionalPeople: () => null, usePeople: () => people.value }) satisfies PeopleMock);
vi.mock("@/lib/people-api", async (orig) => ({ ...(await orig<typeof import("@/lib/people-api")>()), api }));
vi.mock("@/lib/switches", () => ({ useSwitch: () => true }));
vi.mock("@/lib/clock", async (orig) => ({ ...(await orig<typeof import("@/lib/clock")>()), useToday: () => TODAY }));
vi.mock("@/lib/trip", () => ({ useTripDays: () => [{ date: TODAY }, { date: "2027-02-12" }] }));
const index = vi.hoisted(() => ({ value: new Map() as ItemIndexData }));
vi.mock("@/lib/items", async (orig) => ({ ...(await orig<typeof import("@/lib/items")>()), useItemIndex: () => index.value, useCities: () => [] }) satisfies ItemsMock);

const addPhoto = vi.hoisted(() => vi.fn());
vi.mock("@/lib/own-photo", () => ({ useStopPhoto: () => addPhoto, useAddPhoto: () => addPhoto, photoAdded: () => {} }));

import { dayChangeWrite } from "@/lib/stop-edit-writes";
import { changeWords, DayHistory, DayWordsDialog, historyRows, QuickAddStop } from "./DayInPlace";
import { useInsteadOf } from "./instead";
import { ReorderList } from "./ReorderList";
import { StopChangeMenu } from "./StopEdits";
import { StopSheet, type StopView } from "./Timeline";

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
  it("Enter in the summary saves, only what changed; a title cannot be emptied, a summary can", () => {
    const close = vi.fn();
    const form = () => render(<DayWordsDialog date={TODAY} title="On foot" summary="A slow day" onClose={close} />);
    form();
    type("Title of the day", " Along the river ");
    fireEvent.keyDown(screen.getByLabelText("Summary"), { key: "Enter" });
    expect(sent()).toEqual([{ edits: [expect.objectContaining({ date: TODAY, action: "day_title", title: "Along the river" })] }]);
    cleanup();
    form();
    type("Title of the day", "  ");
    expect((button("Save") as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    form();
    type("Summary", "");
    fireEvent.click(button("Save"));
    expect(sent()[1]).toEqual({ edits: [expect.objectContaining({ action: "day_summary", summary: "" })] });
    expect(write).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(2);
  });

  it("Enter in the title saves: the box is in the form that the Save button under it sends", () => {
    const close = vi.fn();
    render(<DayWordsDialog date={TODAY} title="On foot" summary="A slow day" onClose={close} />);
    type("Title of the day", "Along the river");
    // The browser's own Enter clicks the form's first submit button, which jsdom does not do: that it is Save, and that it saves.
    const form = (screen.getByLabelText("Title of the day") as HTMLInputElement).form!;
    const save = button("Save") as HTMLButtonElement;
    expect([save.type, save.form]).toEqual(["submit", form]);
    expect([...form.elements].filter((x) => (x as HTMLButtonElement).type === "submit")).toEqual([save]);
    fireEvent.click(save);
    expect(sent()).toEqual([{ edits: [expect.objectContaining({ action: "day_title", title: "Along the river" })] }]);
  });

  it("Escape sends nothing: it closes, and asks first when something was typed", async () => {
    const close = vi.fn();
    const escape = () => fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
    render(<DayWordsDialog date={TODAY} title="On foot" summary="A slow day" onClose={close} />);
    type("Title of the day", "Along the river");
    escape();
    expect(screen.getByText("Discard changes?")).toBeTruthy();
    expect(close).not.toHaveBeenCalled();
    fireEvent.click(button("Discard"));
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    cleanup();
    render(<DayWordsDialog date={TODAY} title="On foot" summary="A slow day" onClose={close} />);
    escape();
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(2));
    expect(write).not.toHaveBeenCalled();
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
      { date: TODAY, stop_key: LUNCH, action: "rename", title: "Lunch at the market", same_name: false },
      { date: TODAY, stop_key: LUNCH, action: "retime", time: "12:00", end_time: "14:00" },
      { date: TODAY, stop_key: LUNCH, action: "notes", note: "Cards too" },
      { date: TODAY, stop_key: LUNCH, action: "travel", travel: "" },
      { date: TODAY, stop_key: LUNCH, action: "people", stop_group: "", stop_group_ids: [] },
    ]);
    expect(write.mock.calls[0][2]).toEqual({ toast: "Stop saved for everyone." });
  });

  it("what someone else changed while the form was open is not sent back as it was", () => {
    const add = { id: "se-typed00009", date: TODAY, action: "add", title: "Potluck", kind: "activity", address: "1 First Rd", set_by: "Blair", set_at: "2027-02-11T01:00:00Z" } as StopEdit;
    const key = `${TODAY}~${add.id}`;
    const theirs = { id: "se-theirs0001", date: TODAY, action: "rename", stop_key: key, title: "Fundraiser", same_name: false, address: "2 Second Rd", set_by: "Blair", set_at: "2027-02-11T02:00:00Z" } as StopEdit;
    const { rerender } = render(<StopChangeMenu view={view(key, [add])} date={TODAY} />, { wrapper: MemoryRouter });
    fireEvent.click(button("Edit Potluck"));
    fireEvent.click(screen.getByRole("radio", { name: "Meal" }));
    rerender(<StopChangeMenu view={view(key, [add, theirs])} date={TODAY} />);
    fireEvent.click(button("Save"));
    const [{ edits }] = sent();
    expect(edits).toEqual([expect.objectContaining({ action: "rename", same_name: true, kind: "meal" })]);
    expect(edits[0]).not.toHaveProperty("address");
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

describe("a stop someone typed in", () => {
  const add = { id: "se-typed00001", date: TODAY, action: "add", title: "Potluck", kind: "activity", set_by: "Blair", set_at: "2027-02-11T01:00:00Z" } as StopEdit;
  const key = `${TODAY}~${add.id}`;
  const photo = new File(["x"], "table.jpg", { type: "image/jpeg" });
  const pickPhoto = (label: string) => fireEvent.change(screen.getByLabelText(label), { target: { files: [photo] } });
  const sheet = (v: StopView) => render(<StopSheet views={[v]} index={0} onIndex={() => {}} date={TODAY} today={TODAY} />, { wrapper: MemoryRouter });
  beforeEach(() => {
    addPhoto.mockReset().mockResolvedValue(undefined);
    // jsdom has no object URLs.
    Object.assign(URL, { createObjectURL: () => "blob:picked", revokeObjectURL: () => {} });
    people.value = { ...people.value, state: { checkins: [] }, me: {}, commentsFor: () => [] };
  });

  it("is added as what people say it is, with a photo kept under its own id", () => {
    render(<QuickAddStop date={TODAY} onList={() => {}} />);
    fireEvent.click(button("Add a stop"));
    expect(screen.getAllByRole("radio").map((r) => r.closest("label")!.textContent)).toEqual(["Sight", "Meal", "Activity", "Event", "Shopping", "Hotel", "Other"]);
    fireEvent.click(screen.getByRole("radio", { name: "Hotel" }));
    type("What", "The lodge");
    pickPhoto("Add a photo");
    fireEvent.click(button("Add"));
    const [stop] = sent()[0].edits;
    expect(stop).toMatchObject({ title: "The lodge", kind: "hotel" });
    expect(addPhoto).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: stop.id }), photo, expect.any(Promise));
  });

  it("its kind and its photo are changed in its form, without opening More; a photo alone changes nothing else", () => {
    const form = (edits: StopEdit[]) => {
      render(<StopChangeMenu view={view(key, edits)} date={TODAY} />, { wrapper: MemoryRouter });
      fireEvent.click(button("Edit Potluck"));
    };
    form([add]);
    expect((screen.getByRole("radio", { name: "Activity" }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "Event" }));
    fireEvent.click(button("Save"));
    expect(sent()[0].edits).toEqual([expect.objectContaining({ action: "rename", stop_key: key, title: "Potluck", same_name: true, kind: "show" })]);
    expect(sent()[0].edits[0]).not.toHaveProperty("address");
    cleanup();
    write.mockClear();
    form([add]);
    pickPhoto("Add a photo");
    fireEvent.click(button("Save"));
    expect(write).not.toHaveBeenCalled();
    expect(addPhoto).toHaveBeenLastCalledWith({ id: add.id }, photo, undefined);
  });

  it("offers a photo of one's own on its sheet and nothing to ask the assistant for; a stop of the plan with no place offers neither", () => {
    sheet({ ...view(key, [add]), name: "Potluck" });
    fireEvent.click(button("Add your own photo"));
    expect(screen.queryByText("Request a photo")).toBeNull();
    cleanup();
    sheet({ ...view(LUNCH), name: "Lunch" });
    expect(screen.queryByRole("button", { name: /photo/i })).toBeNull();
  });

  it("only a typed stop takes a photo of its own, on its sheet and in its form: not a hotel or a station picked from our list, but the pin made from a typed address does", () => {
    const offers = (kind: string, ref: { kind: string; item: object }) => {
      const v = { ...view(key, [{ ...add, kind, item_id: "it" } as StopEdit]), name: "Potluck", ref: { id: "it", name_en: "Potluck", href: "/", ...ref } } as unknown as StopView;
      sheet(v);
      const onSheet = !!screen.queryByRole("button", { name: "Add your own photo" });
      cleanup();
      render(<StopChangeMenu view={v} date={TODAY} />, { wrapper: MemoryRouter });
      fireEvent.click(button("Edit Potluck"));
      const inForm = !!screen.queryByLabelText("Add a photo");
      cleanup();
      return [onSheet, inForm];
    };
    expect(offers("hotel", { kind: "hotel", item: { id: "it" } })).toEqual([false, false]);
    expect(offers("free", { kind: "place", item: { id: "it", kind: "station" } })).toEqual([false, false]);
    expect(offers("hotel", { kind: "place", item: { id: "it", kind: "other" } })).toEqual([true, true]);
  });

  it("a typed meal whose address is a pin: a photo can be asked for of the place, but their own is kept with the stop, from its sheet as from its form", async () => {
    const v = { ...view(key, [{ ...add, kind: "meal", address: "12 Rose St", item_id: "pin" } as StopEdit]), name: "Potluck", ref: { id: "pin", name_en: "Potluck", kind: "place", href: "/", item: { id: "pin", kind: "other" } } } as unknown as StopView;
    people.value = { ...people.value, viewer: { id: "u-a", name: "Alex" } as PeopleData["viewer"], state: { checkins: [], triage: { enabled: true, running: false, by_hand: false } } as unknown as PeopleData["state"] };
    addPhoto.mockResolvedValue({ queued: false });
    sheet(v);
    // Folded on a day of the trip; jsdom does not open a <details> on a click.
    const about = screen.getByText("About this place").closest("details")!;
    about.open = true;
    fireEvent(about, new Event("toggle"));
    fireEvent.click(button("Request a photo"));
    await act(async () => pickPhoto("Add your own photo"));
    expect(addPhoto).toHaveBeenLastCalledWith(add.id, photo);
    fireEvent.click(button("Request a photo"));
    fireEvent.click(button("Send request"));
    expect(write.mock.calls.at(-1)![1]).toMatchObject({ input: { item_id: "pin" } });
    cleanup();
    // Once it has a photo of its own, the request still open for the place can be cancelled, and no new one is offered.
    const request = { id: "pr-1", item_id: "pin", requested_by: "u-a", requested_by_name: "Alex", requested_at: "2027-02-11T01:00:00Z", status: "open" };
    people.value = { ...people.value, isMe: () => true, state: { ...people.value.state, photo_requests: [request] } as unknown as PeopleData["state"] };
    const withOwn = { ...v, photo: { file: "aaaaaaaaaaaa", thumb: "t", medium: "m", full: "f", own: true } } as StopView;
    // Called a hotel since, it would show no place photo: the request is still open.
    sheet({ ...withOwn, stop: { ...withOwn.stop, kind: "hotel" } });
    fireEvent.click(button(/^Photo of Potluck/));
    fireEvent.click(button("Cancel request"));
    expect(write.mock.calls.at(-1)![1]).toEqual({ id: "pr-1" });
    cleanup();
    people.value = { ...people.value, state: { ...people.value.state, photo_requests: [] } as unknown as PeopleData["state"] };
    sheet(withOwn);
    fireEvent.click(button(/^Photo of Potluck/));
    expect(screen.queryByRole("button", { name: "Send request" })).toBeNull();
    cleanup();
    render(<StopChangeMenu view={v} date={TODAY} />, { wrapper: MemoryRouter });
    fireEvent.click(button("Edit Potluck"));
    pickPhoto("Add a photo");
    fireEvent.click(button("Save"));
    expect(addPhoto).toHaveBeenLastCalledWith({ id: add.id }, photo, undefined);
  });
});

describe("Didn't go", () => {
  const place = (id: string, name: string, lat: number, kind = "place") => [id, { id, kind, name_en: name, lat, lng: 10 } as IndexedItemData] as const;
  const page = (v: StopView) => <StopChangeMenu view={v} date={TODAY} />;
  const temple = `${TODAY}~temple`;
  const didntGo = () => {
    const r = render(page(view(temple)), { wrapper: MemoryRouter });
    fireEvent.click(button("We didn't go to Temple"));
    expect(screen.getByRole("heading", { name: "Didn't go to Temple" })).toBeTruthy();
    return r;
  };
  const nothingStored = () => {
    expect(people.value.setStopOutcome).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  };

  it("asks what happened first: Just skip it marks the stop, and that is all", () => {
    didntGo();
    expect(screen.queryByRole("textbox")).toBeNull();
    nothingStored();
    fireEvent.click(button("Just skip it"));
    expect(people.value.setStopOutcome).toHaveBeenCalledWith(temple, "skipped", { toast: "Marked as didn't go." });
    expect(screen.queryByRole("heading", { name: "Didn't go to Temple" })).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });

  it("closing the question, or going back from where, changes nothing", () => {
    didntGo();
    fireEvent.click(button("We went somewhere else"));
    fireEvent.click(button("Back"));
    fireEvent.click(button("Close"));
    expect(screen.queryByRole("heading", { name: "Didn't go to Temple" })).toBeNull();
    nothingStored();
  });

  it("Somewhere else asks where: that place takes the stop's time and is Went, in one change whose Undo unmarks the first stop", () => {
    didntGo();
    fireEvent.click(button("We went somewhere else"));
    type("Name of the place", "The garden");
    fireEvent.click(button("Add it to the day"));
    const [c] = sent();
    expect(c.edits).toEqual([expect.objectContaining({ action: "add", title: "The garden", time: "09:00", kind: "sight" })]);
    const added = `${TODAY}~${c.edits[0].id}`;
    expect(c.marks).toEqual([{ stop_key: temple, outcome: "skipped" }, { stop_key: added, outcome: "done" }]);
    expect(people.value.setStopOutcome).not.toHaveBeenCalled();
    expect(dayChangeWrite.def.inverse!(c, {} as never, { user: "Alex" } as never)).toMatchObject({ args: { undo: [c.edits[0].id], marks: [{ stop_key: temple, outcome: null }, { stop_key: added, outcome: null }] } });
  });

  it("offers places near by, nearest first, never the stop itself or one far away", () => {
    index.value = new Map([place("temple", "Temple", 50), place("far", "Far away", 51), place("b", "Second", 50.02), place("a", "First", 50.01), place("inn", "An inn", 50.001, "hotel")]);
    didntGo();
    fireEvent.click(button("We went somewhere else"));
    expect(screen.getAllByRole("listitem").map((x) => x.textContent)).toEqual([expect.stringContaining("First"), expect.stringContaining("Second")]);
    fireEvent.click(button(/First/));
    expect(sent()[0].edits[0]).toMatchObject({ title: "First", item_id: "a", time: "09:00" });
  });

  it("a stop marked Didn't go keeps an Undo: it takes the place gone to instead with it, but not one added on its own", () => {
    const add = { id: "se-instead0001", date: TODAY, action: "add", title: "The garden", set_by: "Alex", set_at: "x" } as StopEdit;
    const other = `${TODAY}~${add.id}`;
    const marked = (at: string) => {
      const mark = (stop_key: string, outcome: "done" | "skipped", set_at: string) => [stop_key, { stop_key, outcome, set_by: "Alex", set_at }] as const;
      people.value = { ...people.value, stopEdits: [add], stopOutcomes: new Map([mark(temple, "skipped", "one"), mark(other, "done", at)]) };
      render(page(view(temple, [], "skipped")), { wrapper: MemoryRouter });
      fireEvent.click(button("Undo “Didn't go”"));
      cleanup();
    };
    marked("one");
    expect(sent()).toEqual([{ undo: [add.id], marks: [{ stop_key: temple, outcome: null }, { stop_key: other, outcome: null }] }]);
    marked("later");
    expect(write).toHaveBeenCalledTimes(1);
    expect(people.value.setStopOutcome).toHaveBeenCalledWith(temple, null, { toast: expect.any(String) });
  });

  it("says where they went by the name that place has now, not the one a later change of kind carried", () => {
    const add = { id: "se-instead0001", date: TODAY, action: "add", title: "The garden", set_by: "Alex", set_at: "x" } as StopEdit;
    const other = `${TODAY}~${add.id}`;
    const rename = (id: string, x: Partial<StopEdit>) => ({ id, date: TODAY, action: "rename", stop_key: other, set_by: "Alex", set_at: id, ...x }) as StopEdit;
    const mark = (stop_key: string, outcome: "done" | "skipped") => [stop_key, { stop_key, outcome, set_by: "Alex", set_at: "one" }] as const;
    people.value = { ...people.value, stopEdits: [add, rename("se-a", { title: "The park", same_name: false }), rename("se-0", { title: "An older name", same_name: false }), rename("se-b", { title: "The garden", same_name: true, kind: "sight" })], stopOutcomes: new Map([mark(temple, "skipped"), mark(other, "done")]) };
    expect(renderHook(() => useInsteadOf()).result.current(temple)).toMatchObject({ id: add.id, name: "The park" });
  });

  it("two answers replayed in the same millisecond keep times of their own", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const at = (n: string) => (dayChangeWrite.def.apply!({} as never, { marks: [{ stop_key: n, outcome: "done" as const }] }, { user: "Alex" } as never) as { stop_outcomes: { set_at: string }[] }).stop_outcomes[0].set_at;
    expect(at("a")).not.toBe(at("b"));
    vi.useRealTimers();
  });

  it("both marks of one answer get one time, so the two stops are known as one", () => {
    const marks = [{ stop_key: "a", outcome: "skipped" as const }, { stop_key: "b", outcome: "done" as const }];
    const now = dayChangeWrite.def.apply!({} as never, { marks }, { user: "Alex" } as never) as { stop_outcomes: { set_at: string }[] };
    expect(now.stop_outcomes[0].set_at).toBe(now.stop_outcomes[1].set_at);
    const stored = dayChangeWrite.def.settle!({} as never, { marks }, { edits: [], marks: marks.map((m) => ({ ...m, set_at: "server" })) }, { user: "Alex" } as never) as typeof now;
    expect(stored.stop_outcomes.map((o) => o.set_at)).toEqual(["server", "server"]);
  });
});

describe("Edit day's rows", () => {
  const list = (onMove?: (a: number, b: number) => void) =>
    render(<ReorderList views={[view(`${TODAY}~temple`), view(LUNCH)]} onMove={onMove} edit={(v, row) => <StopChangeMenu view={v} date={TODAY} row={row} />} />, { wrapper: MemoryRouter });
  const menu = (name: string) => fireEvent.click(button(`More for ${name}`));
  const items = () => screen.getAllByRole("menuitem").map((x) => x.textContent);

  it("a tap on a stop opens its form; the menu has the rest, with only the moves there are", () => {
    const move = vi.fn();
    list(move);
    menu("Temple");
    expect(items()).toEqual(["Didn't go", "Move later", "Take off the day"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Move later" }));
    expect(move).toHaveBeenCalledWith(0, 1);
    fireEvent.keyDown(button("Drag Lunch (optional)"), { key: "ArrowUp" });
    expect(move).toHaveBeenLastCalledWith(1, 0);
    fireEvent.click(button(/^Edit.*Temple/));
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Temple");
  });

  it("a day that cannot be put in another order still has its rows, with no handle and no moves", () => {
    list();
    expect(screen.queryByRole("button", { name: /^Drag/ })).toBeNull();
    menu("Temple");
    expect(items()).toEqual(["Didn't go", "Take off the day"]);
  });

  it("a stop that cannot be changed keeps its words, with no form and nothing to take off", () => {
    const row = (v: StopView) => render(<StopChangeMenu view={v} date={TODAY} row={{ words: <b>{v.name}</b> }} />, { wrapper: MemoryRouter });
    row({ ...view(`${TODAY}~temple`), key: undefined });
    expect(screen.getByText("Temple")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    // Its mark can still be set (it has a key of its own), but not its words.
    row({ ...view(`${TODAY}~temple`), key: undefined, detour: { key: `${TODAY}~temple` } });
    expect(screen.queryByRole("button", { name: /^Edit/ })).toBeNull();
    menu("Temple");
    expect(items()).toEqual(["Didn't go"]);
    cleanup();
    // A place inside a block: its words beside its own menu.
    row({ ...view(`${TODAY}~temple`), member: { blockKey: LUNCH, itemId: "temple" } } as StopView);
    expect(screen.getByText("Temple")).toBeTruthy();
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("a place inside a block marked Didn't go has its Undo in its own sheet: only its mark goes, never a stop added at the same moment", () => {
    const key = `${LUNCH}#a`;
    const add = { id: "se-other000001", date: TODAY, action: "add", title: "The garden", set_by: "Blair", set_at: "x" } as StopEdit;
    const mark = (stop_key: string, outcome: "done" | "skipped") => [stop_key, { stop_key, outcome, set_by: "Alex", set_at: "one" }] as const;
    people.value = { ...people.value, state: { checkins: [] }, me: {}, commentsFor: () => [], stopEdits: [add], stopOutcomes: new Map([mark(key, "skipped"), mark(`${TODAY}~${add.id}`, "done")]) };
    const shop = { stop: { title: "Shop", kind: "free" }, key, name: "Shop", outcome: "skipped", member: { blockKey: LUNCH, itemId: "a" } } as StopView;
    const sheet = () => render(<StopSheet views={[shop]} index={0} onIndex={() => {}} date={TODAY} today={TODAY} />, { wrapper: MemoryRouter });
    sheet();
    fireEvent.click(button("Change Shop"));
    expect(items()).toContain("Undo “Didn't go”");
    expect(items()).not.toContain("Didn't go");
    fireEvent.click(screen.getByRole("menuitem", { name: "Undo “Didn't go”" }));
    expect(people.value.setStopOutcome).toHaveBeenCalledExactlyOnceWith(key, null, { toast: "Mark removed." });
    cleanup();
    // The sheet's own Undo button, the same.
    sheet();
    fireEvent.click(button("Undo for Shop"));
    expect(people.value.setStopOutcome).toHaveBeenCalledTimes(2);
    expect(people.value.setStopOutcome).toHaveBeenLastCalledWith(key, null, { toast: "Mark removed." });
    expect(write).not.toHaveBeenCalled();
    cleanup();
    people.value = { ...people.value, readOnly: true };
    sheet();
    expect(screen.queryByRole("button", { name: /^Change Shop/ })).toBeNull();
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
  it("a new name still shown can be put back after someone else's new kind, until a newer name overtakes it", () => {
    const name = e("se-1", "1", { stop_key: LUNCH, title: "Brunch", same_name: false });
    const kind = e("se-2", "2", { stop_key: LUNCH, title: "Lunch", same_name: true, kind: "show" });
    const holds = (...x: StopEdit[]) => historyRows(x).map((r) => r.holds);
    expect(holds(name, kind)).toEqual([true, true]);
    // The kind was saved from a form that still said Lunch: it is named as the stop is now.
    expect(changeWords(kind, "Brunch", [kind, name])).toBe("Changed Brunch");
    expect(holds(name, kind, e("se-3", "3", { stop_key: LUNCH, title: "Supper", same_name: false }))).toEqual([true, true, false]);
  });
  it("names every kind of change", () => {
    expect(changeWords(e("x", "1", { action: "move", to_date: "2027-02-12" }), "Lunch")).toContain("Moved Lunch to");
    expect(changeWords(e("x", "1", { action: "people", stop_group: "" }), "Lunch")).toBe("Lunch is for everyone");
    // A new kind alone is not a new name, whatever the stop was called before it.
    const key = `${TODAY}~se-add0000001`;
    const made = e("se-add0000001", "1", { action: "add", title: "Tea" });
    const named = e("se-b", "2", { stop_key: key, title: "Coffee" });
    const kind = e("se-c", "3", { stop_key: key, title: "Coffee", kind: "meal" });
    expect([named, kind].map((x) => changeWords(x, "Coffee", [kind, named, made]))).toEqual(["Renamed a stop to Coffee", "Changed Coffee"]);
  });
  it("a new kind alone for a stop of the plan says Changed, and a new name Renamed", async () => {
    const shown = async (title: string, same_name: boolean) => {
      api.mockResolvedValue({ edits: [e("se-k", "1", { stop_key: LUNCH, title, kind: "show", same_name, applied_at: "x" })] });
      render(<DayHistory date={TODAY} nameOf={() => title} />);
      await act(async () => fireEvent.click(button("History")));
      const text = screen.getByRole("listitem").textContent;
      cleanup();
      return text;
    };
    expect(await shown("Almuerzo", true)).toContain("Changed Almuerzo");
    expect(await shown("Brunch", false)).toContain("Renamed a stop to Brunch");
  });
});

it("the page still opens the older menu for a place inside a block", () => {
  render(<StopChangeMenu view={{ stop: stops[0], key: `${LUNCH}#a`, name: "Shop", member: { blockKey: LUNCH, itemId: "a" } } as StopView} date={TODAY} />, { wrapper: MemoryRouter });
  expect(button("Change Shop")).toBeTruthy();
});
