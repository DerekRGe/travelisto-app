// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ToBook } from "@/lib/before-trip";
import { CATALOGS } from "@/i18n";
import { tripSettings } from "@/shared/trip-settings";
import type { InboundEmail } from "@/shared/api";
import type { ContentMock, ContentResult, ItemsMock, PageResult, PeopleData, PeopleMock } from "@/test/typed-mocks";

const today = "2026-10-12";
const item = (id: string, name: string, city: string, status: "chosen" | "shortlisted", date: string): ToBook => ({
  entry: { id, kind: "restaurant", name_en: name, city, status, item: { date } } as unknown as ToBook["entry"],
  due: date,
  dueKind: "date",
  sortKey: date,
  maybe: status === "shortlisted",
});
const TODO: ToBook[] = [
  item("r1", "Peking Duck Place", "lisbon", "chosen", "2026-11-09"),
  item("r2", "Dumpling House", "faraway", "chosen", "2026-11-15"),
  item("m1", "Maybe Noodles", "lisbon", "shortlisted", "2026-11-10"),
];

let people: PeopleData;
const email = (id: string, subject: string, synced: boolean): InboundEmail => ({
  id,
  user: "Blair",
  subject,
  attachments: [],
  received_at: "2026-10-11T10:00:00Z",
  synced_at: synced ? "2026-10-11T11:00:00Z" : null,
  result: synced ? "Filed under the hotel" : null,
});
const setPeople = (over: { isFamily?: boolean; address?: string | null; emails?: InboundEmail[] } = {}) => {
  people = {
    isFamily: over.isFamily ?? false,
    isTraveler: !over.isFamily,
    readOnly: false,
    state: { bookings: [], triage: { bookings_email: over.address === undefined ? "bookings@trip.example" : over.address } },
    emails: over.emails ?? [],
    attachments: [],
    filesFor: () => [],
    itemOwners: new Map(),
    isMe: () => false,
    online: true,
  };
};

vi.mock("@/lib/people", async (orig) => ({ ...(await orig<typeof import("@/lib/people")>()), usePeople: () => people, useOptionalPeople: () => people } satisfies PeopleMock));
vi.mock("@/lib/content", () => ({
  useContent: () => ({ data: {}, status: "ready", reload: () => {}, private: { status: "ready" } } satisfies ContentResult),
  usePage: () => ({ page: undefined } satisfies PageResult),
} satisfies ContentMock));
vi.mock("@/components/FeatureScaffold", () => ({ FeatureScaffold: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock("@/components/BookingReportDialog", () => ({ BookingReportDialog: () => null }));
vi.mock("@/lib/trip", () => ({ useToday: () => today }));
let mode: "planning" | "trip" | "after" = "planning";
vi.mock("@/lib/phase", async (orig) => ({ ...(await orig<typeof import("@/lib/phase")>()), usePhase: () => ({ mode, end: "2026-11-21" }) }));
vi.mock("@/lib/items", async (orig) => ({ ...(await orig<typeof import("@/lib/items")>()), useCities: () => [] } satisfies ItemsMock));
vi.mock("@/components/collab/bookings", async (orig) => ({
  ...(await orig<typeof import("@/components/collab/bookings")>()),
  bookedRows: () => [],
}));
// The one list of what is left (lib/before-trip.ts): everyone's to book is TODO, and nothing is mine.
vi.mock("@/lib/before-trip", async (orig) => ({
  ...(await orig<typeof import("@/lib/before-trip")>()),
  useBeforeTrip: () => ({ rows: [], toBook: TODO, ready: true }),
}));

const { default: BookingsPage } = await import("./BookingsPage");

function Where() {
  return <output data-testid="search">{useLocation().search}</output>;
}
const renderAt = (url = "/bookings") =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <BookingsPage />
      <Where />
    </MemoryRouter>,
  );
const tabs = () => within(screen.getByRole("group", { name: "Bookings" }));

beforeEach(() => {
  localStorage.clear();
  setPeople();
  mode = "planning";
});

describe("Bookings: forward strip", () => {
  it("sits at the top, above the tabs, with a Copy button", () => {
    renderAt();
    const strip = screen.getByRole("region", { name: "Forward a confirmation" });
    expect(strip).toHaveTextContent("bookings@trip.example");
    expect(within(strip).getByRole("button", { name: "Copy the address" })).toBeInTheDocument();
    // Document order: strip before the tabs.
    expect(strip.compareDocumentPosition(screen.getByRole("group", { name: "Bookings" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("is hidden for family members, and so is the Emails tab", () => {
    setPeople({ isFamily: true, emails: [email("e1", "Hotel booking", false)] });
    renderAt("/bookings?tab=emails");
    expect(screen.queryByRole("region", { name: "Forward a confirmation" })).toBeNull();
    expect(tabs().queryByRole("button", { name: /Emails/ })).toBeNull();
    expect(tabs().getByRole("button", { name: /To book/ })).toHaveAttribute("aria-pressed", "true");
  });

  it("is hidden when no address is set up", () => {
    setPeople({ address: null });
    renderAt();
    expect(screen.queryByRole("region", { name: "Forward a confirmation" })).toBeNull();
    expect(tabs().queryByRole("button", { name: /Emails/ })).toBeNull();
  });

  it("says how many emails are being added and opens the Emails tab", () => {
    setPeople({ emails: [email("e1", "Hotel booking", false), email("e2", "Train tickets", true)] });
    renderAt();
    fireEvent.click(screen.getByRole("button", { name: /1 email being added/ }));
    expect(screen.getByTestId("search")).toHaveTextContent("?tab=emails");
    expect(tabs().getByRole("button", { name: /Emails/ })).toHaveAttribute("aria-pressed", "true");
  });
});

describe("Bookings: Emails tab", () => {
  it("?tab=emails lists emails being added first, then the filed ones; the count is the pending ones", () => {
    setPeople({ emails: [email("e2", "Train tickets", true), email("e1", "Hotel booking", false), email("e3", "Show tickets", false)] });
    renderAt("/bookings?tab=emails");
    expect(tabs().getByRole("button", { name: /Emails/ })).toHaveTextContent("2");
    const rows = within(screen.getByRole("list", { name: "Forwarded emails" })).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual([expect.stringContaining("Hotel booking"), expect.stringContaining("Show tickets"), expect.stringContaining("Train tickets")]);
    expect(screen.queryByText("Peking Duck Place")).toBeNull();
  });

  it("counts all emails once none are pending", () => {
    setPeople({ emails: [email("e2", "Train tickets", true)] });
    renderAt("/bookings?tab=emails");
    expect(tabs().getByRole("button", { name: /Emails/ })).toHaveTextContent("1");
    expect(screen.queryByRole("button", { name: /being added/ })).toBeNull();
  });

  it("shows how to forward when nothing has arrived", () => {
    renderAt("/bookings?tab=emails");
    expect(screen.getByText("No forwarded emails yet")).toBeInTheDocument();
    expect(screen.getByText(/Forward the confirmation email to bookings@trip.example and it's added/)).toBeInTheDocument();
  });
});

describe("Bookings: maybes", () => {
  it("are hidden by default and don't count in To book", () => {
    renderAt();
    expect(tabs().getByRole("button", { name: /To book/ })).toHaveTextContent("2");
    expect(screen.queryByText("Maybe Noodles")).toBeNull();
    expect(screen.getByRole("button", { name: /^Maybes ?1$/ })).toHaveAttribute("aria-pressed", "false");
  });

  it("join their city after its chosen rows when shown, with a Maybe label, and the choice is remembered", () => {
    const { unmount } = renderAt();
    fireEvent.click(screen.getByRole("button", { name: /^Maybes ?1$/ }));
    expect(screen.getByRole("button", { name: /^Maybes ?1$/ })).toHaveAttribute("aria-pressed", "true");
    const lisbon = screen.getByRole("heading", { name: /Lisbon/ }).closest("section")!;
    const names = within(lisbon).getAllByRole("button").filter((b) => b.hasAttribute("aria-haspopup")).map((b) => b.textContent);
    expect(names[0]).toContain("Peking Duck Place");
    expect(names[1]).toContain("Maybe Noodles");
    expect(names[1]).toContain("Maybe: Shortlisted, not chosen yet");
    // the group count and the tab count still only count chosen rows
    expect(lisbon.querySelector("h2")).toHaveTextContent("· 1");
    expect(tabs().getByRole("button", { name: /To book/ })).toHaveTextContent("2");
    unmount();
    renderAt();
    expect(screen.getByText("Maybe Noodles")).toBeInTheDocument();
  });

  it("the toggle isn't there on the other tabs", () => {
    renderAt("/bookings?tab=booked");
    expect(screen.queryByRole("button", { name: /Maybes/ })).toBeNull();
  });
});

describe("Bookings: the tab it opens on", () => {
  it("To book while planning, Booked once the trip is under way", () => {
    renderAt();
    expect(tabs().getByRole("button", { name: /To book/ })).toHaveAttribute("aria-pressed", "true");
  });
  for (const m of ["trip", "after"] as const)
    it(`Booked ${m === "trip" ? "on" : "after"} the trip, and To book is still one tap away`, () => {
      mode = m;
      renderAt();
      expect(tabs().getByRole("button", { name: /Booked/ })).toHaveAttribute("aria-pressed", "true");
      fireEvent.click(tabs().getByRole("button", { name: /To book/ }));
      expect(screen.getByTestId("search")).toHaveTextContent("?tab=tobook");
    });
});

/** The real calendar's marked days. */
const marks = () => {
  const days = [...document.querySelectorAll<HTMLButtonElement>("[data-date]")];
  expect(days.length).toBeGreaterThan(0);
  return days.filter((d) => !d.getAttribute("aria-label")!.endsWith(CATALOGS.en.itinerary.calendar.nothingDue)).map((d) => d.dataset.date);
};

describe("Bookings on the trip, where pages do not nag (switch `clear-pages`)", () => {
  it("the calendar view still lists a booking whose book-by date has gone; one whose own day has gone is folded away", () => {
    mode = "trip";
    setPeople();
    people = { ...people, viewer: { switches: { "clear-pages": true } } } as PeopleData;
    const outing = { ...item("x1", "Boat trip", "lisbon", "chosen", "2026-10-14"), due: "2026-10-11", dueKind: "deadline" as const };
    const gone = item("r9", "Last night's table", "lisbon", "chosen", "2026-10-11");
    TODO.push(outing, gone);
    try {
      localStorage.setItem(Object.keys(localStorage).find((k) => k.endsWith("bookings-view2")) ?? `${tripSettings().storagePrefix}:bookings-view2`, "calendar");
      renderAt("/bookings?tab=tobook");
      // No day of the calendar is marked for it: that would be its book-by date, pulled forward to today.
      expect(marks()).toEqual([]);
      expect(screen.getByRole("button", { name: "I booked this: Boat trip" })).toBeEnabled();
      expect(screen.queryByText("Last night's table")).toBeNull();
      expect(screen.getByText("Their day has passed")).toBeInTheDocument();
      expect(document.body.textContent).not.toMatch(/late|Book by/);
    } finally {
      TODO.splice(-2);
      localStorage.clear();
    }
  });

  it("a booking that opens later says so on its row and in its sheet, which adds the day it is for", () => {
    mode = "trip";
    setPeople();
    people = { ...people, viewer: { switches: { "clear-pages": true } } } as PeopleData;
    // jsdom has no modal dialogs and does not scroll.
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
    };
    Element.prototype.scrollTo ??= () => {};
    TODO.push({ ...item("x2", "River cruise", "lisbon", "chosen", "2026-10-18"), due: "2026-10-15", dueKind: "opens" as const });
    try {
      renderAt("/bookings?tab=tobook");
      const row = document.getElementById("tobook-x2")!;
      expect(row).toHaveTextContent("Not booked yet");
      expect(row).toHaveTextContent("Opens Thu 15 Oct");
      fireEvent.click(row);
      const sheet = screen.getByRole("dialog");
      expect(sheet).toHaveTextContent("Opens Thu 15 Oct");
      expect(sheet).toHaveTextContent("On Sun 18 Oct");
      cleanup();
      // With no other date, a hotel's row and sheet both say its check-in.
      TODO.push({ entry: { id: "h9", kind: "hotel", name_en: "Hill Lodge", city: "lisbon", status: "chosen", item: { check_in: "2026-10-17" } } as unknown as ToBook["entry"], due: "2026-10-17", dueKind: "date", sortKey: "2026-10-17", maybe: false });
      renderAt("/bookings?tab=tobook");
      const hotel = document.getElementById("tobook-h9")!;
      expect(hotel).toHaveTextContent("Check-in Sat 17 Oct");
      fireEvent.click(hotel);
      expect(screen.getByRole("dialog")).toHaveTextContent("Check-in Sat 17 Oct");
    } finally {
      TODO.splice(3);
    }
  });

  it.each(["2026-10-14", today])("the calendar marks both the day a booking opens (%s; the opening day itself included) and the day to book it by", (opens) => {
    mode = "trip";
    setPeople();
    people = { ...people, viewer: { switches: { "clear-pages": true } } } as PeopleData;
    const trip = item("x3", "River cruise", "lisbon", "chosen", "2026-10-18");
    TODO.push({ ...trip, entry: { ...trip.entry, item: { date: "2026-10-18", booking_opens: opens, book_by: "2026-10-16" } } as unknown as ToBook["entry"], due: "2026-10-16", dueKind: "deadline" });
    try {
      localStorage.setItem(`${tripSettings().storagePrefix}:bookings-view2`, "calendar");
      renderAt("/bookings?tab=tobook");
      expect(marks()).toEqual([opens, "2026-10-16"]);
      // Each of the two days lists the booking itself.
      for (const day of [opens, "2026-10-16"]) {
        fireEvent.click(document.querySelector(`[data-date="${day}"]`)!);
        expect(screen.getByRole("button", { name: "I booked this: River cruise" })).toBeEnabled();
      }
      fireEvent.click(document.querySelector('[data-date="2026-10-15"]')!);
      expect(screen.queryByRole("button", { name: "I booked this: River cruise" })).toBeNull();
    } finally {
      TODO.pop();
      localStorage.clear();
    }
  });
});
