import { describe, expect, it } from "vitest";
import type { IndexedItem } from "./items";
import { paidPrefill } from "./paid-prefill";

const mk = (kind: string, item: object = {}, id = "x-1"): IndexedItem => ({ id, kind, name_en: "Name", city: "lisbon", href: "", item }) as unknown as IndexedItem;
const content = { trip: { travelers: ["Alex", "Blair", "Casey"] }, days: [{ date: "2026-11-10", stops: [{ title: "Dinner", ref: "r-1", group: "Alex and Blair", group_ids: ["seed-alex", "seed-blair"] }] }] } as never;
const o = { me: "Alex", travelers: ["Alex", "Blair", "Casey"], today: "2026-11-13", content };

describe("paidPrefill", () => {
  it.each([
    ["restaurant", {}, "food"],
    ["experience", {}, "tickets"],
    ["hotel", {}, "lodging"],
    ["transport", { kind: "flight" }, "flights"],
    ["transport", { kind: "hsr" }, "trains"],
    ["transport", { kind: "metro" }, "transport"],
  ])("%s -> category", (kind, item, cat) => {
    expect(paidPrefill({ ...o, item: mk(kind, item) }).category).toBe(cat);
  });
  it("uses the stop's day, name and city, and the people on a group stop", () => {
    const p = paidPrefill({ ...o, item: mk("restaurant", {}, "r-1"), date: "2026-11-10", cityLabel: () => "Lisbon" });
    expect(p).toMatchObject({ item_id: "r-1", description: "Name", date: "2026-11-10", city: "Lisbon", split: ["Alex", "Blair"] });
  });
  it("falls back to the item's own date, then today", () => {
    expect(paidPrefill({ ...o, item: mk("experience", { date: "2026-11-17" }) }).date).toBe("2026-11-17");
    expect(paidPrefill({ ...o }).date).toBe("2026-11-13");
  });
  it("with no item: everyone, no name", () => {
    expect(paidPrefill({ ...o })).toMatchObject({ description: "", generated: true, split: ["Alex", "Blair", "Casey"] });
  });
});
