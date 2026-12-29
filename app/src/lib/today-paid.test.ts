import { describe, expect, it } from "vitest";
import type { IndexedItem } from "./items";
import { setRoster } from "./roster";
import { todayPaid } from "./today-paid";

const duck = { id: "r-duck", kind: "restaurant", name_en: "Duck", status: "booked", href: "", item: {} } as unknown as IndexedItem;
const content = { trip: { travelers: ["Alex", "Blair"] }, days: [{ date: "2026-11-10", stops: [{ title: "Duck", ref: "r-duck" }] }] } as never;
const base = { date: "2026-11-10", me: { id: "seed-alex", name: "Alex" }, content, index: new Map([[duck.id, duck]]), spends: [], reports: [], outcomes: new Map(), dismissals: [] };

describe("todayPaid", () => {
  it("offers a booked stop with no cost recorded", () => {
    expect(todayPaid(base).map((p) => p.item.id)).toEqual(["r-duck"]);
  });
  it("not when a linked spend covers me, or I hid it, or it's another day", () => {
    const spend = { kind: "expense", item_id: "r-duck", split: ["Alex"] } as never;
    expect(todayPaid({ ...base, spends: [spend] })).toEqual([]);
    expect(todayPaid({ ...base, dismissals: [{ item_id: "r-duck", user: "Alex", reason: "skip", created_at: "" }] })).toEqual([]);
    expect(todayPaid({ ...base, date: "2026-11-11" })).toEqual([]);
  });
  it("two members called Sam: a cost that covers one does not cover the other", () => {
    setRoster([{ id: "acct-sam-1", name: "Sam" }, { id: "acct-sam-2", name: "Sam" }]);
    const spend = { kind: "expense", item_id: "r-duck", split: ["Sam"], split_ids: ["acct-sam-1"] } as never;
    const as = (id: string) => todayPaid({ ...base, me: { id, name: "Sam" }, spends: [spend] }).map((p) => p.item.id);
    expect(as("acct-sam-1")).toEqual([]);
    expect(as("acct-sam-2")).toEqual(["r-duck"]);
    // And a dismissal is one person's: Sam One's hide does not hide it for Sam Two.
    const hide = [{ item_id: "r-duck", user: "Sam", user_id: "acct-sam-1", reason: "skip", created_at: "" }] as never;
    expect(todayPaid({ ...base, me: { id: "acct-sam-2", name: "Sam" }, dismissals: hide }).map((p) => p.item.id)).toEqual(["r-duck"]);
    expect(todayPaid({ ...base, me: { id: "acct-sam-1", name: "Sam" }, dismissals: hide })).toEqual([]);
  });
  it("a stop marked Went counts even when not booked", () => {
    const free = { ...duck, status: "chosen" } as IndexedItem;
    const o = { ...base, index: new Map([[free.id, free]]) };
    expect(todayPaid(o)).toEqual([]);
    expect(todayPaid({ ...o, outcomes: new Map([["2026-11-10~r-duck", { outcome: "done" }]]) })[0]?.why).toBe("went");
  });
  it("a booking still to pay asks on its due day and every day after, until it's paid; hiding doesn't drop it", () => {
    const hotel = { id: "h-rest", kind: "hotel", name_en: "The Rest", status: "booked", href: "", item: { check_in: "2026-11-10" } } as unknown as IndexedItem;
    const report = { id: "bk-1", target_id: "h-rest", user: "Alex", provider: "Booking.com", created_at: "", cost: 0, currency: "NZD", is_deposit: true, total_cost: 790, travelers: "all" } as never;
    const due = { report, target_id: "h-rest", amount: 790, currency: "NZD", paid: 0, payLater: true, payer: "Alex", entry: hotel, title: "The Rest", due: "2026-11-10" };
    const o = { ...base, index: new Map([[duck.id, duck], [hotel.id, hotel]]), reports: [report], toPay: [due] };
    expect(todayPaid(o).map((p) => [p.item.id, p.why])).toEqual([["h-rest", "due"], ["r-duck", "booked"]]);
    expect(todayPaid({ ...o, date: "2026-11-11" }).map((p) => p.why)).toEqual(["due"]);
    expect(todayPaid({ ...o, date: "2026-11-09" }).map((p) => p.why)).toEqual([]);
    expect(todayPaid({ ...o, dismissals: [{ item_id: "h-rest", user: "Alex", reason: "skip", created_at: "" }] })[0]?.why).toBe("due");
  });
});
