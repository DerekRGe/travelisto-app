import { describe, expect, it } from "vitest";
import { canonicalJson, diffChange, diffStops, LONG } from "./diff";

const J = JSON.stringify;
const item = (data: Record<string, unknown>) => J({ kind: "restaurant", data });

describe("canonicalJson", () => {
  it("is the same for the same record in any key order", () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { y: 1, x: 2 }], c: 3 } })).toBe(canonicalJson({ a: { c: 3, d: [1, { x: 2, y: 1 }] }, b: 1 }));
  });
});

describe("a row's fields", () => {
  it("names the changed field with its old and new value, and nothing else", () => {
    const d = diffChange("plan_items", "r1", "change", item({ id: "r1", name_en: "A", city: "x" }), item({ id: "r1", name_en: "B", city: "x" }));
    expect(d).toEqual({ kind: "row", itemKind: "restaurant", label: "B", fields: [{ field: "name_en", op: "changed", from: "A", to: "B" }] });
  });

  it("reports a field added and one removed", () => {
    const d = diffChange("plan_items", "r1", "change", item({ id: "r1", note: "n" }), item({ id: "r1", price: "9" }));
    expect(d.kind === "row" && d.fields).toEqual([
      { field: "price", op: "added", to: "9" },
      { field: "note", op: "removed", from: "n" },
    ]);
  });

  it("reports long text as changed with both lengths, never the text", () => {
    const long = "x".repeat(LONG + 1);
    const d = diffChange("plan_items", "r1", "change", item({ id: "r1", about: "short" }), item({ id: "r1", about: long }));
    expect(d.kind === "row" && d.fields).toEqual([{ field: "about", op: "changed", long: { from: 5, to: LONG + 1 } }]);
    expect(J(d)).not.toContain(long);
  });

  it("treats a page's body as long however short, and ignores the day it last changed", () => {
    const view = (body: string, updated: string) => J({ data: { title: "T" }, body, updated });
    const d = diffChange("plan_pages", "p", "change", view("one", "2026-12-25"), view("three", "2026-12-26"));
    expect(d.kind === "row" && d.fields).toEqual([{ field: "body", op: "changed", long: { from: 3, to: 5 } }]);
    expect(diffChange("plan_pages", "p", "change", view("same", "2026-12-25"), view("same", "2026-12-26"))).toMatchObject({ fields: [] });
  });

  it("ignores key order inside a value", () => {
    const d = diffChange("plan_items", "r1", "change", item({ id: "r1", tags: { a: 1, b: 2 } }), item({ id: "r1", tags: { b: 2, a: 1 } }));
    expect(d).toMatchObject({ fields: [] });
  });

  it("an added or removed row carries its label and no fields", () => {
    expect(diffChange("plan_items", "r1", "add", null, item({ id: "r1", name_en: "New" }))).toEqual({ kind: "row", itemKind: "restaurant", label: "New", fields: [] });
    expect(diffChange("plan_items", "r1", "remove", item({ id: "r1", name_en: "Old" }), null)).toMatchObject({ label: "Old", fields: [] });
  });
});

describe("a day's stops", () => {
  const stop = (title: string, extra: Record<string, unknown> = {}) => ({ title, ...extra });
  const day = (stops: unknown[], title = "Day") => J({ data: { date: "2027-02-10", title, stops }, body: "" });

  it("finds a stop added, one removed and one changed", () => {
    const before = [stop("Dinner", { ref: "r1", time: "19:00" }), stop("Walk", { ref: "p1" })];
    const after = [stop("Dinner", { ref: "r1", time: "19:30" }), stop("Museum", { ref: "m1" })];
    expect(diffStops(before, after)).toEqual([
      { op: "changed", title: "Dinner", ref: "r1", fields: [{ field: "time", op: "changed", from: "19:00", to: "19:30" }] },
      { op: "added", title: "Museum", ref: "m1", to: 2 },
      { op: "removed", title: "Walk", ref: "p1", from: 2 },
    ]);
  });

  it("a stop that only moved is moved, once, and the stops it passed are not", () => {
    const [a, b, c, d] = ["a", "b", "c", "d"].map((r) => stop(r.toUpperCase(), { ref: r }));
    expect(diffStops([a, b, c, d], [b, c, d, a])).toEqual([{ op: "moved", title: "A", ref: "a", from: 1, to: 4 }]);
  });

  it("follows a stop with no ref by its title, and numbers a repeat", () => {
    expect(diffStops([stop("Tea"), stop("Tea")], [stop("Tea"), stop("Tea"), stop("Tea")])).toEqual([{ op: "added", title: "Tea", to: 3 }]);
  });

  it("the day's own fields are reported apart from its stops", () => {
    const d = diffChange("plan_days", "2027-02-10", "change", day([stop("A", { ref: "a" })], "Old"), day([stop("A", { ref: "a" }), stop("B", { ref: "b" })], "New"));
    expect(d).toEqual({ kind: "row", label: "New", fields: [{ field: "title", op: "changed", from: "Old", to: "New" }], stops: [{ op: "added", title: "B", ref: "b", to: 2 }] });
  });
});

describe("a whole-plan line and an order line", () => {
  it("a replacement is the count of each part, before and after", () => {
    const d = diffChange("plan", "*", "change", J({ items: 3, days: 1 }), J({ items: 5, days: 1, pages: 2 }));
    expect(d).toEqual({
      kind: "counts",
      parts: [
        { part: "items", from: 3, to: 5 },
        { part: "days", from: 1, to: 1 },
        { part: "pages", from: 0, to: 2 },
      ],
    });
  });

  it("an order change says how many places moved", () => {
    expect(diffChange("plan_items", "order:restaurants", "change", J(["a", "b", "c"]), J(["a", "c", "b"]))).toEqual({ kind: "order", collection: "restaurants", moved: 2 });
  });
});

describe("the people a change names", () => {
  const names = { lookup: (id: string) => ({ "id-b": "Blair", "id-c": "Casey" })[id], someone: "someone" };

  it("is judged on the ids and shown as names: a list reads as names, an id nobody knows as the neutral word, never the id", () => {
    const d = diffChange("plan_prep_tasks", "t1", "change", J({ data: { id: "t1", who: "id-b" } }), J({ data: { id: "t1", who: "id-b+id-c+id-gone" } }), names);
    expect(d.kind === "row" && d.fields).toEqual([{ field: "who", op: "changed", from: "Blair", to: "Blair, Casey, someone" }]);
  });

  it("leaves the reserved words as words, and a leg's travelers and a tip's added_by the same way", () => {
    const leg = diffChange("plan_items", "tr", "change", J({ kind: "transport", data: { id: "tr", travelers: "all", suggested_by: "triage" } }), J({ kind: "transport", data: { id: "tr", travelers: "id-c", suggested_by: "id-b" } }), names);
    expect(leg.kind === "row" && leg.fields).toEqual([
      { field: "travelers", op: "changed", from: "all", to: "Casey" },
      { field: "suggested_by", op: "changed", from: "triage", to: "Blair" },
    ]);
    const tip = diffChange("plan_prep_tips", "p", "change", J({ data: { id: "p" } }), J({ data: { id: "p", added_by: "id-c" } }), names);
    expect(tip.kind === "row" && tip.fields).toEqual([{ field: "added_by", op: "added", to: "Casey" }]);
  });

  it("names a stop's group too, and a field that is not a person's is left alone", () => {
    const before = J({ data: { date: "2027-02-10", stops: [{ title: "Walk", ref: "w", group: "id-b" }] } });
    const after = J({ data: { date: "2027-02-10", stops: [{ title: "Walk", ref: "w", group: "id-b+id-c", time: "09:00" }] } });
    const d = diffChange("plan_days", "2027-02-10", "change", before, after, names);
    expect(d.kind === "row" && d.stops).toEqual([
      { op: "changed", title: "Walk", ref: "w", fields: [{ field: "group", op: "changed", from: "Blair", to: "Blair, Casey" }, { field: "time", op: "added", to: "09:00" }] },
    ]);
  });

  it("without names, the ids are as stored", () => {
    const d = diffChange("plan_prep_tasks", "t1", "change", J({ data: { who: "id-b" } }), J({ data: { who: "id-c" } }));
    expect(d.kind === "row" && d.fields).toEqual([{ field: "who", op: "changed", from: "id-b", to: "id-c" }]);
  });
});
