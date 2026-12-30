// @vitest-environment jsdom
/**
 * Roadmap G.9: on a copy whose host runs no assistant (`triage.by_hand`), each screen that elsewhere promises its work says who does it
 * by hand. Each is drawn both ways, so a screen that stops asking fails here.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "@/i18n";
import type { BacklogItem, BookingReport, InboundEmail, TriageStatus } from "@/shared/api";
import { installFixtureSettings } from "@/test/trip-settings";
import type { ItemsMock, PeopleData, PeopleMock } from "@/test/typed-mocks";

const state = vi.hoisted(() => ({ people: {} as PeopleData, itemStatus: "suggested" as "suggested" | "chosen" | "booked" }));
vi.mock("@/lib/people", () => ({ useOptionalPeople: () => state.people, usePeople: () => state.people } satisfies PeopleMock));
vi.mock("@/lib/clock", () => ({ useNow: () => Date.parse("2026-12-20T10:00:00Z"), onClock: () => () => {}, onWake: () => () => {} }));
vi.mock("@/lib/items", () => ({ useItemIndex: () => new Map([["hotel-1", { name_en: "Harbour Hotel", status: state.itemStatus }]]) } satisfies ItemsMock));
const upload = vi.hoisted(() => vi.fn());
vi.mock("@/lib/place-photo-upload", async (original) => ({ ...(await original<typeof import("@/lib/place-photo-upload")>()), uploadPlacePhoto: upload }));
vi.mock("@/components/Avatar", () => ({ Avatar: () => null }));
vi.mock("./collab/Tickets", () => ({ FileRow: () => null }));

import { BookingWaits } from "./bookings/BookingWaits";
import { ForwardedEmailList, ForwardStrip } from "./collab/ForwardedEmails";
import { ReachesPlan } from "./collab/ReachesPlan";
import { SuggestChangeDialog } from "./collab/SuggestChange";
import { StopNameFields } from "./itinerary/StopFields";
import { PlacePhoto } from "./PlacePhoto";
import { FirstStep } from "./planedit/FirstStep";
import { BacklogStatus } from "./collab/BacklogRow";
import { ForwardBooking } from "./home/HomePlanning";

installFixtureSettings();
const booking = (over: Partial<BookingReport> = {}) => ({ id: "bk-1", target_id: "hotel-1", user: "Blair", created_at: "2026-12-01T10:00:00.000Z", synced_at: null, status: "active", ...over }) as BookingReport;
const email: InboundEmail = { id: "em-1", user: "Blair", subject: "Your stay", attachments: [], received_at: "2026-12-20T09:00:00.000Z", synced_at: null };
const host = (byHand: boolean, over: Partial<NonNullable<PeopleData["state"]>> = {}) => {
  state.people = {
    isFamily: false,
    isTraveler: true,
    readOnly: false,
    online: true,
    emails: [email],
    attachments: [],
    viewer: { id: "u-1", name: "Alex", admin: false },
    isMe: () => false,
    addBacklog: vi.fn(async () => ({})),
    state: { backlog: [], bookings: [], closed_bookings: [], photo_requests: [], triage: { bookings_email: "trip@example.org", files_enabled: true, by_hand: byHand } as TriageStatus, ...over },
  } as PeopleData;
};
const show = (node: ReactNode) => render(<MemoryRouter>{node}</MemoryRouter>).container.textContent ?? "";

beforeEach(() => {
  state.itemStatus = "suggested";
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: function (this: HTMLDialogElement) { this.setAttribute("open", ""); } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value: function (this: HTMLDialogElement) { this.removeAttribute("open"); } });
});
afterEach(cleanup);

describe("with no assistant", () => {
  it.each<[string, () => ReactNode, string, string]>([
    ["what approving does", () => <ReachesPlan />, "Once a proposal passes, a trip owner adds it to the draft", "Robotita adds it to the draft"],
    ["a new trip's first step", () => <FirstStep kickoffWaiting={false} />, "Or fill in the trip profile first.", "so Robotita can draft a first outline"],
    ["where to forward a booking", () => <ForwardStrip onShowEmails={() => {}} />, "1 forwarded email", "1 email being added"],
    ["Home's way to forward a booking", () => <ForwardBooking />, "Then add the booking in Bookings.", t.home.forwardBody],
    ["an idea nobody has read", () => <BacklogStatus item={{ id: "bl-1", status: "new", created_at: "2026-12-01T00:00:00Z" } as BacklogItem} />, "Waiting for a trip owner", "Waiting for Robotita"],
    ["a forwarded email", () => <ForwardedEmailList />, 'Add the booking yourself: open the item and choose "I booked this".', "being added to Bookings"],
    ["suggesting a change", () => <SuggestChangeDialog open onClose={() => {}} scope="item" targetId="hotel-1" itemName="Harbour Hotel" />, "It goes to Ideas, where everyone can react, and a trip owner decides.", "It becomes a proposal for all of you"],
    ["adding to a day", () => <SuggestChangeDialog open onClose={() => {}} scope="add" targetId="2027-02-08" itemName="Mon 8 Feb" />, "It goes to Ideas, where everyone can react, and a trip owner decides.", "It becomes a proposal for all of you"],
  ])("%s says what a person does", (_what, node, byHand, promised) => {
    host(false);
    expect(show(node())).toContain(promised);
    cleanup();
    host(true);
    const text = show(node());
    expect(text).toContain(byHand);
    expect(text).not.toContain(promised);
    expect(text).not.toContain("Robotita");
  });

  it("an address on a new event promises no pin", () => {
    const fields = <StopNameFields title="" onTitle={() => {}} zh="" onZh={() => {}} kind="meal" onKind={() => {}} where="" onWhere={() => {}} />;
    host(false);
    expect(show(fields)).toContain(t.capture.event.whereHint);
    cleanup();
    host(true);
    expect(show(fields)).not.toContain(t.capture.event.whereHint);
  });

  it("asks nobody for a photo, and offers the person's own", () => {
    const place = <PlacePhoto itemId="lx-1" name="The walk" wanted />;
    host(false);
    show(place);
    fireEvent.click(screen.getByRole("button", { name: t.common.photoRequest.requestFirst }));
    expect(screen.getByRole("button", { name: t.common.photoRequest.send, hidden: true })).toBeTruthy();
    cleanup();
    host(true);
    show(place);
    fireEvent.click(screen.getByRole("button", { name: t.common.photoRequest.upload }));
    expect(screen.queryByRole("button", { name: t.common.photoRequest.send, hidden: true })).toBeNull();
    expect(document.querySelector("input[type=file]")).toBeTruthy();
  });

  it("a booking waits only while the plan does not show the item as chosen", () => {
    host(true, { bookings: [booking()] });
    expect(show(<BookingWaits />)).toContain("Harbour Hotel: there is a booking, but the plan does not show it as chosen.");
    cleanup();
    state.itemStatus = "chosen";
    expect(show(<BookingWaits />)).toBe("");
    // Where an assistant runs, only it says when it has caught up.
    host(false, { bookings: [booking()] });
    expect(show(<BookingWaits />)).toContain("Robotita has not lined the plan up with this booking yet");
  });

  it("a booking that was replaced is not called cancelled while another one of the item stands", () => {
    state.itemStatus = "booked";
    // The new one was made today and is not waiting for anything: it still counts.
    const fresh = booking({ id: "bk-2", created_at: "2026-12-20T09:00:00.000Z" });
    host(true, { bookings: [fresh], closed_bookings: [booking({ status: "superseded" })] });
    expect(show(<BookingWaits />)).toBe("");
  });

  it("nobody is asked to forward an email where its files have nowhere to go", () => {
    host(true);
    state.people.state!.triage!.files_enabled = false;
    expect(show(<><ForwardStrip /><ForwardBooking /></>)).toBe("");
    cleanup();
    host(false);
    state.people.state!.triage!.files_enabled = false;
    expect(show(<><ForwardStrip /><ForwardBooking /></>)).toContain("trip@example.org");
  });

  it("a photo a person adds is sent, as where an assistant runs", async () => {
    upload.mockResolvedValue("fedcba987654");
    host(true);
    show(<PlacePhoto itemId="lx-1" name="The walk" wanted />);
    fireEvent.click(screen.getByRole("button", { name: t.common.photoRequest.upload }));
    fireEvent.change(document.querySelector("input[type=file]")!, { target: { files: [new File(["x"], "walk.png", { type: "image/png" })] } });
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    expect((upload.mock.calls[0][0] as File).name).toBe("walk.png");
  });

  it("a cancelled booking waits only while the plan still shows the item as chosen", () => {
    host(true, { closed_bookings: [booking({ status: "cancelled" })] });
    expect(show(<BookingWaits />)).toBe("");
    cleanup();
    state.itemStatus = "booked";
    expect(show(<BookingWaits />)).toContain("Harbour Hotel: this booking was cancelled, but the plan still shows it. A trip owner can change the item in Edit plan.");
  });

  it("a booking replaced by one that was cancelled in turn is one reminder, not two", () => {
    state.itemStatus = "booked";
    host(true, { closed_bookings: [booking({ status: "superseded" }), booking({ id: "bk-2", status: "cancelled" })] });
    show(<BookingWaits />);
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Harbour Hotel: this booking was cancelled, but the plan still shows it. A trip owner can change the item in Edit plan."]);
  });
});
