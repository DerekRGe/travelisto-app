import { describe, expect, it } from "vitest";
import { emptyPlanSource } from "@/shared/plan/source";
import { applyOp, fromAnswer } from "./plan-draft";
import { filterRows, listRows, moved } from "./plan-lists";

const source = emptyPlanSource();
source.items.restaurants.rows = [
  { id: "ht-fish", name_en: "Fish Shack", status: "chosen", city: "lisbon", date: "2027-02-09" },
  { id: "rv-pub", name_en: "Ridge Pub", status: "rejected", city: "sintra" },
];
source.days = [{ name: "2027-02-09.md", data: { date: "2027-02-09", title: "Arrive", city: "lisbon", status: "planned" }, body: "" }];
source.budget.rows = [{ item: "Flights", category: "flights", est_local: "1500" }];
const data = fromAnswer({
  source,
  version: 1,
  unpublished: 0,
  stamps: { items: {}, "prep-tasks": {}, "prep-tips": {}, images: {}, days: {}, changesets: {}, pages: {}, notes: {}, budget: {} },
  budgetIds: [7],
});

describe("the rows a list shows", () => {
  it("an item has its name, status and city, and a line of when", () => {
    expect(listRows("restaurants", data)[0]).toEqual({ key: "ht-fish", name: "Fish Shack", sub: "lisbon · 2027-02-09", status: "chosen", city: "lisbon" });
  });

  it("a day is found by its date, a budget row by its counter", () => {
    expect(listRows("days", data)[0]).toMatchObject({ key: "2027-02-09", name: "Arrive", status: "planned" });
    expect(listRows("budget", data)[0]).toMatchObject({ key: "7", name: "Flights" });
  });

  it("a row added on screen is in the list", () => {
    const more = applyOp(data, { type: "put", coll: "restaurants", key: "new", row: { id: "new", name_en: "New Place" } });
    expect(listRows("restaurants", more).map((r) => r.name)).toEqual(["Fish Shack", "Ridge Pub", "New Place"]);
  });
});

describe("search and filters", () => {
  const rows = listRows("restaurants", data);
  it("search matches the name, the line under it and the key", () => {
    expect(filterRows(rows, "fish", "", "").map((r) => r.key)).toEqual(["ht-fish"]);
    expect(filterRows(rows, "sintra", "", "").map((r) => r.key)).toEqual(["rv-pub"]);
  });

  it("status and city narrow it, and blank means any", () => {
    expect(filterRows(rows, "", "rejected", "").map((r) => r.key)).toEqual(["rv-pub"]);
    expect(filterRows(rows, "", "", "lisbon").map((r) => r.key)).toEqual(["ht-fish"]);
    expect(filterRows(rows, "", "", "")).toHaveLength(2);
  });
});

describe("moving a row", () => {
  it("swaps it with its neighbour, and stays put at the ends", () => {
    expect(moved(["a", "b", "c"], "c", -1)).toEqual(["a", "c", "b"]);
    expect(moved(["a", "b", "c"], "a", -1)).toEqual(["a", "b", "c"]);
    expect(moved(["a", "b", "c"], "zz", 1)).toEqual(["a", "b", "c"]);
  });
});
