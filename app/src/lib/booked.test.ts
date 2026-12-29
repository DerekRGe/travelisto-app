// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useBudget, type BookedCost } from "@/components/budget/model";
import type { BookingReport } from "@/shared/api";
import type { ContentBundle } from "@/shared/schema";
import { bookingIdOf, fullyBookedIds, mayChangeBooking, partlyBooked, partsOf, stillToBook, ticketsFor, withBookings } from "./booked";

const report = (over: Partial<BookingReport>): BookingReport => ({ id: "bk-1", target_id: "h-1", user: "Alex", created_at: "2026-10-05T00:00:00Z", ...over });
const content = {
  hotels: [
    { id: "h-1", status: "chosen" },
    { id: "h-2", status: "shortlisted" },
    { id: "h-3", status: "rejected" },
  ],
  restaurants: [],
  experiences: [{ id: "x-1", status: "chosen" }],
  transport: [],
} as unknown as ContentBundle;

describe("bookings from the app set the booked status", () => {
  it("marks items with a real booking as booked, and leaves the rest alone", () => {
    const out = withBookings(content, [report({ provider: "Trip.com" }), report({ id: "bk-3", target_id: "h-3", confirmation_ref: "X" })]);
    expect(out?.hotels.map((h) => h.status)).toEqual(["booked", "shortlisted", "rejected"]);
    expect(out?.experiences[0].status).toBe("chosen");
  });

  it("ignores a report with neither a provider nor a confirmation number", () => {
    expect(withBookings(content, [report({ provider: " " })])).toBe(content);
    expect(withBookings(content, [])).toBe(content);
  });
});

describe("drives that ride on a car hire", () => {
  const plan = {
    trip: { travelers: ["Alex", "Blair", "Casey"] },
    hotels: [],
    restaurants: [],
    experiences: [],
    transport: [
      { id: "car", status: "chosen", travelers: "all", date: "2027-02-09" },
      { id: "drive-2", status: "chosen", travelers: "all", date: "2027-02-11", part_of: "car" },
      { id: "drive-1", status: "chosen", travelers: "all", date: "2027-02-10", part_of: "car" },
      { id: "drive-old", status: "rejected", travelers: "all", date: "2027-02-10", part_of: "car" },
    ],
  } as unknown as ContentBundle;

  it("lists a hire's drives in trip order, without rejected ones", () => {
    expect(partsOf(plan, "car").map((l) => l.id)).toEqual(["drive-1", "drive-2"]);
    expect(bookingIdOf(plan.transport[1])).toBe("car");
    expect(bookingIdOf(plan.transport[0])).toBe("car");
  });

  it("are booked once the hire is, and never before", () => {
    expect(withBookings(plan, [report({ target_id: "h-9", provider: "x" })])?.transport.map((l) => l.status)).toEqual(["chosen", "chosen", "chosen", "rejected"]);
    const out = withBookings(plan, [report({ target_id: "car", user: "Alex", provider: "Avis" })]);
    expect(out?.transport.map((l) => l.status)).toEqual(["booked", "booked", "booked", "rejected"]);
  });
});

describe("legs booked one person at a time", () => {
  // People are account ids (the sample accounts'): the leg's `traveler_ids` and a booking's `traveler_ids`, never their names.
  const [ALEX, BLAIR, CASEY] = ["seed-alex", "seed-blair", "seed-casey"];
  const legs = {
    trip: { travelers: ["Alex", "Blair", "Casey"] },
    hotels: [{ id: "h-1", status: "chosen" }],
    restaurants: [],
    experiences: [],
    transport: [
      { id: "fl-ej", status: "chosen", travelers: "Blair, Casey", traveler_ids: [BLAIR, CASEY] },
      { id: "fl-home", status: "chosen", travelers: "all" },
    ],
  } as unknown as ContentBundle;
  const casey = report({ id: "bk-j", target_id: "fl-ej", user: "Casey", user_id: CASEY, provider: "Amex Travel", travelers: "Casey", traveler_ids: [CASEY] });

  it("stays to book until everyone on the leg has booked", () => {
    expect(partlyBooked(legs, [casey]).get("fl-ej")).toEqual([BLAIR]);
    expect(withBookings(legs, [casey])?.transport[0].status).toBe("chosen");
    const blair = report({ id: "bk-e", target_id: "fl-ej", user: "Blair", user_id: BLAIR, confirmation_ref: "X1", travelers: "Blair", traveler_ids: [BLAIR] });
    expect(partlyBooked(legs, [casey, blair]).size).toBe(0);
    expect(withBookings(legs, [casey, blair])?.transport[0].status).toBe("booked");
  });

  it("counts a booking that names nobody as covering everyone, and reads 'all' as the whole trip", () => {
    expect(withBookings(legs, [report({ target_id: "fl-home", provider: "Cathay" })])?.transport[1].status).toBe("booked");
    expect(withBookings(legs, [report({ target_id: "fl-home", provider: "Cathay", traveler_ids: ["all"] })])?.transport[1].status).toBe("booked");
    expect(partlyBooked(legs, [report({ target_id: "fl-home", provider: "Cathay", travelers: "Alex", traveler_ids: [ALEX] })]).get("fl-home")).toEqual([BLAIR, CASEY]);
    expect(stillToBook([BLAIR, CASEY], [report({ traveler_ids: [BLAIR, CASEY], provider: "x" })])).toEqual([]);
  });

  it("two members with the same display name are two people: one's booking does not cover the other", () => {
    // Both are "Sam" on screen; the plan and the booking name them by id.
    const SAM1 = "acct-sam-1";
    const SAM2 = "acct-sam-2";
    const leg = { transport: [{ id: "fl-sam", travelers: "Sam, Sam", traveler_ids: [SAM1, SAM2] }] };
    const first = report({ id: "bk-s1", target_id: "fl-sam", user: "Sam", user_id: SAM1, provider: "Air", travelers: "Sam", traveler_ids: [SAM1] });
    expect(partlyBooked(leg, [first], [SAM1, SAM2]).get("fl-sam")).toEqual([SAM2]);
    expect(stillToBook([SAM1, SAM2], [first])).toEqual([SAM2]);
    expect(fullyBookedIds(leg, [first], [SAM1, SAM2]).has("fl-sam")).toBe(false);
    const second = report({ id: "bk-s2", target_id: "fl-sam", user: "Sam", user_id: SAM2, provider: "Air", travelers: "Sam", traveler_ids: [SAM2] });
    expect(fullyBookedIds(leg, [first, second], [SAM1, SAM2]).has("fl-sam")).toBe(true);
    // The booking one of them may change is hers alone.
    expect(mayChangeBooking(first, { id: SAM1, name: "Sam" })).toBe(true);
    expect(mayChangeBooking(first, { id: SAM2, name: "Sam" })).toBe(false);
  });
});

describe("budget lines use the booking's paid amount", () => {
  const budget = {
    rows: [
      { category: "lodging", item: "Lisbon hotel", est_local: "5100", status: "idea", item_id: "h-1" },
      { category: "lodging", item: "Lagos hotel", est_local: "1300", status: "idea", item_id: "h-2" },
    ],
    summaryHtml: "",
  } as unknown as ContentBundle["budget"];

  it("counts a booking before a quote or the estimate, and shows the line as booked", () => {
    const live = new Map([["h-1", { local: 4000, at: "2026-10-01T00:00:00Z", who: "Blair" }]]);
    const booked = new Map<string, BookedCost>([["h-1", { local: 3310, of: 1, covered: 1, priced: 1, at: "2026-10-05T00:00:00Z", who: "Alex" }]]);
    const { result } = renderHook(() => useBudget(budget, live, null, booked));
    expect(result.current.lines[0]).toMatchObject({ cost: 3310, source: "actual", booked: true, status: "booked" });
    expect(result.current.lines[1]).toMatchObject({ cost: 1300, source: "estimate", booked: false });
  });

  it("keeps the quote when a booking recorded no cost", () => {
    const live = new Map([["h-1", { local: 4000, at: "2026-10-01T00:00:00Z", who: "Blair" }]]);
    const booked = new Map<string, BookedCost>([["h-1", { of: 1, covered: 1, priced: 0, at: "2026-10-05T00:00:00Z", who: "Alex" }]]);
    const { result } = renderHook(() => useBudget(budget, live, null, booked));
    expect(result.current.lines[0]).toMatchObject({ cost: 4000, source: "quote", booked: true, status: "booked" });
  });
});

describe("tickets: one per confirmation number", () => {
  const all = ["Alex", "Blair", "Casey"];
  it("keeps each traveler's own ref, in trip order", () => {
    const out = ticketsFor(
      [
        report({ id: "a", user: "Blair", travelers: "Blair", confirmation_ref: "EV7LZV", cost: 1354.9, currency: "AUD" }),
        report({ id: "b", user: "Casey", travelers: "Casey", confirmation_ref: "EV3IU3" }),
        report({ id: "c", user: "Alex", travelers: "Alex", confirmation_ref: "58G26Y", cancel_by: "2026-10-09" }),
      ],
      all,
    );
    expect(out.map((g) => [g.ref, g.travelers])).toEqual([["58G26Y", ["Alex"]], ["EV7LZV", ["Blair"]], ["EV3IU3", ["Casey"]]]);
    expect(out[1].costs).toEqual([{ amount: 1354.9, currency: "AUD" }]);
    expect(out[0].cancelBy).toBe("2026-10-09");
  });

  it("merges bookings that share a number and gives numberless ones their own ticket", () => {
    const out = ticketsFor(
      [
        report({ id: "a", travelers: "Blair", confirmation_ref: "abc1" }),
        report({ id: "b", travelers: "Casey", confirmation_ref: "ABC1" }),
        report({ id: "c", provider: "Hotel desk" }),
        report({ id: "d", provider: " " }),
      ],
      ["Blair", "Casey"],
    );
    expect(out.map((g) => [g.ref, g.travelers])).toEqual([["abc1", ["Blair", "Casey"]], [undefined, ["Blair", "Casey"]]]);
  });
});

describe("M1: cancelled and replaced bookings don't count", () => {
  it("ignores reports that aren't active everywhere bookings are counted", () => {
    const cancelled = report({ provider: "Trip.com", status: "cancelled" });
    const superseded = report({ id: "bk-2", provider: "Trip.com", status: "superseded" });
    expect(withBookings(content, [cancelled, superseded])).toBe(content);
    expect(ticketsFor([cancelled, superseded], ["Alex"])).toEqual([]);
    expect(stillToBook(["Alex"], [cancelled])).toEqual(["Alex"]);
    expect(withBookings(content, [report({ provider: "Trip.com", status: "active" })])?.hotels[0].status).toBe("booked");
  });
});

describe("M1: who may change a booking", () => {
  it("is whoever reported it or anyone it covers", () => {
    const r = report({ user: "Blair", travelers: "Blair" });
    expect(mayChangeBooking(r, "Blair")).toBe(true);
    expect(mayChangeBooking(r, "Casey")).toBe(false);
    expect(mayChangeBooking(report({ user: "Blair", travelers: "Blair, casey" }), "Casey")).toBe(true);
    expect(mayChangeBooking(report({ user: "Blair" }), "Casey")).toBe(true);
    expect(mayChangeBooking(r, null)).toBe(false);
  });
});
