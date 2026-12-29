// @vitest-environment jsdom
/**
 * A link the plan holds (components/PlanLink.tsx): a prep task's `link` and a day's stop's `link` can point at a trip document
 * (`/documents/<id>`, roadmap F.7), which opens in the app's reader, named by its title; another page of the app opens in the app; another
 * site in a new tab; anything else is not drawn. Then the same in the two places that hold one: a prep task's sheet and a stop's sheet.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { DayStop, type PrepTask } from "@/shared/schema";
import type { TripDocument } from "@/shared/trip-documents";

const s = vi.hoisted(() => ({
  documents: null as TripDocument[] | null,
  people: { isTraveler: true, isFamily: false, readOnly: false } as PeopleData,
}));
vi.mock("@/lib/people", () => ({ useOptionalPeople: () => s.people, usePeople: () => s.people } satisfies PeopleMock));
vi.mock("@/lib/documents", async (orig) => ({
  ...(await orig<typeof import("@/lib/documents")>()),
  useDocuments: () => ({ documents: s.documents, status: s.documents ? "ready" : "loading", reload: async () => {} }),
}));

import { PlanLink } from "./PlanLink";
import { TaskSheet } from "./prepare/TaskSheet";
import type { Prep } from "./prepare/usePrep";
import { StopSheet, type StopView } from "./itinerary/Timeline";
import { installFixtureSettings } from "../test/trip-settings";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const DOC: TripDocument = {
  id: "doc-1",
  languages: [
    { lang: "en", title: "Airport walk-through", file: { contentType: "application/pdf", size: 1000, version: 1, updatedAt: "2026-12-25T00:00:00.000Z", url: "/x" } },
    { lang: "es-MX", title: "Cómo pasar por el aeropuerto", file: null },
  ],
  audience: { kind: "travelers" },
  topic: null,
  position: 0,
  addedBy: "acc-1",
  createdAt: "2026-12-25T00:00:00.000Z",
  updatedAt: "2026-12-25T00:00:00.000Z",
};

const show = (href: string, label = "Open") =>
  render(
    <MemoryRouter>
      <PlanLink href={href} label={label} />
    </MemoryRouter>,
  );

beforeEach(() => {
  installFixtureSettings({ languages: ["en", "es-MX"] });
  s.documents = [DOC];
  s.people = { isTraveler: true, isFamily: false, readOnly: false };
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.setAttribute("open", ""); } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute("open"); } });
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

describe("a link the plan holds", () => {
  it("a trip document opens in the app's reader (not a new tab), named by its title in the reader's language", () => {
    show("/documents/doc-1");
    const a = screen.getByRole("link", { name: "Airport walk-through" });
    expect(a).toHaveAttribute("href", "/documents/doc-1");
    expect(a).not.toHaveAttribute("target");
  });

  it("before the list has loaded, or for a document this person cannot see, it is still the reader's address, under the plain label", () => {
    s.documents = null;
    show("/documents/doc-1");
    expect(screen.getByRole("link", { name: "Open" })).toHaveAttribute("href", "/documents/doc-1");
  });

  it("a document address with a malformed escape is drawn as the reader's address, not thrown on", () => {
    show("/documents/%E0%A4%A");
    expect(screen.getByRole("link", { name: "Open" })).toHaveAttribute("href", "/documents/%E0%A4%A");
  });
  it("is never offered to a follower", () => {
    s.people = { isTraveler: false, isFamily: true, readOnly: false };
    show("/documents/doc-1");
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("another page of the app opens in the app; another site in a new tab; anything else is not drawn", () => {
    show("/bookings", "Bookings");
    expect(screen.getByRole("link", { name: "Bookings" })).toHaveAttribute("href", "/bookings");
    expect(screen.getByRole("link", { name: "Bookings" })).not.toHaveAttribute("target");
    cleanup();
    show("https://example.com/visa");
    expect(screen.getByRole("link", { name: "Open" })).toHaveAttribute("target", "_blank");
    for (const bad of ["javascript:alert(1)", "//elsewhere.example/x", "/\\elsewhere.example"]) {
      cleanup();
      show(bad);
      expect(screen.queryByRole("link"), bad).toBeNull();
    }
  });
});

describe("where the plan holds one", () => {
  it("a day's stop accepts a document's address (or a page of the app, or an http link), and nothing else", () => {
    for (const link of ["/documents/doc-1", "/bookings", "https://example.com/x"]) expect(DayStop.safeParse({ title: "Airport", link }).success, link).toBe(true);
    for (const link of ["javascript:alert(1)", "//elsewhere.example", "documents/doc-1", "/documents/a b"]) expect(DayStop.safeParse({ title: "Airport", link }).success, link).toBe(false);
  });

  it("a stop's sheet opens its document in the reader", () => {
    const stop = { time: "07:00", title: "Airport", kind: "transport" as const, link: "/documents/doc-1" };
    const views: StopView[] = [{ key: "2027-02-09~airport", stop, name: "Airport" } as StopView];
    s.people = { isTraveler: true, isFamily: false, readOnly: false, myName: "Alex", stopEdits: [], commentsFor: () => [], bookingsFor: () => [], state: { checkins: [] }, me: {}, write: vi.fn(), setStopOutcome: vi.fn() };
    render(
      <MemoryRouter>
        <StopSheet views={views} index={0} onIndex={() => {}} date="2027-02-09" today="2026-12-25" />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: "Airport walk-through" })).toHaveAttribute("href", "/documents/doc-1");
  });

  it("a prep task's sheet opens its document in the reader", () => {
    const task = { id: "airport", topic: "around", status: "active", title: "Read the airport walk-through", who: "all", why: "So the morning goes smoothly", steps: ["Read it"], minutes: 5, link: "/documents/doc-1", aliases: [], items: [] } as unknown as PrepTask;
    const prep = {
      me: undefined,
      today: "2026-12-25",
      people: { readOnly: false, prepOverrides: [], prepCustom: [] },
      travelers: [],
      isPlanTask: () => false,
      isDone: () => false,
      finishedBy: () => [],
      isBooked: () => false,
      itemsOf: () => [],
      overrideOf: () => ({}),
      needs: () => false,
      addedBy: () => undefined,
      skippedForMe: () => false,
    } as unknown as Prep;
    // jsdom has no scrolling: the sheet scrolls to its top when it opens.
    Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value() {} });
    onTestFinished(() => {
      Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
    });
    render(
      <MemoryRouter>
        <TaskSheet task={task} prep={prep} open onClose={() => {}} onTick={() => {}} />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: "Airport walk-through" })).toHaveAttribute("href", "/documents/doc-1");
  });
});
