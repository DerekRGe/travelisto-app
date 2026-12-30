// @vitest-environment jsdom
/**
 * Roadmap O.10g: work that waits for the routine says so, in words, once it has waited long enough, and says what a person can do by
 * hand. One test per state: a booking, a cancelled booking, a forwarded email, a new trip with no outline, the sites to search.
 * (An idea is in collab/BacklogSheet.test.tsx and a passed proposal in collab/ApprovalCard.test.tsx.)
 */
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { profile } from "@/i18n/en/profile";
import type { BookingReport, InboundEmail } from "@/shared/api";
import { BookingWaits } from "./bookings/BookingWaits";
import { ForwardedEmailList } from "./collab/ForwardedEmails";
import { FirstStep } from "./planedit/FirstStep";
import { SourcesField } from "./profile/Sources";
import type { ItemsMock, PeopleData, PeopleMock } from "@/test/typed-mocks";

const state = vi.hoisted(() => ({ now: 0, bookings: [] as NonNullable<PeopleData["state"]>["bookings"], closed: [] as NonNullable<PeopleData["state"]>["closed_bookings"], emails: [] as PeopleData["emails"] }));

vi.mock("@/lib/clock", () => ({ useNow: () => state.now, onClock: () => () => {}, onWake: () => () => {} }));
vi.mock("@/lib/items", () => ({ useItemIndex: () => new Map([["hotel-1", { name_en: "Harbour Hotel" }]]) } satisfies ItemsMock));
vi.mock("@/lib/people", () => ({
  useOptionalPeople: () => null,
  usePeople: () => ({
    isFamily: false,
    emails: state.emails,
    attachments: [],
    viewer: { admin: false },
    state: { bookings: state.bookings, closed_bookings: state.closed, triage: { bookings_email: "trip@example.org" } },
  } satisfies PeopleData),
} satisfies PeopleMock));
vi.mock("@/components/Avatar", () => ({ Avatar: () => null }));
vi.mock("./collab/Tickets", () => ({ FileRow: () => null }));

afterEach(cleanup);

const booking = (over: Partial<BookingReport>): BookingReport => ({ id: "bk-1", target_id: "hotel-1", user: "Blair", created_at: "2026-11-24T10:00:00.000Z", synced_at: null, status: "active", ...over }) as BookingReport;
const email = (over: Partial<InboundEmail> = {}): InboundEmail => ({ id: "em-1", user: "Blair", subject: "Your stay", attachments: [], received_at: "2026-11-24T10:00:00.000Z", synced_at: null, ...over });
const at = (iso: string) => {
  state.now = Date.parse(iso);
};

describe("a booking the plan has not caught up with", () => {
  it("says nothing before three days, and after them names the assistant and the owner's way by hand", () => {
    state.bookings = [booking({})];
    state.closed = [];
    at("2026-11-27T09:00:00Z");
    render(<BookingWaits />);
    expect(document.querySelector("[data-booking-waits]")).toBeNull();
    cleanup();
    at("2026-11-27T11:00:00Z");
    render(<BookingWaits />);
    const box = document.querySelector("[data-booking-waits]")!;
    expect(box.textContent).toContain("Waiting for the plan to catch up");
    expect(box.textContent).toContain("Harbour Hotel: Robotita has not lined the plan up with this booking yet. A trip owner can set the item to Chosen in Edit plan.");
    expect(box.querySelector("li button")?.textContent).toBe("Robotita");
  });

  it("counts from the last change, and not at all for a booking the routine has seen", () => {
    state.bookings = [booking({ updated_at: "2026-12-03T10:00:00.000Z" }), booking({ id: "bk-2", synced_at: "2026-11-25T00:00:00.000Z" })];
    at("2026-12-05T00:00:00Z");
    render(<BookingWaits />);
    expect(document.querySelector("[data-booking-waits]")).toBeNull();
  });
});

describe("a cancelled booking the plan still shows", () => {
  it("says the plan still shows it, and the owner's way by hand, after three days", () => {
    state.bookings = [];
    state.closed = [booking({ status: "cancelled", cost: 120, updated_at: "2026-11-25T10:00:00.000Z" })];
    at("2026-11-28T11:00:00Z");
    render(<BookingWaits />);
    expect(document.querySelector("[data-booking-waits]")?.textContent).toContain("Harbour Hotel: this booking was cancelled, but the plan still shows it. Robotita has not taken it out yet. A trip owner can change the item in Edit plan.");
  });
});

describe("a forwarded email nobody has read", () => {
  it("says it waits to be read after three days, and points to logging the booking by hand", () => {
    state.emails = [email(), email({ id: "em-2", subject: "Filed", synced_at: "2026-11-25T00:00:00.000Z", result: "Logged" })];
    at("2026-11-26T00:00:00Z");
    render(
      <MemoryRouter>
        <ForwardedEmailList />
      </MemoryRouter>,
    );
    expect(document.querySelector("[data-email-waiting]")).toBeNull();
    cleanup();
    at("2026-11-27T11:00:00Z");
    render(
      <MemoryRouter>
        <ForwardedEmailList />
      </MemoryRouter>,
    );
    const waiting = document.querySelectorAll("[data-email-waiting]");
    expect(waiting).toHaveLength(1);
    expect(waiting[0].textContent).toBe('Waiting to be read. Robotita has not read this email yet. You can add the booking yourself: open the item and choose "I booked this".');
  });
});

describe("a new trip with no first outline", () => {
  const first = (kickoffWaiting: boolean) =>
    render(
      <MemoryRouter>
        <FirstStep kickoffWaiting={kickoffWaiting} />
      </MemoryRouter>,
    );

  it("says it waits for the assistant, and keeps the way to start the plan by hand", () => {
    first(true);
    expect(document.querySelector("[data-kickoff-waiting]")?.textContent).toBe("Waiting for Robotita: it drafts a first outline from the trip profile when it next runs. You do not have to wait. Add your first place, and the plan is started.");
    expect(screen.getByRole("link", { name: "Add a city or town" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /fill in the trip profile/ })).toBeNull();
  });

  it("before the profile is filled in, points to the profile instead", () => {
    first(false);
    expect(document.querySelector("[data-kickoff-waiting]")).toBeNull();
    expect(screen.getByRole("link", { name: /fill in the trip profile/ })).toBeTruthy();
  });
});

describe("the sites to search", () => {
  const site = { url: "https://example.org/eat", label: "The city guide", kinds: ["food" as const] };
  const field = (lookedAt?: string | null) => render(<SourcesField text={profile} value={[site]} onChange={() => {}} canEdit={false} lookedAt={lookedAt} />);

  it("says when they were last looked at, or never", () => {
    field(null);
    expect(document.querySelector("[data-sources-looked]")?.textContent).toBe("Last looked: never");
    cleanup();
    field("2026-11-26T10:00:00.000Z");
    expect(document.querySelector("[data-sources-looked]")?.textContent).toMatch(/^Last looked: .*2026$/);
  });

  it("says nothing when the Worker did not say, or there is no list", () => {
    field(undefined);
    expect(document.querySelector("[data-sources-looked]")).toBeNull();
    cleanup();
    render(<SourcesField text={profile} value={[]} onChange={() => {}} canEdit={false} lookedAt={null} />);
    expect(document.querySelector("[data-sources-looked]")).toBeNull();
  });
});
