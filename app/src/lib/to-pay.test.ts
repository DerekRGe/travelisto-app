import { describe, expect, it } from "vitest";
import type { BookingReport } from "@/shared/api";
import type { IndexedItem } from "./items";
import { dueWords, toPayList } from "./to-pay";

const hotel = { id: "h-rest", kind: "hotel", name_en: "The Rest", href: "", item: { check_in: "2027-02-10" } } as unknown as IndexedItem;
const report = (over: Partial<BookingReport> = {}): BookingReport => ({ id: "bk-1", target_id: "h-rest", user: "Alex", provider: "Booking.com", confirmation_ref: "R1", created_at: "", cost: 0, currency: "NZD", is_deposit: true, total_cost: 790, ...over });

describe("toPayList and dueWords", () => {
  it("falls due at check-in by default", () => {
    const [d] = toPayList([report()], new Map([[hotel.id, hotel]]));
    expect(d).toMatchObject({ title: "The Rest", due: "2027-02-10" });
    expect(dueWords(d)).toMatch(/^Pay at check-in, .*10/);
  });
  it("its own due day (the card charged before the stay) replaces it, in the words and the order", () => {
    const other = { ...hotel, id: "h-early", name_en: "Early", item: { check_in: "2027-02-09" } } as unknown as IndexedItem;
    const list = toPayList([report({ due_on: "2027-02-07" }), report({ id: "bk-2", target_id: "h-early", confirmation_ref: "R2" })], new Map([[hotel.id, hotel], [other.id, other]]));
    expect(list.map((d) => [d.title, d.due])).toEqual([["The Rest", "2027-02-07"], ["Early", "2027-02-09"]]);
    expect(dueWords(list[0])).toMatch(/^Pay by .*7/);
  });
});
