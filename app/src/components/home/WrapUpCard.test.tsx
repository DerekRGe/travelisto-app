// @vitest-environment jsdom
/** The Home card for the evening wrap-up: shows once the last timed stop has started (or from 21:00 trip time) on a trip day, only when something is left. */
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  traveler: true,
  needs: { markable: [] as unknown[], unmarked: [{}, {}, {}], paid: 1, photos: 0, todo: true } as Record<string, unknown>,
  yesterday: { unmarked: [], paid: 0, photos: 2, todo: false } as Record<string, unknown>,
  states: {} as Record<string, string>,
}));
// No journey stops here: the written clocks stand (lib/stop-clock.ts is tested on its own).
vi.mock("@/lib/stop-clock", () => ({ useStopMinutes: () => undefined }));
vi.mock("@/lib/people", () => ({ usePeople: () => ({ isTraveler: m.traveler, canWrite: m.traveler } satisfies PeopleData) } satisfies PeopleMock));
vi.mock("@/lib/wrap-up", () => ({
  isTripDay: (d: string) => d >= "2027-02-09" && d <= "2027-02-14",
  useWrapUpDays: () => ({ stateOf: (d: string) => m.states[d], set: vi.fn() }),
  useWrapUpNeeds: (d: string) => (d === "2027-02-10" ? m.needs : m.yesterday),
}));

import { WrapUpCard } from "./WrapUpCard";
import { inFarEastZone } from "../../test/trip-settings";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

inFarEastZone();

// 2027-02-10 at HH:00 on the trip's clock is HH-13:00 UTC
const at = (hourLocal: number, day = "2027-02-10") => vi.setSystemTime(new Date(`${day}T00:00:00+13:00`).getTime() + hourLocal * 3_600_000);
const show = () => render(<MemoryRouter><WrapUpCard date="2027-02-10" /></MemoryRouter>);

const stop = (time: string | undefined, outcome?: string) => ({ key: `k${time}`, stop: { title: "x", time }, outcome });
const three = [stop("09:00"), stop(undefined), stop("17:30")];

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  m.traveler = true;
  m.states = {};
  m.needs = { markable: three, unmarked: three, paid: 1, photos: 0, todo: true };
  m.yesterday = { unmarked: [], paid: 0, photos: 2, todo: false };
});
afterEach(() => vi.useRealTimers());

describe("WrapUpCard", () => {
  it("shows nothing while the day's last timed stop is still to come", () => {
    at(17);
    const { container } = show();
    expect(container).toBeEmptyDOMElement();
  });

  it("once the last timed stop has started it says what is left and links to the wrap-up", () => {
    at(18);
    show();
    const link = screen.getByRole("link", { name: /wrap up today/i });
    expect(link).toHaveAttribute("href", "/wrap-up");
    expect(link).toHaveTextContent("3 stops to mark, costs to add, add photos");
  });

  it("shows nothing when there is nothing to do, once finished, or for someone who can't write", () => {
    at(19);
    m.needs = { markable: [stop("09:00", "done")], unmarked: [], paid: 0, photos: 1, todo: false };
    expect(show().container).toBeEmptyDOMElement();
    m.needs = { markable: [stop("09:00")], unmarked: [{}], paid: 0, photos: 0, todo: true };
    m.states = { "2027-02-10": "done" };
    expect(show().container).toBeEmptyDOMElement();
    m.states = { "2027-02-10": "dismissed" };
    expect(show().container).toBeEmptyDOMElement();
    m.states = {};
    m.traveler = false;
    expect(show().container).toBeEmptyDOMElement();
  });

  it("with a late stop still to come, waits for 21:00 and counts only the stops whose time has come", () => {
    m.needs = { markable: [stop("09:00"), stop("12:00", "done"), stop("22:30")], unmarked: [{}, {}], paid: 0, photos: 1, todo: true };
    at(20);
    expect(show().container).toBeEmptyDOMElement();
    at(21);
    expect(show().getByRole("link", { name: /wrap up today/i })).toHaveTextContent("1 stop to mark");
  });

  it("the morning after, offers yesterday once when it wasn't wrapped up", () => {
    at(9);
    m.yesterday = { unmarked: [{}], paid: 0, photos: 0, todo: true };
    const first = show();
    const link = screen.getByRole("link", { name: /finish yesterday/i });
    expect(link).toHaveAttribute("href", "/wrap-up?date=2027-02-09");
    first.unmount();
    expect(show().container).toBeEmptyDOMElement(); // offered already
  });

  it("does not offer yesterday when it was wrapped up", () => {
    at(9);
    m.yesterday = { unmarked: [{}], paid: 0, photos: 0, todo: true };
    m.states = { "2027-02-09": "done" };
    expect(show().container).toBeEmptyDOMElement();
  });
});
