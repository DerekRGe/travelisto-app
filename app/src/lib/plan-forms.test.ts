import { describe, expect, it } from "vitest";
import type { Field } from "./plan-fields";
import { changedFields, freeId, rowFromValues, slugify, sortProblems, valuesFromRow, wrongFields } from "./plan-forms";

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

describe("what a form finds wrong before the server is asked", () => {
  const field = (key: string, control: string, more: object = {}) => ({ key, control, required: false, ...more }) as never;
  const stop = [field("time", "time"), field("end", "time")];
  it("refuses an impossible time and an end that is not after its start, and takes words and a loose time", () => {
    expect(wrongFields(stop, { time: "25:99", end: "" })).toEqual({ time: "time" });
    expect(wrongFields(stop, { time: "18:00", end: "17:00" })).toEqual({ end: "endFirst" });
    expect(wrongFields(stop, { time: "evening", end: "20:00" })).toEqual({ end: "endTime" });
    for (const time of ["evening", "~18:00", "09:00"]) expect(wrongFields(stop, { time, end: "" })).toEqual({});
  });
  it("refuses a link that is no link, a number that is none, and dates the wrong way round", () => {
    expect(wrongFields([field("url", "url")], { url: "ask at the desk" })).toEqual({ url: "url" });
    expect(wrongFields([field("link", "url")], { link: "/prepare/money" })).toEqual({});
    expect(wrongFields([field("nights", "number"), field("lat", "number")], { nights: "-3", lat: "abc" })).toEqual({ nights: "whole", lat: "number" });
    const stay = [field("check_in", "date"), field("check_out", "date")];
    expect(wrongFields(stay, { check_in: "2027-02-10", check_out: "2027-02-10" })).toEqual({ check_out: "dateFirst" });
    expect(wrongFields(stay, { check_in: "2027-02-10", check_out: "2027-02-11" })).toEqual({});
  });
  it("never stops a change over an old value that was already there", () => {
    expect(wrongFields([field("url", "url"), field("notes", "text")], { url: "ask at the desk", notes: "new" }, { url: "ask at the desk", notes: "" })).toEqual({});
  });
  it("a field that may be blank is stored empty, so a new row has the key the schema wants", () => {
    expect(rowFromValues([field("name_local", "text", { blank: true })], { name_local: "" })).toEqual({ name_local: "" });
  });
});
