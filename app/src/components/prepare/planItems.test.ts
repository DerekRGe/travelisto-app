import { describe, expect, it } from "vitest";
import type { IndexedItem } from "@/lib/items";
import { planItems } from "./planItems";

const item = (id: string, kind: IndexedItem["kind"], name_en: string, row: object): [string, IndexedItem] => [id, { id, kind, name_en, href: `/x#${id}`, item: { id, ...row } as IndexedItem["item"] }];
const index = new Map([
  item("fl-out", "transport", "QF167 Faraway → Lisbon", { kind: "flight", date: "2027-02-09", depart_time: "09:10" }),
  item("car", "transport", "Lisbon Airport → Lisbon Airport", { kind: "car", date: "2027-02-09", depart_time: "15:30", from_place: "Lisbon Airport", to_place: "Lisbon Airport" }),
  item("stay", "hotel", "The Rest", { check_in: "2027-02-10", check_out: "2027-02-12" }),
  item("dinner", "restaurant", "Razza", { date: "2027-02-10" }),
]);

describe("planItems", () => {
  it("reads each item's name, date and time from the plan, in the task's order, and marks the booked ones", () => {
    const rows = planItems({ items: ["stay", "fl-out", "car", "dinner", "gone"] }, index, new Set(["fl-out"]));
    expect(rows.map((r) => r.id)).toEqual(["stay", "fl-out", "car", "dinner"]); // an id the plan dropped is left out
    expect(rows[1]).toMatchObject({ name: "QF167 Faraway → Lisbon", when: "Tue 9 Feb · 09:10", booked: true, href: "/x#fl-out" });
    expect(rows[2]).toMatchObject({ name: "Rental car: Lisbon Airport", booked: false });
    expect(rows[0].when).toContain("10");
    expect(rows[3].when).toBe("Wed 10 Feb");
  });
});
