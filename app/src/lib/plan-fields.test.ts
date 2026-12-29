import { describe, expect, it } from "vitest";
import { z } from "zod";
import { en } from "@/i18n/en";
import { esMX } from "@/i18n/es-MX";
import { formFieldLabel } from "./plan-field-label";
import { ChangesetFrontMatter, DayFrontMatter, DayStop, PrepTopic, Restaurant } from "@/shared/schema";
import { CHANGESET_FIELDS, COLLECTIONS, DAY_FIELDS, describe as describeFields, fieldsOf, missingFromSchema, notInDescription, OPTION_FIELDS, PAGE_FIELDS, PAGE_SECTIONS, pageFields, schemaShape, STOP_FIELDS } from "./plan-fields";

/** Every part of the plan that has a schema, with the descriptions that must cover it. */
const SCHEMAS = [
  ...COLLECTIONS.filter((c) => c.schema && c.fields.length).map((c) => ({ name: c.id, schema: c.schema, specs: c.fields })),
  { name: "day", schema: DayFrontMatter, specs: DAY_FIELDS },
  { name: "stop", schema: DayStop, specs: STOP_FIELDS },
  { name: "changeset", schema: ChangesetFrontMatter, specs: CHANGESET_FIELDS },
  { name: "changeset option", schema: schemaShape(ChangesetFrontMatter).options, specs: OPTION_FIELDS },
];

describe("the field descriptions cover the schemas", () => {
  it.each(SCHEMAS)("$name: every column of the schema has a field, and every field is a column", ({ schema, specs }) => {
    // A schema that gains a column fails the first line; one that loses a column fails the second. Add or remove it in lib/plan-fields.ts
    // and give it words in src/i18n/en/planEdit.ts and es-MX/planEdit.ts.
    expect(notInDescription(specs, schema), "columns no form shows").toEqual([]);
    expect(missingFromSchema(specs, schema), "fields the schema does not have").toEqual([]);
  });

  it("notices a column added to a schema, and one taken away", () => {
    const grown = z.object({ a: z.string(), b: z.string() });
    expect(notInDescription([{ key: "a" }], grown)).toEqual(["b"]);
    expect(missingFromSchema([{ key: "a" }, { key: "gone" }], grown)).toEqual(["gone"]);
  });

  it("a field is named once in a form", () => {
    for (const { name, specs } of SCHEMAS) expect(new Set(specs.map((s) => s.key)).size, name).toBe(specs.length);
  });

  it("every collection that is a flat row has a schema and fields, and the others are described by their own parts", () => {
    for (const c of COLLECTIONS) {
      if (["day", "page", "changeset", "note"].includes(c.shape)) expect(c.fields, c.id).toEqual([]);
      else expect(c.fields.length, c.id).toBeGreaterThan(0);
    }
  });

  it("the page's front matter has the fields the builder reads, and its choices", () => {
    expect(PAGE_FIELDS.map((f) => f.key)).toEqual(["title", "section", "group", "order", "icon", "summary", "topic", "tldr"]);
    const fields = pageFields();
    expect(fields.find((f) => f.key === "section")?.options).toEqual([...PAGE_SECTIONS]);
    expect(fields.find((f) => f.key === "topic")?.options).toEqual(PrepTopic.options);
  });
});

describe("what the schema says is not repeated in the description", () => {
  it("choices and required come from the schema", () => {
    const restaurant = fieldsOf(COLLECTIONS.find((c) => c.id === "restaurants") as (typeof COLLECTIONS)[number]);
    const by = Object.fromEntries(restaurant.map((f) => [f.key, f]));
    expect(by.tier.options).toContain("street-food");
    expect(by.tier.control).toBe("select");
    expect(by.meal.options).toEqual(["breakfast", "lunch", "dinner", "snack"]);
    expect(by.needs_booking.options).toEqual(["yes", "no"]);
    expect(by.status.control).toBe("status");
    expect(by.status.options).toContain("rejected");
    expect(by.name_en.required).toBe(true);
    expect(by.notes.required).toBe(false);
    expect(by.date.control).toBe("date");
    expect(by.lat.control).toBe("number");
  });

  it("a field the schema does not have is left out; the catalogue's field is there where the schema has it (roadmap 3.5)", () => {
    const fields = describeFields([{ key: "name_en" }, { key: "catalog_id" }, { key: "nonsense" }], Restaurant);
    expect(fields.map((f) => f.key)).toEqual(["name_en", "catalog_id"]);
    const of = (id: string) => fieldsOf(COLLECTIONS.find((c) => c.id === id) as (typeof COLLECTIONS)[number]);
    expect(of("restaurants").some((f) => f.key === "catalog_id")).toBe(true);
    expect(of("transport").some((f) => f.key === "catalog_id")).toBe(false); // a leg links to no place
  });

  it("a day's status is a plain choice, not the buttons of a decided item", () => {
    const status = describeFields(DAY_FIELDS, DayFrontMatter).find((f) => f.key === "status");
    expect(status?.control).toBe("select");
    expect(status?.options).toEqual(["idea", "planned", "booked", "confirmed"]);
  });
});

describe("every field has words in both languages", () => {
  const keys = new Set<string>();
  for (const { specs } of SCHEMAS) for (const s of specs) keys.add(s.key);
  for (const s of PAGE_FIELDS) keys.add(s.key);

  it.each([
    ["en", en.planEdit, en.planFields],
    ["es-MX", esMX.planEdit, esMX.planFields],
  ] as const)("%s: a form takes its labels from planFields (scripts/plan-fields.test.ts walks the schemas themselves)", (_lang, planEdit, planFields) => {
    const labels = planFields as Record<string, string>;
    expect(keys).not.toHaveLength(0);
    for (const k of keys) {
      if (k === "stops" || k === "options") continue;
      expect(labels[k]?.trim(), `a planFields label for ${k}: add it to src/i18n/en/planFields.ts and es-MX/planFields.ts`).toBeTruthy();
    }
    // What planEdit.fields keeps is a form's own wording for a field: each must still belong to a field some form has.
    expect(Object.keys(planEdit.fields)).not.toHaveLength(0);
    for (const k of Object.keys(planEdit.fields)) expect(keys.has(k.split(".").pop() as string), `planEdit.fields.${k} is not a field of any form: remove it`).toBe(true);
    for (const c of COLLECTIONS) {
      expect(planEdit.collections[c.id], c.id).toBeTruthy();
      expect(planEdit.singular[c.id], c.id).toBeTruthy();
      expect(planEdit.blurbs[c.id], c.id).toBeTruthy();
      // The hub's count says what it counts ("12 places"): one noun for one, one for many.
      expect(planEdit.units[c.id]?.every((w) => w.trim()), `${c.id} needs a unit [one, many] in src/i18n/en/planEdit.ts and es-MX/planEdit.ts`).toBe(true);
    }
  });

  it("a form label is the catalogue's label with a capital", () => {
    expect(formFieldLabel("name_en")).toBe("Name");
    expect(formFieldLabel("check_in")).toBe("Check-in date");
  });

  it("the choices a form offers have a word, or read as they are written", () => {
    // Not every enum value needs a word (a tier "local" reads as it is); the ones the buttons and chips show must have one.
    for (const v of ["suggested", "shortlisted", "chosen", "rejected", "active", "yes", "no", "planned"]) {
      expect(en.planEdit.options[v], v).toBeTruthy();
      expect(esMX.planEdit.options[v], v).toBeTruthy();
    }
  });
});
