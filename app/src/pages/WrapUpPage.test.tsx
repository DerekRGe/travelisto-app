// @vitest-environment jsdom
/** The evening wrap-up screen: its three steps, one-tap Went / Skipped on stops whose time has come, progress and the all-done state. */
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  setOutcome: vi.fn(async () => {}),
  setDay: vi.fn(),
  needs: {} as Record<string, unknown>,
  toPay: [] as { item: { id: string; title: string } }[],
  openSpend: vi.fn(),
  inPlace: false,
  write: vi.fn(async (_kind: unknown, _args: DayChange) => ({ queued: false })),
}));
vi.mock("@/lib/switches", () => ({ useSwitch: () => m.inPlace }));
// No journey stops here: the written clocks stand (lib/stop-clock.ts is tested on its own).
vi.mock("@/lib/stop-clock", () => ({ useStopMinutes: () => undefined }));
vi.mock("@/lib/people", () => ({ useOptionalPeople: () => null, usePeople: () => ({ canWrite: true, isTraveler: true, readOnly: false, write: m.write, stopEdits: [], roster: [], setStopOutcome: m.setOutcome } satisfies PeopleData) } satisfies PeopleMock));
vi.mock("@/components/journal/PhotoButton", () => ({ PhotoButton: ({ label, itemId }: { label?: string; itemId?: string }) => <button data-item={itemId}>{label}</button> }));
vi.mock("@/components/spend/TodayPaidPrompts", () => ({ useTodayPaid: () => m.toPay }));
vi.mock("@/components/spend/PaidButton", () => ({ openSpendDialog: m.openSpend }));
vi.mock("@/lib/spend", () => ({ itemTitle: (i: { title: string }) => i.title }));
vi.mock("@/lib/wrap-up", async (orig) => ({
  ...(await orig<typeof import("@/lib/wrap-up")>()),
  useWrapUpDays: () => ({ stateOf: () => undefined, set: m.setDay }),
  useWrapUpNeeds: () => m.needs,
}));

import { type DayChange, dayChangeWrite } from "@/lib/stop-edit-writes";
import WrapUpPage from "./WrapUpPage";
import { inFarEastZone } from "../test/trip-settings";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

inFarEastZone();

const stop = (key: string, title: string, outcome?: "done" | "skipped", ref?: string, time = "10:00") => ({ key, stop: { title, time, ref }, outcome });
const base = () => {
  const john = stop("2027-02-10~john", "Mount John", undefined, "john");
  const chips = stop("2027-02-10~chips", "Fish and chips", undefined, "chips");
  return { markable: [john, chips], unmarked: [john, chips], went: [], paid: 1, photos: 0, photosFor: () => 0, todo: true, isTripDay: true };
};
const show = (url = "/wrap-up") => render(<MemoryRouter initialEntries={[url]}><WrapUpPage /></MemoryRouter>);

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.setAttribute("open", ""); } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute("open"); } });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-02-10T06:00:00Z")); // 19:00 on the trip's clock
  localStorage.clear();
  m.setOutcome.mockClear();
  m.setDay.mockClear();
  m.needs = base();
  m.toPay = [];
  m.openSpend.mockClear();
});
afterEach(() => {
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.useRealTimers();
  m.inPlace = false;
  m.write.mockClear();
});

describe("the wrap-up screen", () => {
  it("shows the three steps and a progress line", () => {
    show();
    expect(screen.getByRole("heading", { name: "Wrap up today" })).toBeInTheDocument();
    for (const name of ["What happened", "What did you pay", "Photos"]) expect(screen.getByRole("heading", { name: new RegExp(name) })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("0 of 3 done");
  });

  it("asks only about stops whose time has come, with the name on its own line and the raw note below", () => {
    const early = stop("2027-02-10~tw", "Hillfield Movie Set (booked: entry 09:31-10:30)", undefined, undefined, "09:30");
    const untimedBefore = stop("2027-02-10~walk", "Walk the shore", undefined, undefined, "");
    const mid = stop("2027-02-10~p", "Lookout", undefined, undefined, "16:30");
    const untimedAfter = stop("2027-02-10~tea", "Tea", undefined, undefined, "");
    const late = stop("2027-02-10~night", "Night market", undefined, undefined, "20:30");
    m.needs = { ...base(), markable: [early, untimedBefore, mid, untimedAfter, late], unmarked: [early, untimedBefore, mid, untimedAfter, late] };
    show(); // 19:00 on the trip's clock
    expect(screen.getByText("Hillfield Movie Set")).toBeInTheDocument();
    expect(screen.getByText("09:30 · entry 09:31-10:30")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "We went to Walk the shore" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "We went to Lookout" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "We went to Tea" })).toBeNull();
    expect(screen.queryByRole("button", { name: "We went to Night market" })).toBeNull();
  });

  it("costs: a Paid row per stop with nothing recorded, and 'Nothing else today' is a choice, never pre-ticked", () => {
    m.toPay = [{ item: { id: "john", title: "Mount John" } }];
    m.needs = { ...base(), paid: 0 };
    show();
    expect(screen.queryByRole("heading", { name: /What did you pay.*Done/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add what we paid for Mount John" }));
    expect(m.openSpend).toHaveBeenCalledWith({ itemId: "john", date: "2027-02-10" });
    fireEvent.click(screen.getByRole("button", { name: "Add another cost" }));
    expect(m.openSpend).toHaveBeenLastCalledWith({ date: "2027-02-10" });
    fireEvent.click(screen.getByRole("button", { name: "Nothing else today" }));
    expect(screen.getByRole("heading", { name: /What did you pay/ })).toContainElement(screen.getAllByLabelText("Done")[0]);
  });

  it("marks a stop Went or Skipped in one tap", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "We went to Mount John" }));
    expect(m.setOutcome).toHaveBeenCalledWith("2027-02-10~john", "done", expect.anything());
    fireEvent.click(screen.getByRole("button", { name: "We skipped Fish and chips" }));
    expect(m.setOutcome).toHaveBeenLastCalledWith("2027-02-10~chips", "skipped", expect.anything());
  });

  it("a marked stop offers Undo, and a Went stop gets its own photo button with its count", () => {
    const john = stop("2027-02-10~john", "Mount John", "done", "john");
    m.needs = { ...base(), markable: [john], unmarked: [], went: [john], photosFor: () => 2 };
    show();
    fireEvent.click(screen.getByRole("button", { name: "Undo for Mount John" }));
    expect(m.setOutcome).toHaveBeenCalledWith("2027-02-10~john", null, expect.anything());
    expect(screen.getByRole("button", { name: "Add photos of Mount John" })).toHaveAttribute("data-item", "john");
    expect(screen.getByText("2 photos added")).toBeInTheDocument();
  });

  it("every step can be skipped; 'Nothing else today' finishes the costs step", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "Nothing else today" }));
    expect(screen.getByRole("status")).toHaveTextContent("1 of 3 done");
    const skips = screen.getAllByRole("button", { name: "Skip this step" });
    expect(skips).toHaveLength(2);
    fireEvent.click(skips[0]);
    fireEvent.click(screen.getByRole("button", { name: "Skip this step" }));
    expect(screen.getByRole("heading", { name: "All wrapped up" })).toBeInTheDocument();
    expect(m.setDay).toHaveBeenCalledWith("2027-02-10", "done");
  });

  it("with nothing left but the costs, saying 'Nothing else today' wraps the day up", () => {
    m.needs = { ...base(), markable: [], unmarked: [], paid: 0, photos: 3 };
    show();
    fireEvent.click(screen.getByRole("button", { name: "Nothing else today" }));
    expect(screen.getByTestId("wrap-up-done")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to Home" })).toHaveAttribute("href", "/");
  });

  it("'Skip tonight' puts the day off", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "Skip tonight" }));
    expect(m.setDay).toHaveBeenCalledWith("2027-02-10", "dismissed");
  });

  it("an earlier trip day by date, and a day that isn't a trip day says so", () => {
    show("/wrap-up?date=2027-02-09");
    expect(screen.getByRole("status")).toHaveTextContent("0 of 3 done");
    m.needs = { ...base(), isTripDay: false };
    vi.setSystemTime(new Date("2027-02-18T11:00:00Z"));
    show();
    expect(screen.getByText(/nothing to wrap up on this day/i)).toBeInTheDocument();
  });
});

describe("where a day is changed on the day itself", () => {
  it("Didn't go asks what happened; somewhere else and a name store both marks in one change with one Undo", () => {
    m.inPlace = true;
    show();
    fireEvent.click(screen.getByRole("button", { name: "We didn't go to Mount John" }));
    expect(m.setOutcome).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "We went somewhere else" }));
    fireEvent.change(screen.getByLabelText("Name of the place"), { target: { value: "The old mill" } });
    fireEvent.click(screen.getByRole("button", { name: "Add it to the day" }));
    const [kind, args] = m.write.mock.calls[0];
    expect(kind).toBe(dayChangeWrite);
    const added = `2027-02-10~${args.edits![0].id}`;
    expect(args.marks).toEqual([{ stop_key: "2027-02-10~john", outcome: "skipped" }, { stop_key: added, outcome: "done" }]);
    expect(dayChangeWrite.def.inverse!(args, { stop_outcomes: [] } as never, { user: "Alex" } as never)).toMatchObject({ args: { undo: [args.edits![0].id], marks: [{ stop_key: "2027-02-10~john", outcome: null }, { stop_key: added, outcome: null }] } });
  });
});
