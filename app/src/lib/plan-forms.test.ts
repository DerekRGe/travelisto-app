import { describe, expect, it } from "vitest";
import type { Field } from "./plan-fields";
import { changedFields, freeId, rowFromValues, slugify, sortProblems, valuesFromRow } from "./plan-forms";

const fields: Field[] = ["id", "name_en", "notes", "lat"].map((key) => ({ key, control: "text", required: key === "name_en" }));

describe("a form and its row", () => {
  it("every field has a text, empty when the row has none", () => {
    expect(valuesFromRow(fields, { id: "a", name_en: "A", extra: "x" })).toEqual({ id: "a", name_en: "A", notes: "", lat: "" });
    expect(valuesFromRow(fields, undefined)).toEqual({ id: "", name_en: "", notes: "", lat: "" });
  });

  it("a new row leaves out what was not filled in", () => {
    expect(rowFromValues(fields, { id: "a", name_en: " A ", notes: "", lat: "" })).toEqual({ id: "a", name_en: "A" });
  });

  it("an existing row keeps a field it had, even cleared, and a column the form does not show", () => {
    expect(rowFromValues(fields, { id: "a", name_en: "A", notes: "", lat: "1" }, { id: "a", name_en: "A", notes: "old", other: "kept" })).toEqual({ id: "a", name_en: "A", notes: "", lat: "1", other: "kept" });
  });

  it("says which fields differ between two rows", () => {
    expect(changedFields(fields, { id: "a", name_en: "A" }, { id: "a", name_en: "B", notes: "n" })).toEqual(["name_en", "notes"]);
  });
});

describe("the server's refusal, put back on the form", () => {
  const known = (p: string) => ["lat", "name_en"].includes(p) || /^stops\.\d+\./.test(p);

  it("a message goes to the field it names, a rule across fields to the top", () => {
    const r = sortProblems(["lat: Too big: expected number to be <=90", "record: chosen hotels need check_in and check_out (the stay's dates)", "stops.1.time: use 24h HH:MM", "mystery: isn't in the schema"], known);
    expect(r.byField).toEqual({ lat: "Too big: expected number to be <=90", "stops.1.time": "use 24h HH:MM" });
    expect(r.general).toEqual(["chosen hotels need check_in and check_out (the stay's dates)", "mystery: isn't in the schema"]);
  });

  it("two messages on one field are both kept", () => {
    expect(sortProblems(["lat: a", "lat: b"], known).byField.lat).toBe("a; b");
  });
});

describe("short names", () => {
  it("are made from a name, plain and short", () => {
    expect(slugify("Café de la Paix!")).toBe("cafe-de-la-paix");
    expect(slugify("  --  ")).toBe("");
  });

  it("are made different from the ones in use", () => {
    expect(freeId("Fish Shack", new Set())).toBe("fish-shack");
    expect(freeId("Fish Shack", new Set(["fish-shack", "fish-shack-2"]))).toBe("fish-shack-3");
    expect(freeId("", new Set())).toBe("new");
  });
});
