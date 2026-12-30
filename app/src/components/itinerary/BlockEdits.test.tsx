// @vitest-environment jsdom
/** Edit day with blocks and planned lengths: How long on an add and a retime, a shop into the day's block, a new block, a place taken out. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const TODAY = "2026-11-18";
const TOMORROW = "2026-11-19";
const people = vi.hoisted(() => ({ value: {} as PeopleData }));
const write = vi.hoisted(() => vi.fn());
vi.mock("@/lib/content", () => ({ useContent: () => ({ data: {} } satisfies ContentResult) } satisfies ContentMock));
vi.mock("@/lib/people", () => ({ useOptionalPeople: () => null, usePeople: () => people.value } satisfies PeopleMock));
const navigate = vi.hoisted(() => vi.fn());
vi.mock("react-router", async (orig) => ({ ...(await orig<typeof import("react-router")>()), useNavigate: () => navigate }));
vi.mock("@/lib/switches", () => ({ useSwitch: () => false }));
vi.mock("@/lib/clock", async (orig) => ({ ...(await orig<typeof import("@/lib/clock")>()), useToday: () => "2026-11-18" }));
vi.mock("@/lib/trip", () => ({ useTripDays: () => [] }));
const itemIndex = vi.hoisted(() => ({ value: new Map() as ItemIndexData }));
vi.mock("@/lib/items", async (orig) => ({ ...(await orig<typeof import("@/lib/items")>()), useItemIndex: () => itemIndex.value, useCities: () => [] } satisfies ItemsMock));

import { AddStopDialog } from "./AddStop";
import { StopChangeMenu } from "./StopEdits";
import type { StopView } from "./Timeline";
import type { ContentMock, ContentResult, IndexedItemData, ItemIndexData, ItemsMock, PeopleData, PeopleMock } from "@/test/typed-mocks";

const SH = {
  "sh-anfu-road": [31.215057, 121.43577, "Anfu Road", "street"],
  "sh-jellycat-looknow": [31.209344, 121.435411, "Jellycat staircase", "store"],
  "sh-tagi": [31.213818, 121.441826, "Tagi.", "store"],
  "sh-wiggle-wiggle-anfu": [31.2162, 121.4412, "wiggle wiggle", "store"],
  "sh-wukang-mansion-souvenirs": [31.206256, 121.433729, "Wukang Mansion souvenirs", "store"],
} as const;
const LUNCH = { lat: 31.2075, lng: 121.434 };

beforeEach(() => {
  write.mockReset().mockResolvedValue({ queued: false });
  people.value = { isTraveler: true, readOnly: false, write, stopEdits: [], myName: "Alex", bookingsFor: () => [], setStopOutcome: vi.fn().mockResolvedValue(undefined) };
  itemIndex.value = new Map<string, IndexedItemData>([
    ...Object.entries(SH).map(([id, [lat, lng, name, kind]]) => [id, { id, kind: "shop", name_en: name, city: "faraway", status: "suggested", lat, lng, href: `/shopping#${id}`, item: { kind } }] as const),
    ["sh-museum", { id: "sh-museum", kind: "experience", name_en: "Museum", city: "faraway", status: "suggested", lat: 31.21, lng: 121.44, href: "/x", item: { duration: "1.5h" } }],
  ]);
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.setAttribute("open", ""); } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute("open"); } });
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

const change = (name: string) => fireEvent.click(screen.getByRole("button", { name: `Change ${name}` }));
const pick = (item: string) => fireEvent.click(screen.getByRole("menuitem", { name: item }));
const edit = (i: number) => write.mock.calls[i][1].edit;

describe("adding with How long", () => {
  it("one tap adds a place with its recommended length; the toast offers Change time next to Undo", () => {
    const onChangeTime = vi.fn();
    render(<AddStopDialog open onClose={() => {}} date={TOMORROW} at={{ time: "13:30", from: LUNCH }} onChangeTime={onChangeTime} />);
    expect(screen.getByRole("button", { name: "Recommended" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("option", { name: /Museum/ }));
    const [, args, opts] = write.mock.calls[0];
    expect(args.edit).toMatchObject({ action: "add", item_id: "sh-museum", time: "13:30", end_time: "15:00" });
    expect(opts.toastAlso.label).toBe("Change time");
    opts.toastAlso.onClick();
    expect(onChangeTime).toHaveBeenCalledWith({ key: `${TOMORROW}~${args.edit.id}`, name: "Museum", time: "13:30", end: "15:00", recommended: 90 });
  });

  it("a set length wins over the recommended one; No set time keeps only a start", () => {
    render(<AddStopDialog open onClose={() => {}} date={TOMORROW} at={{ time: "13:30", from: LUNCH }} />);
    fireEvent.click(screen.getByRole("button", { name: "2 h" }));
    fireEvent.click(screen.getByRole("option", { name: /Museum/ }));
    expect(edit(0)).toMatchObject({ end_time: "15:30" });
    cleanup();
    render(<AddStopDialog open onClose={() => {}} date={TOMORROW} at={{ time: "13:30", from: LUNCH }} />);
    fireEvent.click(screen.getByRole("button", { name: "No set time" }));
    fireEvent.click(screen.getByRole("option", { name: /Museum/ }));
    expect(edit(1)).not.toHaveProperty("end_time");
  });

  it("a typed-in stop takes a length too", () => {
    render(<AddStopDialog open onClose={() => {}} date={TOMORROW} at={{ time: "14:00", from: LUNCH }} />);
    fireEvent.click(screen.getByRole("radio", { name: "Type a name" }));
    fireEvent.change(screen.getByLabelText("What is it?"), { target: { value: "XYZ market" } });
    fireEvent.click(screen.getByRole("button", { name: "2 h" }));
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(edit(0)).toMatchObject({ action: "add", title: "XYZ market", time: "14:00", end_time: "16:00" });
  });
});

describe("shopping blocks in Edit day", () => {
  it("a shop never becomes a timed stop: it joins the nearest shopping block within a walk, with Undo", () => {
    const spot = (id: string) => ({ id, lat: SH[id as keyof typeof SH][0], lng: SH[id as keyof typeof SH][1] });
    const far = { key: `${TOMORROW}~n9`, refs: ["sh-museum"], spots: [{ id: "sh-museum", lat: 31.3, lng: 121.6 }] };
    const near = { key: `${TOMORROW}~n4`, refs: ["sh-tagi"], spots: [spot("sh-tagi")] };
    render(<AddStopDialog open onClose={() => {}} date={TOMORROW} at={{ from: LUNCH }} blocks={[far, near]} />);
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: /Jellycat/ }));
    expect(edit(0)).toMatchObject({ action: "block", stop_key: `${TOMORROW}~n4`, item_id: "sh-jellycat-looknow", member: "in" });
    expect(write.mock.calls[0][2]).toMatchObject({ toast: "Added to the shopping block." });
  });

  it("a shop with no block near it starts a block over the free gap, named after its street, with Change time", () => {
    const onChangeTime = vi.fn();
    const far = { key: `${TOMORROW}~n9`, refs: ["sh-museum"], spots: [{ id: "sh-museum", lat: 31.3, lng: 121.6 }] };
    render(<AddStopDialog open onClose={() => {}} date={TOMORROW} at={{ from: LUNCH, above: { time: "11:30", end: "12:45" }, below: { time: "19:00" } }} blocks={[far]} onChangeTime={onChangeTime} />);
    fireEvent.click(screen.getByRole("option", { name: /Jellycat/ }));
    const [, args, opts] = write.mock.calls[0];
    expect(args.edit).toMatchObject({ action: "add", kind: "shopping", time: "12:45", end_time: "19:00", refs: ["sh-jellycat-looknow"], item_id: "sh-anfu-road", title: "Shopping · Anfu Road" });
    expect(args.edit.item_id).not.toBe("sh-jellycat-looknow");
    expect(opts.toast).toBe("Started a shopping block, 12:45–19:00");
    expect(opts.toastAlso.label).toBe("Change time");
    opts.toastAlso.onClick();
    expect(onChangeTime).toHaveBeenCalledWith(expect.objectContaining({ key: `${TOMORROW}~${args.edit.id}`, time: "12:45", end: "19:00", block: true }));
  });

  it("a shopping street or area starts a block with itself in it", () => {
    render(<AddStopDialog open onClose={() => {}} date={TOMORROW} at={{ from: LUNCH, above: { time: "11:30" }, below: { time: "19:00" } }} />);
    fireEvent.click(screen.getByRole("option", { name: /Anfu Road/ }));
    expect(edit(0)).toMatchObject({ action: "add", kind: "shopping", refs: ["sh-anfu-road"], title: "Shopping · Anfu Road", time: "12:30" });
    expect(edit(0)).not.toHaveProperty("item_id");
  });

  it("adds a block: the free gap between its neighbours, a walkable group in one tap, its street as the anchor", () => {
    render(<AddStopDialog open onClose={() => {}} date={TOMORROW} at={{ from: LUNCH, above: { time: "11:30", end: "12:45" }, below: { time: "19:00" }, near: [LUNCH] }} />);
    fireEvent.click(screen.getByRole("radio", { name: "Shops" }));
    expect(screen.getByLabelText("Starts at")).toHaveValue("12:45");
    expect(screen.getByLabelText("Ends at")).toHaveValue("19:00");
    expect(screen.getByRole("button", { name: "Add block" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /^Anfu Road · 4 shops/ }));
    fireEvent.click(screen.getByRole("button", { name: "Add block" }));
    expect(edit(0)).toMatchObject({ action: "add", time: "12:45", end_time: "19:00", kind: "shopping", item_id: "sh-anfu-road", title: "Shopping · Anfu Road" });
    expect([...edit(0).refs].sort()).toEqual(["sh-jellycat-looknow", "sh-tagi", "sh-wiggle-wiggle-anfu", "sh-wukang-mansion-souvenirs"]);
    expect(write.mock.calls[0][2]).toMatchObject({ toast: "Shopping block added for everyone." });
  });

  it("Change time on a block needs an end (no 'No set time'); on a stop, No set time takes the end away", () => {
    const block: StopView = { key: `${TODAY}~n4`, stop: { time: "13:00", end: "18:00", title: "Shops", refs: ["sh-tagi"] }, name: "Shops", block: { rows: [], nearby: [] } };
    render(<StopChangeMenu view={block} date={TODAY} />);
    change("Shops");
    pick("Change time");
    expect(screen.getByLabelText("Starts at")).toHaveValue("13:00");
    expect(screen.queryByRole("button", { name: "No set time" })).toBeNull();
    expect(screen.getByRole("button", { name: "Until…" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.change(screen.getByLabelText("Ends at"), { target: { value: "17:30" } });
    fireEvent.click(screen.getByRole("button", { name: "Save time" }));
    expect(edit(0)).toMatchObject({ action: "retime", stop_key: `${TODAY}~n4`, time: "13:00", end_time: "17:30" });
    cleanup();
    const lunch: StopView = { key: `${TODAY}~n1`, stop: { time: "12:00", end: "13:00", title: "Lunch", kind: "meal" }, name: "Lunch" };
    render(<StopChangeMenu view={lunch} date={TODAY} />);
    change("Lunch");
    pick("Change time");
    expect(screen.getByRole("button", { name: "1 h" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "No set time" }));
    fireEvent.click(screen.getByRole("button", { name: "Save time" }));
    expect(edit(1)).toMatchObject({ action: "retime", time: "12:00", end_time: "" });
  });

  it("a place inside a block: Skip, or take it out of the block", () => {
    const tagi: StopView = { key: `${TODAY}~n4#sh-tagi`, stop: { title: "Tagi." }, name: "Tagi.", member: { blockKey: `${TODAY}~n4`, itemId: "sh-tagi" } };
    render(<StopChangeMenu view={tagi} date={TODAY} />);
    change("Tagi.");
    expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toEqual(["Skip", "Take Tagi. out of the block"]);
    pick("Take Tagi. out of the block");
    expect(edit(0)).toMatchObject({ action: "block", date: TODAY, stop_key: `${TODAY}~n4`, item_id: "sh-tagi", member: "out" });
    expect(write.mock.calls[0][2]).toMatchObject({ toast: "Taken out of the block for everyone." });
  });
});
