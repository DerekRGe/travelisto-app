// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { planDay, type StopEdit } from "@/shared/stop-edits";
import type { Day } from "@/shared/schema";

const TODAY = "2027-02-11";
const TOMORROW = "2027-02-12";
const people = vi.hoisted(() => ({ value: {} as PeopleData }));
const write = vi.hoisted(() => vi.fn());
const content = vi.hoisted(() => ({ value: {} as ContentData }));
vi.mock("@/lib/content", () => ({ useContent: () => ({ data: content.value } satisfies ContentResult) } satisfies ContentMock));
vi.mock("@/lib/people", () => ({ useOptionalPeople: () => null, usePeople: () => people.value } satisfies PeopleMock));
const navigate = vi.hoisted(() => vi.fn());
vi.mock("react-router", async (orig) => ({ ...(await orig<typeof import("react-router")>()), useNavigate: () => navigate }));
const renameSwitch = vi.hoisted(() => ({ value: true }));
// Changing a day in place has its own tests (DayInPlace.test.tsx): off here.
vi.mock("@/lib/switches", () => ({ useSwitch: (name: string) => name !== "day-in-place" && renameSwitch.value }));
const clockToday = vi.hoisted(() => ({ value: "2027-02-11" }));
vi.mock("@/lib/clock", async (orig) => ({ ...(await orig<typeof import("@/lib/clock")>()), useToday: () => clockToday.value }));
const tripDays = vi.hoisted(() => ({ value: [] as unknown[] }));
vi.mock("@/lib/trip", () => ({ useTripDays: () => tripDays.value }));
const itemIndex = vi.hoisted(() => ({ value: new Map() as ItemIndexData }));
vi.mock("@/lib/items", async (orig) => ({ ...(await orig<typeof import("@/lib/items")>()), useItemIndex: () => itemIndex.value, useCities: () => [] } satisfies ItemsMock));

import { stopEditRevertWrite, stopEditWrite } from "@/lib/stop-edit-writes";
import { AddStopDialog } from "./AddStop";
import { AddHereButton, DayEditNote, EditedLine, PutBack, StopChangeMenu } from "./StopEdits";
import { StopTimeline, type StopView } from "./Timeline";
import type { ContentData, ContentMock, ContentResult, IndexedItemData, ItemIndexData, ItemsMock, PeopleData, PeopleMock } from "@/test/typed-mocks";

type Stop = Day["stops"][number];
const stops: Stop[] = [
  { time: "09:00", title: "Temple", kind: "sight" },
  { time: "12:00", title: "Lunch", kind: "meal" },
  { time: "15:00", title: "Museum", kind: "sight" },
];
const viewsFor = (edits: StopEdit[], date = TODAY): StopView[] =>
  planDay<Stop>(date, (d) => (d === date ? stops : []), { edits }, { ghosts: true }).stops.map((p) => ({ key: p.key, plan: p, stop: p.stop, name: p.stop.title }));
const dropByCasey: StopEdit = { id: "se-drop000001", date: TODAY, action: "drop", stop_key: `${TODAY}~n1`, set_by: "Casey", set_at: "2027-02-11T03:00:00Z" };

beforeEach(() => {
  clockToday.value = TODAY;
  write.mockReset().mockResolvedValue({ queued: false });
  people.value = { isTraveler: true, readOnly: false, write, stopEdits: [], myName: "Alex", bookingsFor: () => [], setStopOutcome: vi.fn().mockResolvedValue(undefined) };
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.setAttribute("open", ""); } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute("open"); } });
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

const sent = () => write.mock.calls.map(([kind, args]) => ({ kind: kind.kind, args }));

const change = (name: string) => fireEvent.click(screen.getByRole("button", { name: `Change ${name}` }));
const pick = (item: string) => fireEvent.click(screen.getByRole("menuitem", { name: item }));

describe("StopChangeMenu", () => {
  it("marks a stop optional, and an optional one part of the day again, for everyone", () => {
    render(<StopChangeMenu view={viewsFor([])[1]} date={TODAY} />);
    change("Lunch");
    pick("Make optional");
    const on = viewsFor([{ id: "se-opt0000001", date: TODAY, action: "optional", stop_key: `${TODAY}~n2`, optional: true, set_by: "Blair", set_at: "2027-02-11T03:00:00Z" }])[2];
    expect(on.stop.optional).toBe(true);
    render(<StopChangeMenu view={on} date={TODAY} />);
    change("Museum");
    pick("Make it part of the day");
    expect(sent()).toEqual([
      { kind: stopEditWrite.kind, args: { edit: expect.objectContaining({ action: "optional", stop_key: `${TODAY}~n1`, optional: true }) } },
      { kind: stopEditWrite.kind, args: { edit: expect.objectContaining({ action: "optional", stop_key: `${TODAY}~n2`, optional: false }) } },
    ]);
    expect(write.mock.calls.map(([, , o]) => o.toast)).toEqual(["Marked optional for everyone.", "Back in the day for everyone."]);
    render(<EditedLine view={on} />);
    expect(screen.getByText("Made optional by Blair")).toBeTruthy();
  });

  it("a stop of the plan itself opens its day in Edit plan; an added stop gets Rename instead (#131 follow-up)", () => {
    navigate.mockClear();
    render(<StopChangeMenu view={viewsFor([])[1]} date={TODAY} />);
    change("Lunch");
    pick("Edit in plan…");
    expect(navigate).toHaveBeenCalledWith(`/plan/edit/days/${TODAY}`);
    cleanup();
    // A follower or someone viewing as family can't edit the plan: no Change… at all, so no way into the editor.
    const was = people.value;
    people.value = { ...was, readOnly: true };
    render(<StopChangeMenu view={viewsFor([])[1]} date={TODAY} />);
    expect(screen.queryByRole("button", { name: "Change Lunch" })).toBeNull();
    people.value = was;
  });

  describe("Rename", () => {
    const add: StopEdit = { id: "se-add0000001", date: TODAY, action: "add", title: "Cafe Rose", title_local: "玫瑰", kind: "meal", time: "10:00", set_by: "Blair", set_at: "2027-02-11T03:00:00Z" };
    const addedView = (edits: StopEdit[] = [add]) => viewsFor(edits).find((v) => v.key === `${TODAY}~${add.id}`)!;

    it("is offered for a stop added in the app only, and only with the switch on", () => {
      const { unmount } = render(<StopChangeMenu view={addedView()} date={TODAY} />);
      change("Cafe Rose 玫瑰");
      expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toContain("Rename");
      unmount();
      render(<StopChangeMenu view={viewsFor([])[1]} date={TODAY} />);
      change("Lunch");
      expect(screen.queryByRole("menuitem", { name: "Rename" })).toBeNull();
      cleanup();
      renameSwitch.value = false;
      render(<StopChangeMenu view={addedView()} date={TODAY} />);
      change("Cafe Rose 玫瑰");
      expect(screen.queryByRole("menuitem", { name: "Rename" })).toBeNull();
      renameSwitch.value = true;
    });

    it("opens the name, kind and Where fields, and sends a rename for everyone with Undo in the toast", () => {
      render(<StopChangeMenu view={addedView()} date={TODAY} />);
      change("Cafe Rose 玫瑰");
      pick("Rename");
      const name = screen.getByLabelText("What is it?") as HTMLInputElement;
      expect(name.value).toBe("Cafe Rose");
      expect((screen.getByLabelText("Local name (optional)") as HTMLInputElement).value).toBe("玫瑰");
      expect((screen.getByRole("radio", { name: "Meal" }) as HTMLInputElement).checked).toBe(true);
      fireEvent.change(name, { target: { value: "  Cafe Roseto " } });
      fireEvent.click(screen.getByRole("radio", { name: "Sight" }));
      fireEvent.change(screen.getByLabelText("Where (optional)"), { target: { value: "12 Quay St" } });
      fireEvent.click(screen.getByRole("button", { name: "Save name" }));
      expect(sent()).toEqual([{ kind: stopEditWrite.kind, args: { edit: expect.objectContaining({ action: "rename", date: TODAY, stop_key: `${TODAY}~${add.id}`, title: "Cafe Roseto", title_local: "玫瑰", kind: "sight", address: "12 Quay St" }) } }]);
      expect(write.mock.calls[0][2].toast).toBe("Stop renamed for everyone.");
    });

    it("a new kind alone is sent and announced as a change, not a new name", () => {
      render(<StopChangeMenu view={addedView()} date={TODAY} />);
      change("Cafe Rose 玫瑰");
      pick("Rename");
      fireEvent.click(screen.getByRole("radio", { name: "Sight" }));
      fireEvent.click(screen.getByRole("button", { name: "Save name" }));
      expect(sent()[0].args).toMatchObject({ edit: { title: "Cafe Rose", same_name: true, kind: "sight" } });
      expect(write.mock.calls[0][2].toast).toBe("Stop saved for everyone.");
      expect((sent()[0].args as { edit: StopEdit }).edit).not.toHaveProperty("address");
      // A new name alone says nothing of the kind: someone else may have changed it since.
      cleanup();
      write.mockClear();
      render(<StopChangeMenu view={addedView()} date={TODAY} />);
      change("Cafe Rose 玫瑰");
      pick("Rename");
      fireEvent.change(screen.getByLabelText("What is it?"), { target: { value: "Cafe Roseto" } });
      fireEvent.click(screen.getByRole("button", { name: "Save name" }));
      const { edit } = sent()[0].args as { edit: StopEdit };
      expect(edit).toMatchObject({ title: "Cafe Roseto", same_name: false });
      expect(edit).not.toHaveProperty("kind");
    });

    it("what someone else changed while the form was open is not sent back as it was", () => {
      const theirs: StopEdit = { id: "se-theirs0001", date: TODAY, action: "rename", stop_key: `${TODAY}~${add.id}`, title: "Cafe Roseto", same_name: false, address: "2 Second Rd", set_by: "Casey", set_at: "2027-02-11T04:00:00Z" };
      const { rerender } = render(<StopChangeMenu view={addedView([{ ...add, address: "1 First Rd" }])} date={TODAY} />);
      change("Cafe Rose 玫瑰");
      pick("Rename");
      fireEvent.click(screen.getByRole("radio", { name: "Sight" }));
      rerender(<StopChangeMenu view={addedView([{ ...add, address: "1 First Rd" }, theirs])} date={TODAY} />);
      fireEvent.click(screen.getByRole("button", { name: "Save name" }));
      const { edit } = sent()[0].args as { edit: StopEdit };
      expect(edit).toMatchObject({ same_name: true, kind: "sight" });
      expect(edit).not.toHaveProperty("address");
    });

    it("a new kind under the same name says Changed, not Renamed", () => {
      const kind: StopEdit = { id: "se-kind000001", date: TODAY, action: "rename", stop_key: `${TODAY}~${add.id}`, title: "Cafe Rose", title_local: "玫瑰", kind: "show", set_by: "Casey", set_at: "2027-02-11T04:00:00Z" };
      render(<EditedLine view={addedView([add, kind])} />);
      expect(screen.getByText(/Changed by Casey/)).toBeTruthy();
      expect(screen.queryByText(/Renamed/)).toBeNull();
    });

    it("so does a new kind for a stop of the plan itself, whatever its name in the plan; a new name still says Renamed", () => {
      const line = (title: string, same_name: boolean) => {
        const on: StopEdit = { id: "se-kind000002", date: TODAY, action: "rename", stop_key: `${TODAY}~n1`, title, same_name, kind: "show", set_by: "Casey", set_at: "2027-02-11T04:00:00Z" };
        const { container } = render(<EditedLine view={viewsFor([on])[1]} />);
        return container.textContent;
      };
      expect(line("Lunch", true)).toBe("Changed by Casey");
      expect(line("Brunch", false)).toBe("Renamed by Casey");
    });

    it("starts from the latest rename, shows who renamed it, and cannot save an empty name", () => {
      const rn: StopEdit = { id: "se-ren0000001", date: TODAY, action: "rename", stop_key: `${TODAY}~${add.id}`, title: "Cafe Roseto", set_by: "Casey", set_at: "2027-02-11T04:00:00Z" };
      const v = addedView([add, rn]);
      render(<EditedLine view={v} />);
      // Still marked as added by the app, with the latest change after it.
      expect(screen.getByText("Added by Blair")).toBeTruthy();
      expect(screen.getByText(/Renamed by Casey/)).toBeTruthy();
      render(<StopChangeMenu view={v} date={TODAY} />);
      change("Cafe Roseto 玫瑰");
      pick("Rename");
      const name = screen.getByLabelText("What is it?") as HTMLInputElement;
      expect(name.value).toBe("Cafe Roseto");
      fireEvent.change(name, { target: { value: " " } });
      expect((screen.getByRole("button", { name: "Save name" }) as HTMLButtonElement).disabled).toBe(true);
    });

    it("sends an emptied local name as \"\" so it is taken away, and leaves out a field that was never there", () => {
      render(<StopChangeMenu view={addedView()} date={TODAY} />);
      change("Cafe Rose 玫瑰");
      pick("Rename");
      fireEvent.change(screen.getByLabelText("Local name (optional)"), { target: { value: "" } });
      fireEvent.click(screen.getByRole("button", { name: "Save name" }));
      const edit = (sent()[0].args as { edit: Record<string, unknown> }).edit;
      expect(edit).toMatchObject({ action: "rename", title: "Cafe Rose", title_local: "", same_name: false });
      // And it is gone from the day.
      expect(addedView([add, { ...edit, set_by: "Casey", set_at: "2027-02-11T05:00:00Z" } as unknown as StopEdit]).stop.title).toBe("Cafe Rose");
      expect(edit.address).toBeUndefined();
    });

    it("offers no Where for a place from our list: it keeps its own address", () => {
      const item: StopEdit = { ...add, id: "se-add0000002", item_id: "x-1", title: "Acrobats", title_local: undefined };
      render(<StopChangeMenu view={viewsFor([item]).find((v) => v.key === `${TODAY}~${item.id}`)!} date={TODAY} />);
      change("Acrobats");
      pick("Rename");
      expect(screen.queryByLabelText("Where (optional)")).toBeNull();
    });
  });

  it('a day after tomorrow can be changed under the group rule "any", and not under "near"', () => {
    const far = "2027-02-13";
    const v = viewsFor([], far)[1];
    people.value = { ...people.value, state: { group_rules: { proposal_rule: "majority", stop_edits: "any" } } };
    const { unmount } = render(<StopChangeMenu view={v} date={far} />);
    change("Lunch");
    expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toContain("Make optional");
    unmount();
    // Months before the trip: "any" still opens it, "near" leaves it to a proposal (and says so under the day).
    clockToday.value = "2026-11-27";
    const again = render(<StopChangeMenu view={v} date={far} />);
    expect(again.container.textContent).toContain("Change");
    again.unmount();
    people.value = { ...people.value, state: { group_rules: { proposal_rule: "majority", stop_edits: "near" } } };
    const r = render(<StopChangeMenu view={v} date={far} />);
    expect(r.container.textContent).toBe("");
    render(<DayEditNote date={far} />);
    expect(screen.getByText(/later days go to the group/)).toBeTruthy();
  });

  it("drops, moves, retimes and notes a stop of today through the write queue, all from one Change… menu", () => {
    const v = viewsFor([])[1];
    render(<StopChangeMenu view={v} date={TODAY} />);
    change("Lunch");
    expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toEqual(["Skip", "Change time", "Move to Wed 10 Feb", "Move to tomorrow", "Note for us", "Make optional", "Drop", "Edit in plan…"]);
    pick("Drop");
    change("Lunch");
    pick("Move to tomorrow");
    change("Lunch");
    pick("Change time");
    fireEvent.change(screen.getByLabelText("New time"), { target: { value: "13:30" } });
    fireEvent.click(screen.getByRole("button", { name: "Save time" }));
    change("Lunch");
    pick("Note for us");
    fireEvent.change(screen.getByRole("textbox", { name: "Note for us" }), { target: { value: "cash only" } });
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    expect(sent()).toEqual([
      { kind: stopEditWrite.kind, args: { edit: expect.objectContaining({ action: "drop", date: TODAY, stop_key: `${TODAY}~n1` }) } },
      { kind: stopEditWrite.kind, args: { edit: expect.objectContaining({ action: "move", date: TODAY, stop_key: `${TODAY}~n1`, to_date: TOMORROW }) } },
      { kind: stopEditWrite.kind, args: { edit: expect.objectContaining({ action: "retime", stop_key: `${TODAY}~n1`, time: "13:30" }) } },
      { kind: stopEditWrite.kind, args: { edit: expect.objectContaining({ action: "note", stop_key: `${TODAY}~n1`, note: "cash only" }) } },
    ]);
    for (const [, args] of write.mock.calls) expect(args.edit.id).toMatch(/^se-[a-z0-9]+$/);
  });

  it("Skip is in the menu and marks the stop for the group", () => {
    render(<StopChangeMenu view={viewsFor([])[0]} date={TODAY} />);
    change("Temple");
    pick("Skip");
    expect(people.value.setStopOutcome).toHaveBeenCalledWith(`${TODAY}~n0`, "skipped", expect.anything());
  });

  it("asks before dropping a booked stop for everyone, and only drops on yes", () => {
    const v = { ...viewsFor([])[1], booking: { state: "booked" as const } };
    render(<StopChangeMenu view={v} date={TODAY} />);
    change("Lunch");
    pick("Drop");
    expect(screen.getByText("This is booked — drop it for everyone?")).toBeInTheDocument();
    expect(write).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect(write).not.toHaveBeenCalled();
    change("Lunch");
    pick("Drop");
    fireEvent.click(screen.getByRole("button", { name: "Drop for everyone" }));
    expect(sent()).toEqual([{ kind: stopEditWrite.kind, args: { edit: expect.objectContaining({ action: "drop", stop_key: `${TODAY}~n1` }) } }]);
  });

  it("asks before dropping a stop someone else added, not one I added", () => {
    const add: StopEdit = { id: "se-add0000003", date: TODAY, action: "add", title: "Tea", time: "16:00", set_by: "Blair", set_at: "2027-02-11T03:00:00Z" };
    const v = viewsFor([add]).find((x) => x.name === "Tea")!;
    const { unmount } = render(<StopChangeMenu view={v} date={TODAY} />);
    change("Tea");
    pick("Drop");
    expect(screen.getByText(/Blair added it\./)).toBeInTheDocument();
    unmount();
    people.value = { ...people.value, myName: "Blair" };
    render(<StopChangeMenu view={v} date={TODAY} />);
    change("Tea");
    pick("Drop");
    expect(sent()).toEqual([{ kind: stopEditRevertWrite.kind, args: { id: add.id } }]);
  });

  it("a dropped stop offers Put back (44px), which reverts the drop", () => {
    const v = viewsFor([dropByCasey])[1];
    const { container } = render(<StopChangeMenu view={v} date={TODAY} />);
    expect(container).toBeEmptyDOMElement();
    render(<PutBack view={v} date={TODAY} />);
    const put = screen.getByRole("button", { name: "Put back Lunch" });
    expect(put.className).toContain("min-h-11");
    fireEvent.click(put);
    expect(sent()).toEqual([{ kind: stopEditRevertWrite.kind, args: { id: dropByCasey.id } }]);
  });

  it("shows nothing for a later day, for family, or in a preview", () => {
    const later = viewsFor([], "2027-02-15")[0];
    const { container, rerender } = render(<StopChangeMenu view={later} date="2027-02-15" />);
    expect(container).toBeEmptyDOMElement();
    people.value = { isTraveler: false, readOnly: true, write };
    rerender(<StopChangeMenu view={viewsFor([])[0]} date={TODAY} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("the edited day", () => {
  it("keeps a dropped stop struck through with who dropped it, and doesn't number it", () => {
    render(
      <MemoryRouter>
        <StopTimeline stops={viewsFor([dropByCasey])} onOpen={() => {}} />
      </MemoryRouter>,
    );
    expect(screen.getByText("Dropped by Casey")).toBeInTheDocument();
    expect(screen.getByText("Lunch").className).toContain("line-through");
    // Temple 1, Lunch (no number), Museum 2.
    const numbers = [...document.querySelectorAll("li .tabular-nums.rounded-full")].map((n) => n.textContent);
    expect(numbers).toEqual(["1", "", "2"]);
  });

  it("says who added a stop", () => {
    const add: StopEdit = { id: "se-add0000002", date: TODAY, action: "add", title: "Tea", time: "16:00", set_by: "Blair", set_at: "2027-02-11T03:00:00Z" };
    render(<EditedLine view={viewsFor([add]).find((v) => v.name === "Tea")!} />);
    expect(screen.getByText("Added by Blair")).toBeInTheDocument();
  });

  it("tells travelers why a later day goes to the group", () => {
    const { container, rerender } = render(<DayEditNote date="2027-02-15" />);
    expect(container).toHaveTextContent("later days go to the group");
    // Under way, every day from today to the last one is in the window.
    rerender(<DayEditNote date="2027-02-14" />);
    expect(container).toBeEmptyDOMElement();
    rerender(<DayEditNote date="2027-02-15" />);
    rerender(<DayEditNote date={TOMORROW} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("AddStopDialog", () => {
  it("adds a typed-in stop with its time, kind and note", () => {
    const onClose = vi.fn();
    render(<AddStopDialog open onClose={onClose} date={TOMORROW} groups={[]} />);
    // From our list there's no Add button: tapping a row adds it.
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Type a name" }));
    expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("What is it?"), { target: { value: "Dumplings near the hotel" } });
    fireEvent.click(screen.getByRole("radio", { name: "Meal" }));
    fireEvent.change(screen.getByLabelText("Time (optional)"), { target: { value: "13:00" } });
    fireEvent.change(screen.getByLabelText("Note for us (optional, only the travelers see it)"), { target: { value: "cash only" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(sent()).toEqual([
      { kind: stopEditWrite.kind, args: { edit: expect.objectContaining({ action: "add", date: TOMORROW, title: "Dumplings near the hotel", kind: "meal", time: "13:00", note: "cash only" }) } },
    ]);
    expect(onClose).toHaveBeenCalled();
  });

  it("on a split day asks whose part it goes in", () => {
    render(<AddStopDialog open onClose={() => {}} date={TODAY} groups={["Alex", "Blair and Casey"]} />);
    fireEvent.click(screen.getByRole("radio", { name: "Type a name" }));
    fireEvent.change(screen.getByLabelText("What is it?"), { target: { value: "Tea" } });
    fireEvent.click(screen.getByRole("radio", { name: "Alex" }));
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(write.mock.calls[0][1].edit).toMatchObject({ stop_group: "Alex", title: "Tea" });
  });
});

describe("the stop picker", () => {
  const item = (id: string, kind: IndexedItemData["kind"], name: string, lat: number, extra: Record<string, unknown> = {}) => [id, { id, kind, name_en: name, city: "faraway", status: "suggested", lat, lng: 121.47, href: `/x#${id}`, item: {}, ...extra }] as const;
  beforeEach(() => {
    itemIndex.value = new Map<string, IndexedItemData>([
      item("sh-hotpot", "restaurant", "Hotpot", 31.24, { name_local: "\u6d77\u5e95\u635e" }), // about 1.1 km from the stop above
      item("sh-noodles", "restaurant", "Noodles", 31.3), // about 7.8 km
      item("sh-museum", "experience", "Museum", 31.231), // about 0.1 km
      item("sh-silk", "shop", "Silk market", 31.26),
      item("sh-hotel", "hotel", "The Hotel", 31.23),
      item("sh-train", "transport", "Train to Seacliff", 31.23),
    ]);
  });
  afterEach(() => {
    itemIndex.value = new Map();
    tripDays.value = [];
  });
  const rows = () => screen.getAllByRole("option").map((o) => o.textContent ?? "");

  it("offers things to do only, nearest to the stop above first, with the distance on each row", () => {
    render(<AddStopDialog open onClose={() => {}} date={TOMORROW} at={{ time: "13:30", from: { lat: 31.23, lng: 121.47 } }} />);
    const list = rows();
    expect(list).toHaveLength(4);
    expect(list.map((r) => r.split(/Food|Experience|Shopping/)[0])).toEqual(["Museum", "Hotpot\u6d77\u5e95\u635e", "Silk market", "Noodles"]);
    expect(list[0]).toMatch(/100 m$/);
    expect(list[1]).toMatch(/1\.1 km$/);
    expect(list.join()).not.toMatch(/The Hotel|Train/);
  });

  it("filters by type, alongside the search", () => {
    render(<AddStopDialog open onClose={() => {}} date={TOMORROW} at={{ from: { lat: 31.23, lng: 121.47 } }} />);
    fireEvent.click(screen.getByRole("button", { name: "Food" }));
    expect(rows()).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Shops" }));
    expect(rows()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Sights and experiences" }));
    expect(rows()[0]).toMatch(/^Museum/);
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "silk" } });
    expect(rows()).toHaveLength(1);
  });

  it("one tap on a row adds it at the time between its neighbours, with its local-script name", () => {
    const onClose = vi.fn();
    render(<AddStopDialog open onClose={onClose} date={TOMORROW} at={{ time: "13:30", from: { lat: 31.23, lng: 121.47 } }} />);
    expect(screen.getByLabelText("Time (optional)")).toHaveValue("13:30");
    fireEvent.click(screen.getByRole("option", { name: /Hotpot/ }));
    expect(sent()).toEqual([
      { kind: stopEditWrite.kind, args: { edit: expect.objectContaining({ action: "add", date: TOMORROW, item_id: "sh-hotpot", title: "Hotpot", title_local: "\u6d77\u5e95\u635e", kind: "meal", time: "13:30" }) } },
    ]);
    expect(write.mock.calls[0][2]).toMatchObject({ toast: "Stop added for everyone." });
    expect(onClose).toHaveBeenCalled();
  });

  it("says when an item is already planned for another day, or this one", () => {
    tripDays.value = [
      { date: TODAY, day: { stops: [{ time: "10:00", title: "Museum", ref: "sh-museum" }] } },
      { date: TOMORROW, day: { stops: [{ time: "12:00", title: "Hotpot", ref: "sh-hotpot" }] } },
    ];
    render(<AddStopDialog open onClose={() => {}} date={TOMORROW} />);
    expect(rows().find((r) => r.startsWith("Museum"))).toMatch(/Planned for /);
    expect(rows().find((r) => r.startsWith("Hotpot"))).toMatch(/Already on this day/);
    expect(rows().find((r) => r.startsWith("Noodles"))).not.toMatch(/Planned|Already/);
  });

  it("the Enter key adds the highlighted row without submitting a form", () => {
    render(<AddStopDialog open onClose={() => {}} date={TOMORROW} at={{ from: { lat: 31.23, lng: 121.47 } }} />);
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    expect(write.mock.calls[0][1].edit).toMatchObject({ item_id: "sh-museum" });
  });
});

describe("a day that has passed", () => {
  const YESTERDAY = "2027-02-10";
  const rules = (after_trip: "admin" | "locked") => ({ state: { group_rules: { proposal_rule: "majority" as const, stop_edits: "any" as const, after_trip } } });

  it("any traveler can change its stops; once the owner locks past days it says so, and only the owner still can", () => {
    people.value = { ...people.value, ...rules("admin") };
    const v = viewsFor([])[1];
    const menu = () => {
      cleanup();
      render(<StopChangeMenu view={v} date={YESTERDAY} />);
      change("Lunch");
      return screen.getAllByRole("menuitem").map((m) => m.textContent);
    };
    expect(menu()).toEqual(expect.arrayContaining(["Skip", "Change time", "Drop"]));
    expect(render(<DayEditNote date={YESTERDAY} />).container).toBeEmptyDOMElement();
    people.value = { ...people.value, ...rules("locked") };
    // Went and Skip stay, as on any day that has come.
    expect(menu()).toEqual(["Skip"]);
    expect(render(<DayEditNote date={YESTERDAY} />).container).toHaveTextContent("The trip owner has locked past days.");
    people.value = { ...people.value, viewer: { admin: true } };
    expect(menu()).toEqual(expect.arrayContaining(["Skip", "Change time", "Drop"]));
  });
});

describe("moving a stop inside the edit window", () => {
  it("offers the day before and after, up to the last trip day", () => {
    const v = viewsFor([], "2027-02-12")[0];
    render(<StopChangeMenu view={v} date="2027-02-12" />);
    change("Temple");
    const labels = screen.getAllByRole("menuitem").map((m) => m.textContent ?? "");
    expect(labels.filter((l) => l.startsWith("Move to"))).toHaveLength(2);
    expect(labels).toContain("Move to today");
    pick("Move to today");
    expect(sent()).toEqual([{ kind: stopEditWrite.kind, args: { edit: expect.objectContaining({ action: "move", date: "2027-02-12", to_date: TODAY }) } }]);
  });

  it("the last trip day only offers the day before", () => {
    const v = viewsFor([], "2027-02-14")[0];
    render(<StopChangeMenu view={v} date="2027-02-14" />);
    change("Temple");
    expect(screen.getAllByRole("menuitem").filter((m) => m.textContent?.startsWith("Move to"))).toHaveLength(1);
  });
});

describe("the + between stops", () => {
  it("is a button named 'Add a stop here'", () => {
    const onClick = vi.fn();
    render(<AddHereButton onClick={onClick} />);
    fireEvent.click(screen.getByRole("button", { name: "Add a stop here" }));
    expect(onClick).toHaveBeenCalled();
  });
});

describe("the review line", () => {
  it("links an edit's proposal while it is open, and says nothing once it has passed", () => {
    const add: StopEdit = { id: "se-add0000009", date: "2027-02-13", action: "add", title: "Tea", time: "16:00", set_by: "Blair", set_at: "2027-02-11T03:00:00Z", review_changeset: "2027-02-11-01" };
    const v = viewsFor([add], "2027-02-13").find((x) => x.name === "Tea")!;
    content.value = { changesets: [{ id: "2027-02-11-01" }] };
    const { container, rerender } = render(
      <MemoryRouter>
        <EditedLine view={v} />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: "See the proposal" })).toHaveAttribute("href", "/approvals#2027-02-11-01");
    content.value = { changesets: [{ id: "2027-02-11-01", accepted_on: "2027-02-13" }] };
    rerender(
      <MemoryRouter>
        <EditedLine view={v} />
      </MemoryRouter>,
    );
    expect(container).not.toHaveTextContent("proposal");
  });
});
