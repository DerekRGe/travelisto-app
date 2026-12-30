// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BookingReport } from "@/shared/api";
import type { BookingsData, ContentMock, ContentResult, PeopleData, PeopleMock } from "@/test/typed-mocks";

const reportBooking = vi.fn(async (b: unknown) => b as BookingReport);
const uploadFile = vi.fn(async () => ({}));
const editBooking = vi.fn(async (_id: string, b: unknown) => b as BookingReport);
const people = {
  myName: "Blair",
  myId: "acct-blair",
  me: { name: "Blair" },
  roster: [{ id: "acct-alex", name: "Alex" }, { id: "acct-blair", name: "Blair" }, { id: "acct-casey", name: "Casey" }] as { id: string | null; name: string }[],
  readOnly: false as boolean,
  online: true as boolean,
  isTraveler: true,
  isFamily: false,
  travelers: ["Alex", "Blair", "Casey"],
  emails: [] as PeopleData["emails"],
  state: { bookings: [], closed_bookings: [], refunds: [], triage: { bookings_email: "bookings@trip.example", files_enabled: true as boolean, by_hand: false as boolean } },
  bookingsFor: () => [] as BookingsData,
  reportBooking,
  editBooking,
  uploadFile,
  cancelBooking: vi.fn(),
} satisfies PeopleData;

vi.mock("@/lib/people", async (orig) => ({ ...(await orig<typeof import("@/lib/people")>()), usePeople: () => people } satisfies PeopleMock));
vi.mock("@/lib/content", () => ({ useContent: () => ({ data: { transport: [], hotels: [{ id: "h-1", check_in: "2027-02-10" }] } } satisfies ContentResult) } satisfies ContentMock));
vi.mock("@/lib/fx", () => ({ useFxFor: (date: string) => ({ date, rate_date: date, rates: {}, source: "fallback" }) }));
const { BookingReportDialog } = await import("./BookingReportDialog");

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: function (this: HTMLDialogElement) { this.setAttribute("open", ""); } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value: function (this: HTMLDialogElement) { this.removeAttribute("open"); } });
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const open = (extra: object = {}) => render(<BookingReportDialog open onClose={() => {}} targetId="h-1" itemName="Hotel" {...extra} />);

describe("I booked this: the short form", () => {
  it("leads with forwarding the email and adding a file, then three fields", () => {
    open();
    expect(screen.getByText("Forward the confirmation email")).toBeInTheDocument();
    expect(screen.getByText(/bookings@trip.example/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Choose a file" })).toBeInTheDocument();
    // The three visible fields: who it's for, reference, amount (+ currency).
    expect(screen.getByRole("group", { name: "Who is this booking for?" })).toBeInTheDocument();
    expect(screen.getByLabelText("Confirmation number")).toBeVisible();
    expect(screen.getByLabelText(/^Amount paid/)).toBeVisible();
    // Everything else is behind More details.
    expect(screen.getByText("More details")).toBeInTheDocument();
    expect(screen.getByLabelText(/^Free cancellation until/)).not.toBeVisible();
  });

  it("keeps every older field working behind More details", async () => {
    open();
    fireEvent.click(screen.getByText("More details"));
    fireEvent.change(screen.getByLabelText("Confirmation number"), { target: { value: "E123" } });
    fireEvent.change(screen.getByLabelText(/^Amount paid/), { target: { value: "500" } });
    fireEvent.click(screen.getByRole("button", { name: "Booking.com" }));
    fireEvent.change(screen.getByLabelText(/^Free cancellation until/), { target: { value: "2026-11-01" } });
    fireEvent.change(screen.getByLabelText(/^Notes/), { target: { value: "Late check-in" } });
    fireEvent.click(screen.getByRole("button", { name: "Save booking" }));
    await waitFor(() => expect(reportBooking).toHaveBeenCalled());
    expect(reportBooking.mock.calls[0][0]).toMatchObject({ target_id: "h-1", provider: "Booking.com", confirmation_ref: "E123", cost: 500, cancel_by: "2026-11-01", notes: "Late check-in" });
  });

  it("a screenshot alone saves a 'details to come' booking in one request", async () => {
    open();
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(["x"], "ticket.png", { type: "image/png" });
    fireEvent.change(input, { target: { files: [file] } });
    expect(await screen.findByText("ticket.png")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save booking" }));
    await waitFor(() => expect(uploadFile).toHaveBeenCalled());
    expect(reportBooking).not.toHaveBeenCalled();
    const call = uploadFile.mock.calls[0] as unknown as [string, File, { newBooking: { clientKey: string } }];
    expect(call[0]).toBe("h-1");
    expect(call[1]).toBe(file);
    expect(call[2].newBooking.clientKey).toBeTruthy();
  });

  it("with a reference, the booking is saved first and the file is its ticket", async () => {
    open();
    fireEvent.change(screen.getByLabelText("Confirmation number"), { target: { value: "E9" } });
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(input, { target: { files: [new File(["x"], "t.pdf", { type: "application/pdf" })] } });
    fireEvent.click(screen.getByRole("button", { name: "Save booking" }));
    await waitFor(() => expect(uploadFile).toHaveBeenCalled());
    expect(reportBooking).toHaveBeenCalledTimes(1);
    expect(uploadFile.mock.calls[0]).toHaveLength(2);
  });

  it("still needs a reference or a file", async () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: "Save booking" }));
    expect(await screen.findAllByText(/Add the confirmation number/)).not.toHaveLength(0);
    expect(reportBooking).not.toHaveBeenCalled();
    expect(within(document.body).queryByText("ticket.png")).toBeNull();
  });

  it("offline, says what to do instead", () => {
    people.online = false;
    open();
    expect(screen.getByText(/Needs a connection/)).toBeInTheDocument();
    people.online = true;
  });

  it("where no assistant runs, forwarding keeps the files and the form is still to fill in (roadmap G.9)", () => {
    people.state.triage.by_hand = true;
    try {
      open();
      expect(screen.getByText("Send it to bookings@trip.example to keep its files with the trip. Then fill in the booking below.")).toBeInTheDocument();
      cleanup();
      people.online = false;
      open();
      expect(screen.getByText("Needs a connection.")).toBeInTheDocument();
      cleanup();
      // Nowhere to keep a file: neither way to add one is offered, only the fields.
      people.state.triage.files_enabled = false;
      open();
      expect(screen.queryByText("Forward the confirmation email")).toBeNull();
      expect(document.querySelector('input[type="file"]')).toBeNull();
      expect(screen.getByLabelText("Confirmation number")).toBeVisible();
    } finally {
      people.state.triage.by_hand = false;
      people.state.triage.files_enabled = true;
      people.online = true;
    }
  });
});

describe("Paid by", () => {
  it("stays off the short path until an amount is entered, defaults to the person reporting and can be someone else", async () => {
    open();
    expect(screen.queryByRole("group", { name: "Paid by" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Confirmation number"), { target: { value: "E123" } });
    fireEvent.change(screen.getByLabelText(/^Amount paid/), { target: { value: "500" } });
    const group = screen.getByRole("group", { name: "Paid by" });
    expect(within(group).getByRole("button", { name: "Blair" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(group).getByRole("button", { name: "Casey" }));
    fireEvent.click(screen.getByRole("button", { name: "Save booking" }));
    await waitFor(() => expect(reportBooking).toHaveBeenCalled());
    expect(reportBooking.mock.calls[0][0]).toMatchObject({ cost: 500, paid_by: "acct-casey" });
  });

  it("an edit shows who paid and sends a change of payer alone", async () => {
    const editing = { id: "bk-1", target_id: "h-1", user: "Alex", provider: "Air Portugal", confirmation_ref: "GFJ36H", cost: 945, currency: "EUR", created_at: "2026-11-01T00:00:00Z", version: 2 };
    open({ editing });
    const group = screen.getByRole("group", { name: "Paid by" });
    expect(within(group).getByRole("button", { name: "Alex" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(group).getByRole("button", { name: "Blair" }));
    fireEvent.click(screen.getByRole("button", { name: "Save booking" }));
    await waitFor(() => expect(editBooking).toHaveBeenCalled());
    expect(editBooking.mock.calls[0]).toEqual(["bk-1", expect.objectContaining({ paid_by: "acct-blair", cost: 945, confirmation_ref: "GFJ36H", expected_version: 2 })]);
  });
});

describe("Paid by: account ids", () => {
  it("two people with one name are told apart as Sam (1) and Sam (2), and the one chosen is sent by id", async () => {
    const saved = people.roster;
    people.roster = [{ id: "acct-sam-1", name: "Sam" }, { id: "acct-blair", name: "Blair" }, { id: "acct-sam-2", name: "Sam" }];
    try {
      open();
      fireEvent.change(screen.getByLabelText("Confirmation number"), { target: { value: "E1" } });
      fireEvent.change(screen.getByLabelText(/^Amount paid/), { target: { value: "50" } });
      const group = screen.getByRole("group", { name: "Paid by" });
      fireEvent.click(within(group).getByRole("button", { name: "Sam (2)" }));
      expect(within(group).getByRole("button", { name: "Sam (1)" })).toHaveAttribute("aria-pressed", "false");
      fireEvent.click(screen.getByRole("button", { name: "Save booking" }));
      await waitFor(() => expect(reportBooking).toHaveBeenCalled());
      expect(reportBooking.mock.calls[0][0]).toMatchObject({ paid_by: "acct-sam-2" });
    } finally {
      people.roster = saved;
    }
  });

  it("an edit of a booking that holds the payer's id selects that person", () => {
    const editing = { id: "bk-1", target_id: "h-1", user: "Alex", paid_by: "Casey", paid_by_id: "acct-casey", provider: "Air Portugal", confirmation_ref: "G1", cost: 10, currency: "EUR", created_at: "2026-11-01T00:00:00Z", version: 2 };
    open({ editing });
    expect(within(screen.getByRole("group", { name: "Paid by" })).getByRole("button", { name: "Casey" })).toHaveAttribute("aria-pressed", "true");
  });
});

describe("Paid / Pay later", () => {
  it("pay later saves the expected amount with nothing paid, and who will pay", async () => {
    open();
    fireEvent.change(screen.getByLabelText("Confirmation number"), { target: { value: "R1" } });
    fireEvent.click(screen.getByRole("radio", { name: "Pay later" }));
    // No amount: it asks for the one we expect to pay.
    fireEvent.click(screen.getByRole("button", { name: "Save booking" }));
    expect(await screen.findByText("Add the amount you expect to pay.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^Expected amount/), { target: { value: "790" } });
    fireEvent.click(within(screen.getByRole("group", { name: "Who will pay" })).getByRole("button", { name: "Alex" }));
    fireEvent.click(screen.getByRole("button", { name: "Save booking" }));
    await waitFor(() => expect(reportBooking).toHaveBeenCalled());
    expect(reportBooking.mock.calls[0][0]).toMatchObject({ confirmation_ref: "R1", cost: 0, is_deposit: true, total_cost: 790, currency: "EUR", paid_by: "acct-alex" });
    // Left on the item's day, it isn't stored: it follows the plan.
    expect(reportBooking.mock.calls[0][0]).toMatchObject({ due_on: null });
  });

  it("editing a pay-later booking opens on Pay later with the expected amount; switching to Paid records it paid", async () => {
    const editing = { id: "bk-1", target_id: "h-1", user: "Alex", provider: "Booking.com", confirmation_ref: "R1", cost: 0, currency: "EUR", is_deposit: true, total_cost: 790, created_at: "2026-11-01T00:00:00Z", version: 0 };
    open({ editing });
    expect(screen.getByRole("radio", { name: "Pay later" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByLabelText(/^Expected amount/)).toHaveValue("790");
    fireEvent.click(screen.getByRole("radio", { name: "Paid" }));
    fireEvent.click(screen.getByRole("button", { name: "Save booking" }));
    await waitFor(() => expect(editBooking).toHaveBeenCalled());
    expect(editBooking.mock.calls[0][1]).toMatchObject({ cost: 790, is_deposit: false, total_cost: undefined });
  });
});

describe("Pay later: Due", () => {
  it("starts on the item's check-in and saves a different day as due_on", async () => {
    open();
    fireEvent.change(screen.getByLabelText("Confirmation number"), { target: { value: "R1" } });
    fireEvent.click(screen.getByRole("radio", { name: "Pay later" }));
    fireEvent.change(screen.getByLabelText(/^Expected amount/), { target: { value: "266.30" } });
    expect(screen.getByLabelText("Due")).toHaveValue("2027-02-10");
    fireEvent.change(screen.getByLabelText("Due"), { target: { value: "2027-02-07" } });
    fireEvent.click(screen.getByRole("button", { name: "Save booking" }));
    await waitFor(() => expect(reportBooking).toHaveBeenCalled());
    expect(reportBooking.mock.calls[0][0]).toMatchObject({ total_cost: 266.3, due_on: "2027-02-07" });
  });
});

