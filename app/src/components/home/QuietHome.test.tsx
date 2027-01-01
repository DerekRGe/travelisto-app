// @vitest-environment jsdom
/**
 * Home before the trip in fewer boxes (roadmap R.10, the `quiet-home` switch): the to-dos are a plain list of three with the way to the
 * rest, and Ideas and Forward a booking are one strip with no card round either. With the switch off, Home is as it was.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LeftRow } from "@/lib/before-trip";
import type { TriageStatus } from "@/shared/api";
import type { ContentMock, ContentResult, PeopleData, PeopleMock } from "@/test/typed-mocks";

const s = vi.hoisted(() => ({ people: {} as PeopleData, rows: [] as LeftRow[] }));
vi.mock("@/lib/people", () => ({ useOptionalPeople: () => s.people, usePeople: () => s.people } satisfies PeopleMock));
vi.mock("@/lib/content", async (orig) => ({ ...(await orig<typeof import("@/lib/content")>()), useContent: () => ({ data: undefined, status: "ready", reload: () => {} } satisfies ContentResult) } satisfies ContentMock));
vi.mock("@/lib/before-trip", async (orig) => ({ ...(await orig<typeof import("@/lib/before-trip")>()), useBeforeTrip: () => ({ rows: s.rows, toBook: [], ready: true }) }));
vi.mock("@/components/prepare/usePrep", () => ({ usePrep: () => ({ tasks: [], myTasks: [], isDone: () => false, loaded: true }) }));
vi.mock("./RouteHeroMap", () => ({ RouteHeroMap: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

import { AlsoOnThisTrip, HomePlanning, NeedsAction } from "./HomePlanning";
import { Masthead } from "./Masthead";
import { installFixtureSettings } from "../../test/trip-settings";

const ADDRESS = "trip@example.org";
const row = (n: number): LeftRow => ({ key: `k${n}`, kind: "task", id: `t${n}`, title: `Thing ${n}`, act: "do", late: 0, who: { kind: "me" }, action: "tick", href: "/prepare" }) as unknown as LeftRow;
const as = (quiet: boolean, triage: Partial<TriageStatus> | null = { bookings_email: ADDRESS, files_enabled: true }) => {
  s.people = {
    isTraveler: true, isFamily: false, readOnly: false, online: true, me: { admin: true },
    viewer: { id: "u-1", name: "Alex", admin: true, switches: { "quiet-home": quiet } },
    state: { backlog: [], bookings: [], ...(triage ? { triage: triage as TriageStatus } : {}) },
  } as unknown as PeopleData;
};
const show = (node: React.ReactNode) => render(<MemoryRouter>{node}</MemoryRouter>).container;
const strip = () => within(screen.getByRole("region", { name: "Quick actions" }));

beforeEach(() => {
  installFixtureSettings();
  s.rows = [1, 2, 3, 4, 5, 6].map(row);
  as(true);
});
afterEach(cleanup);

describe("Before we go on the quiet Home", () => {
  it("lists the first three with the way to all of them, and no card", () => {
    const html = show(<NeedsAction beforeTrip />);
    expect(screen.getAllByRole("listitem").map((li) => li.getAttribute("data-row"))).toEqual(["task", "task", "task", null]);
    expect(screen.getByRole("link", { name: "See all (6)" }).getAttribute("href")).toBe("/prepare");
    expect(html.querySelectorAll(".card")).toHaveLength(0);
  });

  it("is a card of five with the switch off", () => {
    as(false);
    const html = show(<NeedsAction beforeTrip />);
    expect(html.querySelectorAll("[data-row]")).toHaveLength(5);
    expect(html.querySelectorAll(".card")).toHaveLength(1);
  });
});

describe("the look's pattern behind the top of Home", () => {
  // The pattern is laid behind what shares its box: a card outside that box pushed it down and was drawn over by it.
  it.each([["before the trip", () => <HomePlanning top={<p>A proposal waits</p>} />], ["in the final week and on a trip day", () => <Masthead top={<p>A proposal waits</p>}>Heading</Masthead>]])("holds the cards above the heading, %s", (_when, home) => {
    const band = show(home()).querySelector(".home-backdrop")?.parentElement;
    expect(band?.className).toContain("isolate");
    expect(band?.contains(screen.getByText("A proposal waits"))).toBe(true);
  });
});

describe("the strip under it", () => {
  it("reaches Ideas, with no card, and leaves Documents to the navigation", () => {
    const html = show(<AlsoOnThisTrip />);
    expect(strip().getByRole("link", { name: /^Ideas/ }).getAttribute("href")).toBe("/backlog");
    expect(html.textContent).not.toContain("Documents");
    expect(html.querySelectorAll(".card")).toHaveLength(0);
  });

  it("copies the booking address in one tap, without writing it out", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const html = show(<AlsoOnThisTrip />);
    expect(html.textContent).not.toContain(ADDRESS);
    fireEvent.click(strip().getByRole("button", { name: /^Forward a booking\s*Copy the address to send confirmations to$/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith(ADDRESS));
  });

  it("says the booking is added by hand where the host runs no assistant", () => {
    as(true, { bookings_email: ADDRESS, files_enabled: true, by_hand: true });
    show(<AlsoOnThisTrip />);
    expect(strip().getByRole("button", { name: /^Forward a booking\s*Copy the address, send the confirmation there, then add the booking in Bookings$/ })).toBeTruthy();
  });

  it("says nothing about email where the trip has no address, or nobody reads it and its files are not kept", () => {
    as(true, { bookings_email: null });
    expect(show(<AlsoOnThisTrip />).textContent).not.toContain("Forward a booking");
    cleanup();
    as(true, { bookings_email: ADDRESS, files_enabled: false, by_hand: true });
    expect(show(<AlsoOnThisTrip />).textContent).not.toContain("Forward a booking");
  });

  it("points to Bookings for the address before the Worker has answered", () => {
    as(true, null);
    show(<AlsoOnThisTrip />);
    expect(strip().getByRole("link", { name: /^Forward a booking/ }).getAttribute("href")).toBe("/bookings");
  });
});

it("puts the trip's own word for Home before its name, not the one for after the trip", () => {
  installFixtureSettings({ localScript: { lang: "ja", driverPhrase: "x", pageWords: { home: "旅先", "home-after": "ただいま" } } });
  Object.assign(s.people.viewer!, { switches: { "page-words": true } });
  show(<HomePlanning />);
  expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(/^旅先\S/);
  expect(screen.queryByText("ただいま")).toBeNull();
});
