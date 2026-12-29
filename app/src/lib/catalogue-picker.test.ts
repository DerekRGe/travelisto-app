import { describe, expect, it } from "vitest";
import type { CatalogPlace } from "@/shared/catalogue";
import { initialPicker, kindOfRow, linkedValues, ownedByCatalogue, type PickerState, pickerReducer, positionOf, publicFacts, searchUrl, unlinkedValues, whyNotAddable } from "./catalogue-picker";

const PLACE: CatalogPlace = { id: "cp-0a1b2c3d4e", kind: "restaurant", name_en: "Shared Fish Shack", name_local: "Barraca", address_local: "9 Pier Road", lat: 38.6, lng: -8.3 };
const row = (extra: Record<string, string> = {}): Record<string, string> => ({ name_en: "Grelhados do Largo", lat: "38.5988", lng: "-8.2988", address_local: "Quay Street", notes: "private note", status: "chosen", est_local: "20", ...extra });

describe("what a search asks", () => {
  it("filters to the row's kind and goes near its position", () => {
    expect(searchUrl("fish", { kind: "restaurant", near: { lat: 1.5, lng: -2 } })).toBe("/api/catalogue/places?q=fish&kind=restaurant&near=1.5%2C-2&limit=10");
    expect(searchUrl("  ", {})).toBe("/api/catalogue/places?limit=10");
  });
  it("reads a position only when both numbers are in range", () => {
    expect(positionOf({ lat: "38.5", lng: "-8.2" })).toEqual({ lat: 38.5, lng: -8.2 });
    expect(positionOf({ lat: "", lng: "-8.2" })).toBeUndefined();
    expect(positionOf({ lat: "91", lng: "0" })).toBeUndefined();
    expect(positionOf({ lat: "abc", lng: "0" })).toBeUndefined();
  });
  it("takes the kind from the collection (kindFor)", () => {
    expect(kindOfRow("restaurants", row())).toBe("restaurant");
    expect(kindOfRow("hotels", row())).toBe("stay");
    expect(kindOfRow("experiences", row({ kind: "sight" }))).toBe("sight");
    expect(kindOfRow("transport", row())).toBeUndefined();
  });
});

describe("what adding a place may send", () => {
  it("is the public facts of the row and nothing a traveler typed beside them", () => {
    const made = publicFacts("restaurants", row({ price_local_pp: "15-25", date: "2027-02-09", reason: "private reason", suggested_by: "someone" }));
    expect(made.ok).toBe(true);
    if (!made.ok) throw new Error("the row's public facts should have been made");
    expect(made.place).toEqual({ kind: "restaurant", name_en: "Grelhados do Largo", address_local: "Quay Street", lat: 38.5988, lng: -8.2988 });
  });
  it("says why a row cannot be added yet", () => {
    expect(whyNotAddable("restaurants", row())).toBeUndefined();
    expect(whyNotAddable("restaurants", row({ name_en: " " }))).toBe("no-name");
    expect(whyNotAddable("restaurants", row({ lat: "" }))).toBe("no-position");
    expect(whyNotAddable("restaurants", row({ name_en: "x".repeat(200) }))).toBe("invalid");
  });
});

describe("what linking does to a form", () => {
  it("sets the link and takes the catalogue's facts where it has them, leaving everything else", () => {
    const v = linkedValues("restaurants", row({ name_local: "Mine" }), PLACE);
    expect(v).toMatchObject({ catalog_id: PLACE.id, name_en: "Shared Fish Shack", name_local: "Barraca", address_local: "9 Pier Road", lat: "38.6", lng: "-8.3", notes: "private note", status: "chosen", est_local: "20" });
  });
  it("keeps the row's own value where the catalogue has none, and a destination takes no address", () => {
    const bare = { id: PLACE.id, kind: "destination", name_en: "Town", lat: 1, lng: 2 } as CatalogPlace;
    expect(linkedValues("restaurants", row({ name_local: "Mine" }), bare).name_local).toBe("Mine");
    expect(linkedValues("destinations", row(), PLACE).address_local).toBe("Quay Street");
  });
  it("locks the fields the catalogue owns, and none for a collection that cannot link", () => {
    expect(ownedByCatalogue("restaurants")).toEqual(["name_en", "name_local", "address_local", "lat", "lng"]);
    expect(ownedByCatalogue("destinations")).not.toContain("address_local");
    expect(ownedByCatalogue("transport")).toEqual([]);
    expect(ownedByCatalogue(undefined)).toEqual([]);
  });
  it("unlinking clears the link and keeps what the form holds", () => {
    expect(unlinkedValues(linkedValues("restaurants", row(), PLACE))).toMatchObject({ catalog_id: "", name_en: "Shared Fish Shack" });
  });
});

describe("the picker's state", () => {
  const run = (...actions: Parameters<typeof pickerReducer>[1][]): PickerState => actions.reduce(pickerReducer, initialPicker);
  const place = { ...PLACE, photo: null };

  it("opens with the row's name and closes back to nothing, keeping the kind choice", () => {
    const open = run({ type: "open", query: "fish" });
    expect(open).toMatchObject({ open: true, query: "fish" });
    expect(pickerReducer({ ...open, anyKind: true, results: [place] }, { type: "close" })).toEqual({ ...initialPicker, anyKind: true });
  });
  it("shows what a search found, and what a search that could not be made says", () => {
    expect(run({ type: "open", query: "a" }, { type: "searching" }, { type: "found", results: [place] })).toMatchObject({ searching: false, results: [place] });
    const failed = run({ type: "open", query: "a" }, { type: "searching" }, { type: "failed", failure: "offline" });
    expect(failed).toMatchObject({ searching: false, failure: "offline" });
    expect(run({ type: "open", query: "a" }, { type: "failed", failure: "offline" }, { type: "searching" }).failure).toBeUndefined();
  });
  it("asks to confirm adding only after a search found nothing", () => {
    expect(run({ type: "open", query: "a" }, { type: "confirm" }).confirming).toBe(false);
    expect(run({ type: "open", query: "a" }, { type: "found", results: [place] }, { type: "confirm" }).confirming).toBe(false);
    const asking = run({ type: "open", query: "a" }, { type: "found", results: [] }, { type: "confirm" });
    expect(asking.confirming).toBe(true);
    expect(pickerReducer(asking, { type: "cancel-confirm" }).confirming).toBe(false);
    // typing again withdraws the question: the words changed, so the answer may too
    expect(pickerReducer(asking, { type: "query", query: "b" }).confirming).toBe(false);
  });
  it("keeps the list while the words change, and reports a failed add without closing", () => {
    const typed = pickerReducer(run({ type: "open", query: "a" }, { type: "found", results: [place] }), { type: "query", query: "ab" });
    expect(typed.results).toEqual([place]);
    const failed = run({ type: "open", query: "a" }, { type: "found", results: [] }, { type: "confirm" }, { type: "adding" }, { type: "add-failed", failure: "failed" });
    expect(failed).toMatchObject({ open: true, adding: false, addFailure: "failed" });
  });
});
