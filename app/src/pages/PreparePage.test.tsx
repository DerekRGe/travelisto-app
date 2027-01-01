// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LeftRow } from "@/lib/before-trip";
import type { PrepTask } from "@/shared/schema";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const s = vi.hoisted(() => ({ rows: [] as unknown[], traveler: true, extra: [] as unknown[], mode: "planning" }));
const task = (id: string, who = "all"): PrepTask => ({ id, topic: "entry", status: "active", title: id, who, steps: [], aliases: [], items: [] }) as unknown as PrepTask;
const TASKS = Array.from({ length: 8 }, (_, i) => task(`t${i}`));

vi.mock("@/components/prepare/usePrep", async (orig) => ({
  ...(await orig<typeof import("@/components/prepare/usePrep")>()),
  usePrep: () => ({
    loaded: true,
    status: "ready",
    reload: () => {},
    me: "Alex",
    today: "2026-10-01",
    tasks: [...TASKS, ...(s.extra as PrepTask[])],
    allTasks: [...TASKS, ...(s.extra as PrepTask[])],
    myTasks: [...TASKS, ...(s.extra as PrepTask[])],
    tips: [],
    guides: [{ topic: "entry", slug: "prepare/entry", tasks: [] }],
    travelers: ["Alex", "Blair"],
    isDone: (_x: PrepTask, who?: string) => who === "Blair" && _x.id < "t2",
    needs: () => true,
    people: { isTraveler: s.traveler, readOnly: false, online: true, me: { name: "Alex" }, prepOverrides: [], isTicked: () => undefined },
  }),
}));
vi.mock("@/lib/before-trip", async (orig) => ({ ...(await orig<typeof import("@/lib/before-trip")>()), useBeforeTrip: () => ({ rows: s.rows, toBook: [], ready: true }) }));
vi.mock("@/lib/people", () => ({ useOptionalPeople: () => (s.mode === "trip" ? ({ viewer: { switches: { "clear-pages": true } } } as unknown as PeopleData) : null), usePeople: () => ({ isTraveler: s.traveler, readOnly: false, online: true, me: { name: "Alex" } } satisfies PeopleData) } satisfies PeopleMock));
vi.mock("@/lib/phase", async (orig) => ({ ...(await orig<typeof import("@/lib/phase")>()), usePhase: () => ({ mode: s.mode }) }));
vi.mock("@/lib/offline", async (original) => ({ ...(await original<typeof import("@/lib/offline")>()), offlineSupported: () => false, lastSaved: () => null }));
vi.mock("@/components/prepare/AddTask", () => ({ AddTaskButton: () => null }));
vi.mock("@/components/BookingReportDialog", () => ({ BookingReportDialog: () => null }));

const { default: PreparePage } = await import("./PreparePage");

const show = () =>
  render(
    <MemoryRouter>
      <PreparePage />
    </MemoryRouter>,
  );

beforeEach(() => {
  s.rows = [];
  s.traveler = true;
  s.extra = [];
  s.mode = "planning";
});
afterEach(cleanup);

describe("Prepare: Before we go (roadmap D.8)", () => {
  it("lists every row of the one list, with its date and its one action, and counts it against the first day", () => {
    s.rows = [
      { key: "task:t0", kind: "task", id: "t0", title: "Check your visa", act: "due", date: "2026-10-20", late: 0, who: { kind: "me" }, action: "done", href: "/prepare/tasks" },
      { key: "booking:h1", kind: "booking", id: "h1", title: "Harbour Hotel", act: "bookBefore", date: "2026-11-08", late: 0, who: { kind: "nobody" }, action: "booked", href: "/bookings?open=h1" },
    ] satisfies LeftRow[];
    show();
    const section = screen.getByRole("region", { name: /^Before we go/ });
    expect(section).toHaveTextContent(/2 things left before/);
    const list = within(section).getByRole("list", { name: "Before we go" });
    expect(within(list).getByRole("checkbox", { name: "Done: Check your visa" })).toBeInTheDocument();
    expect(within(list).getByText("Due Tue 20 Oct")).toBeInTheDocument();
    expect(within(list).getByRole("button", { name: "I booked this: Harbour Hotel" })).toBeInTheDocument();
    expect(within(list).getByText("Nobody yet")).toBeInTheDocument();
  });

  it("with nothing left, says so in one sentence: no seal, no rings", () => {
    show();
    expect(screen.getByText("Nothing left to do before we go")).toBeInTheDocument();
  });

  it("each person's progress is words, never a ring, and reads right at zero (W-F25)", () => {
    show();
    const progress = screen.getByRole("list", { name: "Progress on tasks open so far" });
    expect(progress).toHaveTextContent("You: 0 of 8 done");
    expect(progress).toHaveTextContent("Blair: 2 of 8 done");
    expect(progress.querySelector("svg, circle, [role='img']")).toBeNull();
  });
});

describe("Prepare: the topic tiles agree with Before we go", () => {
  it("a task that names plan items is counted as those bookings, \"to book\", the rows the list shows: never as a task \"to do\"", () => {
    s.extra = [{ ...task("book-hotels"), topic: "bookings", items: ["h1", "h2"] }, { ...task("insurance"), topic: "bookings" }];
    s.rows = [
      { key: "booking:h1", kind: "booking", id: "h1", title: "Harbour Hotel", act: "bookBefore", date: "2026-11-08", late: 0, who: { kind: "nobody" }, action: "booked", href: "/bookings?open=h1" },
      { key: "booking:h2", kind: "booking", id: "h2", title: "Hill Lodge", act: "bookBefore", date: "2026-11-13", late: 0, who: { kind: "nobody" }, action: "booked", href: "/bookings?open=h2" },
    ] satisfies LeftRow[];
    show();
    const tile = screen.getByRole("link", { name: /^Bookings/ });
    expect(tile).toHaveTextContent("1 to do · 2 to book");
  });
});

describe("Prepare once the trip has started (switch `clear-pages`)", () => {
  it("a booking says when it opens and the day it is for, a hotel its check-in, and neither a book-by date", () => {
    s.mode = "trip";
    const row = { kind: "booking", late: 0, who: { kind: "nobody" }, action: "booked", href: "/bookings" } as const;
    s.rows = [
      { ...row, key: "booking:x1", id: "x1", title: "Boat trip", act: "bookBy", date: "2027-02-16", opensOn: "2027-02-14", forDate: { what: "day", date: "2027-02-18" } },
      { ...row, key: "booking:h1", id: "h1", title: "Harbour Hotel", act: "bookBefore", date: "2027-02-13", itsDay: "checkIn" },
    ] satisfies LeftRow[];
    show();
    for (const words of ["Opens Sun 14 Feb", "On Thu 18 Feb", "Check-in Sat 13 Feb"]) expect(screen.getByText(words)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Book by|Book before/);
  });
});
