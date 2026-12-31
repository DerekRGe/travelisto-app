// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { planDay } from "@/shared/stop-edits";
import type { StopOutcomeState } from "@/shared/stops";
import type { IndexedItem } from "@/lib/items";
import type { Day } from "@/shared/schema";

const TODAY = "2027-02-11";
const people = vi.hoisted(() => ({ value: {} as PeopleData }));
const phase = vi.hoisted(() => ({ mode: "trip" as string }));
vi.mock("@/lib/people", () => ({ usePeople: () => people.value, useOptionalPeople: () => people.value } satisfies PeopleMock));
// 11:00 on the trip's clock on the day: Went on a stop around now also tells family (./went.ts).
vi.mock("@/lib/clock", async (orig) => ({ ...(await orig<typeof import("@/lib/clock")>()), useToday: () => "2027-02-11", useNow: () => Date.parse("2027-02-10T22:00:00Z") }));
vi.mock("@/lib/phase", async (orig) => ({ ...(await orig<typeof import("@/lib/phase")>()), usePhase: () => ({ mode: phase.mode }) }));
vi.mock("@/lib/trip", () => ({ useTripDays: () => [] }));
vi.mock("@/lib/items", async (orig) => ({ ...(await orig<typeof import("@/lib/items")>()), useItemIndex: () => new Map(), useCities: () => [] } satisfies ItemsMock));
vi.mock("@/components/family/ItemPosts", () => ({ ItemPosts: () => <section aria-label="Journal posts" /> }));
vi.mock("@/components/collab/SuggestChange", () => ({ SuggestChangeButton: () => <button type="button">Swap</button> }));
vi.mock("@/components/journal/PhotoButton", () => ({ PhotoButton: () => <button type="button">Photo</button> }));
vi.mock("@/components/family/CheckInButton", () => ({ CheckInButton: () => null }));

import { wentCheckInWrite } from "@/lib/people-writes";
import { StopSheet, StopTimeline, type StopView } from "./Timeline";
import { FAR_EAST_ZONE, inFarEastZone, installFixtureSettings } from "../../test/trip-settings";
import type { ItemsMock, PeopleData, PeopleMock } from "@/test/typed-mocks";

inFarEastZone();

type Stop = Day["stops"][number];
const temple: IndexedItem = { id: "x-temple", kind: "experience", name_en: "Temple of Heaven", name_local: "\u5929\u575b", lat: 39.88, lng: 116.41, href: "/experiences#x-temple", item: { id: "x-temple", address_local: "\u5317\u4eac\u5e02\u4e1c\u57ce\u533a\u5929\u575b\u4e1c\u91cc\u75321\u53f7", notes: "A huge park." } as never };
const stops: Stop[] = [
  { time: "09:00", title: "Temple of Heaven", kind: "sight", ref: "x-temple" },
  { time: "12:00", title: "Lunch", kind: "meal" },
];
const views = (outcomes: Record<string, StopOutcomeState> = {}, date = TODAY): StopView[] =>
  planDay<Stop>(date, (d) => (d === date ? stops : []), { outcomes: new Map(Object.entries(outcomes)) }, { ghosts: true }).stops.map((p) => ({
    key: p.key,
    plan: p,
    stop: p.stop,
    name: p.stop.title,
    outcome: p.outcome,
    ref: p.stop.ref ? temple : undefined,
  }));
const setStopOutcome = vi.fn();
const write = vi.fn();

beforeEach(() => {
  phase.mode = "trip";
  setStopOutcome.mockReset().mockResolvedValue(undefined);
  write.mockReset().mockResolvedValue({ queued: false });
  people.value = { isTraveler: true, readOnly: false, myName: "Casey", setStopOutcome, write, stopEdits: [], commentsFor: () => [], bookingsFor: () => [], state: { checkins: [] }, me: {} };
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.setAttribute("open", ""); } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute("open"); } });
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

const timeline = (v: StopView[], marks?: { now?: string; next?: string }) =>
  render(
    <MemoryRouter>
      <StopTimeline stops={v} onOpen={() => {}} quickMark marks={marks} />
    </MemoryRouter>,
  );

describe("Went keeps the card's colour (switch `clear-pages`)", () => {
  const on = () => { people.value = { ...people.value, viewer: { switches: { "clear-pages": true } } } as PeopleData; };
  const stamp = () => document.querySelector("[data-went-stamp]");

  it("puts a stamp on the picture instead of fading the stop, still when it was marked earlier", () => {
    on();
    timeline(views({ [`${TODAY}~n1`]: "done" }));
    expect(stamp()).toHaveTextContent("Went");
    expect(stamp()?.getAttribute("data-went-stamp")).toBe("");
    expect(document.querySelector(".opacity-60")).toBeNull();
    expect(screen.getAllByText("Went")).toHaveLength(1);
  });

  it("the stamp lands when this tap marked it", () => {
    on();
    const { rerender } = timeline(views());
    fireEvent.click(screen.getByRole("button", { name: "We went to Lunch" }));
    rerender(<MemoryRouter><StopTimeline stops={views({ [`${TODAY}~n1`]: "done" })} onOpen={() => {}} quickMark /></MemoryRouter>);
    expect(stamp()?.getAttribute("data-went-stamp")).toBe("lands");
  });

  it("off, the stop steps back as before, with no stamp", () => {
    timeline(views({ [`${TODAY}~n1`]: "done" }));
    expect(stamp()).toBeNull();
    expect(document.querySelector(".opacity-60")).not.toBeNull();
  });
});

describe("a stop still to book, once the trip has started", () => {
  const chip = (day: string, booking: StopView["booking"]) => {
    people.value = { ...people.value, viewer: { switches: { "clear-pages": true } } } as PeopleData;
    timeline(views({}, day).map((v) => ({ ...v, booking })));
  };
  it("says so with no date that has gone, and nothing on a day that is over", () => {
    chip(TODAY, { state: "open", book_by: "2027-01-08" });
    expect(screen.getAllByText("Not booked yet")).toHaveLength(2);
    expect(screen.queryByText(/Book by/)).toBeNull();
    cleanup();
    chip("2027-02-10", { state: "open", book_by: "2027-01-08" });
    expect(screen.queryByText("Not booked yet")).toBeNull();
  });
  it("names the day booking opens only while it is ahead", () => {
    chip(TODAY, { state: "open", booking_opens: "2027-01-08" });
    expect(screen.getAllByText("Not booked yet")).toHaveLength(2);
    expect(screen.queryByText(/Opens/)).toBeNull();
    cleanup();
    chip(TODAY, { state: "open", booking_opens: "2027-02-20" });
    expect(screen.getAllByText(/Opens/)).toHaveLength(2);
  });
  it("the stop's own sheet says the same as its card", () => {
    const open = (day: string, outcome?: "done") => {
      people.value = { ...people.value, viewer: { switches: { "clear-pages": true } } } as PeopleData;
      const v = views({}, day).map((x) => ({ ...x, outcome, booking: { state: "open" as const, book_by: "2027-01-08" } }));
      render(<MemoryRouter><StopSheet views={v} index={0} onIndex={() => {}} date={day} today={TODAY} /></MemoryRouter>);
      expect(screen.queryByText(/Book by/)).toBeNull();
    };
    open(TODAY);
    expect(screen.getByText("Not booked yet")).toBeTruthy();
    cleanup();
    open(TODAY, "done");
    expect(screen.queryByText("Not booked yet")).toBeNull();
    cleanup();
    open("2027-02-10");
    expect(screen.queryByText("Not booked yet")).toBeNull();
  });
});

describe("Went on the card", () => {
  it("an optional stop marked Went shows Went and a pressed tick, like any other stop", () => {
    // DayPage keeps an optional stop's mark on `detour`, not `outcome`.
    const v = views({ [`${TODAY}~n1`]: "done" }).map((x) => (x.key === `${TODAY}~n1` ? { ...x, outcome: undefined, detour: { key: x.key!, outcome: "done" as const } } : x));
    timeline(v);
    const check = screen.getByRole("button", { name: "Went to Lunch. Tap to undo" });
    expect(check).toHaveAttribute("aria-pressed", "true");
    expect(check.closest("li")).toHaveTextContent(/Went/);
    fireEvent.click(check);
    expect(setStopOutcome).toHaveBeenLastCalledWith(`${TODAY}~n1`, null, expect.anything());
  });

  it("one tap marks a stop Went (and tells family) through the write queue; a second tap takes it back", () => {
    const { rerender } = timeline(views());
    fireEvent.click(screen.getByRole("button", { name: "We went to Lunch" }));
    expect(write).toHaveBeenCalledWith(wentCheckInWrite, { stop_key: `${TODAY}~n1`, checkin: expect.objectContaining({ date: TODAY, stop_key: `${TODAY}~n1`, note: null }) }, { toast: "Marked as went. Family can see you're there." });
    expect(setStopOutcome).not.toHaveBeenCalled();
    rerender(
      <MemoryRouter>
        <StopTimeline stops={views({ [`${TODAY}~n1`]: "done" })} onOpen={() => {}} quickMark />
      </MemoryRouter>,
    );
    const check = screen.getByRole("button", { name: "Went to Lunch. Tap to undo" });
    expect(check).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(check);
    expect(setStopOutcome).toHaveBeenLastCalledWith(`${TODAY}~n1`, null, expect.anything());
  });

  it("Went on a stop that already has a check-in, or on a past day, only marks it", () => {
    people.value = { ...people.value, state: { checkins: [{ id: "ci_1", date: TODAY, stop_key: `${TODAY}~n1`, user: "Blair", at: "", note: null, travelers: ["Blair"] }] } };
    timeline(views());
    fireEvent.click(screen.getByRole("button", { name: "We went to Lunch" }));
    expect(setStopOutcome).toHaveBeenCalledWith(`${TODAY}~n1`, "done", expect.objectContaining({ toast: "Marked as went." }));
    cleanup();
    timeline(views({}, "2027-02-10"));
    fireEvent.click(screen.getByRole("button", { name: "We went to Lunch" }));
    expect(setStopOutcome).toHaveBeenLastCalledWith("2027-02-10~n1", "done", expect.anything());
    expect(write).not.toHaveBeenCalled();
  });

  it("the card has only the Went check; Skip is in the sheet's Change… menu", () => {
    timeline(views());
    expect(screen.queryByRole("button", { name: /^More for/ })).toBeNull();
    cleanup();
    sheet();
    fireEvent.click(screen.getByRole("button", { name: "Change Temple of Heaven" }));
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Skip" }));
    expect(setStopOutcome).toHaveBeenCalledWith(`${TODAY}~x-temple`, "skipped", expect.anything());
  });

  it("shows no checks to family or in a preview", () => {
    people.value = { ...people.value, isTraveler: false, readOnly: true };
    timeline(views());
    expect(screen.queryByRole("button", { name: /We went to/ })).toBeNull();
  });

  it("marks now and next with words, not colour alone", () => {
    timeline(views(), { now: `${TODAY}~x-temple`, next: `${TODAY}~n1` });
    const [first, second] = screen.getAllByRole("listitem");
    expect(first).toHaveTextContent(/^1Now ·09:00/);
    expect(second).toHaveTextContent(/^2Next ·12:00/);
  });
});

/** The sheet's sections in document order, by a landmark text in each. */
const order = (...labels: RegExp[]) => {
  const dialog = screen.getByRole("dialog");
  const nodes = labels.map((l) => within(dialog).getAllByText(l)[0]);
  return nodes.every((n, i) => i === 0 || nodes[i - 1].compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING);
};
const sheet = (date = TODAY) =>
  render(
    <MemoryRouter>
      <StopSheet views={views({}, date)} index={0} onIndex={() => {}} date={date} today={TODAY} />
    </MemoryRouter>,
  );

describe("the stop sheet", () => {
  it("on the trip: local-script card, time, the four actions, Change…, then comments and the place's background folded away", () => {
    sheet();
    expect(document.querySelector("[data-layout]")).toHaveAttribute("data-layout", "trip");
    expect(order(/^\u5929\u575b$/, /^09:00$/, /^Directions$/, /^Went$/, /^Paid$/, /^Photo$/, /Change…/, /^Comments$/, /^About this place$/)).toBe(true);
    // Four tiles and one Change…: no "We're here", Skip, Drop or Comments buttons in the action area.
    for (const name of [/^We're here/, /^Skip/, /^Drop/]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.getByText("Comments").closest("details")).not.toHaveAttribute("open");
    const about = screen.getByText("About this place").closest("details");
    expect(about).not.toHaveAttribute("open");
    expect(screen.queryByText("A huge park.")).toBeNull();
  });

  it("while planning, a later day keeps the planning order: the place, decide and discuss first, local-script below", () => {
    phase.mode = "planning";
    // Past the last trip day nothing is editable straight away, so the sheet keeps the planning layout.
    sheet("2027-02-15");
    expect(document.querySelector("[data-layout]")).toHaveAttribute("data-layout", "planning");
    expect(order(/^Directions$/, /^A huge park\.$/, /^\u5929\u575b$/)).toBe(true);
    expect(screen.queryByText("About this place")).toBeNull();
  });

  it("the address block is headed by what fits the trip: the local name with a local script, else Name and address", () => {
    installFixtureSettings({ timeZone: FAR_EAST_ZONE, localScript: { lang: "zh", driverPhrase: "x" } });
    sheet();
    expect(screen.getByRole("heading", { name: "Show the local name" })).toBeInTheDocument();
    cleanup();
    installFixtureSettings({ timeZone: FAR_EAST_ZONE, localScript: null });
    sheet();
    expect(screen.getByRole("heading", { name: "Name and address" })).toBeInTheDocument();
    expect(screen.queryByText("Show the local name")).toBeNull();
  });

  it("today's stop uses the trip layout even before the trip mode starts", () => {
    phase.mode = "final-week";
    sheet(TODAY);
    expect(document.querySelector("[data-layout]")).toHaveAttribute("data-layout", "trip");
  });
});

describe("Went and Skip on an optional stop (roadmap D.8, S-F17)", () => {
  const optional = () => views().map((x) => (x.key === `${TODAY}~n1` ? { ...x, detour: { key: x.key! } } : x));
  const show = (quickMark: boolean) =>
    render(
      <MemoryRouter>
        <StopTimeline stops={optional()} onOpen={() => {}} quickMark={quickMark} />
      </MemoryRouter>,
    );

  it("are not offered on a day still to come", () => {
    show(false);
    expect(screen.queryByRole("button", { name: "We went to Lunch" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Skip Lunch" })).toBeNull();
  });

  it("are offered from the stop's own day", () => {
    show(true);
    expect(screen.getByRole("button", { name: "We went to Lunch" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Skip Lunch" })).toBeInTheDocument();
  });
});
