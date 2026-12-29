/**
 * People in the plan (roadmap 3.11), the build side: the schema checks the shape, `buildPlan`'s `people` option checks every person field against the
 * roster with the sentence the write routes use, and no plan field of the fixture, or of a bundle built from it, holds a sample account's display name.
 */
import { describe, expect, it } from "vitest";
import { buildPlan } from "../src/shared/plan/build";
import { notOnTripMessage, parsePeople, PERSON_FIELDS, type PersonField } from "../src/shared/plan/people";
import type { PlanSource } from "../src/shared/plan/source";
import { SEED_PEOPLE } from "../src/test/seed-people";
import { FIXTURE_ROOT } from "./content-root";
import { readPlanFolder } from "./plan-folder";

const fixture = (): PlanSource => readPlanFolder(FIXTURE_ROOT);
const opts = { generatedAt: new Date(0).toISOString() };
const everyone = new Set(SEED_PEOPLE.map((p) => p.id));
const NAMES = new Set(SEED_PEOPLE.map((p) => p.name.toLowerCase()));

/** Every person field of a source (as written) with where it is, to scan. */
function personValues(source: PlanSource): { at: string; field: PersonField; value: string }[] {
  const out: { at: string; field: PersonField; value: string }[] = [];
  const rows = (file: string, rs: Record<string, string>[], fields: PersonField[]) => rs.forEach((r, i) => fields.forEach((f) => r[f] && out.push({ at: `${file}:${i + 2}`, field: f, value: r[f] })));
  for (const [coll, t] of Object.entries(source.items)) rows(t.file, t.rows, coll === "transport" ? ["suggested_by", "travelers"] : ["suggested_by"]);
  rows(source.prepTasks.file, source.prepTasks.rows, ["who"]);
  rows(source.prepTips.file, source.prepTips.rows, ["added_by"]);
  for (const d of source.days) for (const s of (d.data.stops as { group?: string }[]) ?? []) if (s.group) out.push({ at: d.name, field: "group", value: s.group });
  return out;
}

describe("the fixture plan names people by account id", () => {
  it("holds no display name of a sample account in any person field, and every person is a sample account or a reserved word", () => {
    const values = personValues(fixture());
    expect(values.length).toBeGreaterThan(10);
    expect(values.flatMap((v) => parsePeople(v.value))).not.toHaveLength(0);
    for (const { at, field, value } of values) {
      for (const token of parsePeople(value)) {
        expect(NAMES.has(token.toLowerCase()), `${at} ${field} holds a display name: ${token}. A person is an account id (src/test/seed-people.ts).`).toBe(false);
        expect(everyone.has(token) || PERSON_FIELDS[field].words.includes(token), `${at} ${field}: ${token}`).toBe(true);
      }
    }
  });

  it("builds with the roster, and without one (the shape only)", () => {
    expect(buildPlan(fixture(), { ...opts, people: everyone }).errors).toEqual([]);
    expect(buildPlan(fixture(), opts).errors).toEqual([]);
  });

  it("publishes ids, never a name, in the files it builds", () => {
    const built = buildPlan(fixture(), { ...opts, people: everyone });
    const text = built.files!.content + built.files!.private + built.files!.family;
    const fields = /"(suggested_by|travelers|who|group|added_by)":"([^"]*)"/g;
    const found = [...text.matchAll(fields)];
    expect(found.length).toBeGreaterThan(10);
    expect(found).not.toHaveLength(0);
    expect(found.flatMap(([, , value]) => parsePeople(value))).not.toHaveLength(0);
    for (const [, field, value] of found) for (const t of parsePeople(value)) expect(NAMES.has(t.toLowerCase()), `${field} holds a display name: ${t}`).toBe(false);
  });
});

describe("the cross-check against the roster", () => {
  it("names the field, the row and the person when someone is not on the trip, in each of the five fields", () => {
    const s = fixture();
    s.items.restaurants.rows[0].suggested_by = "seed-zed";
    s.items.transport.rows[0].travelers = "seed-blair+seed-vo";
    s.prepTasks.rows[0].who = "seed-xu";
    s.prepTips.rows[0].added_by = "seed-wu";
    s.days[0].data = { ...s.days[0].data, stops: (s.days[0].data.stops as object[]).map((x, i) => (i === 0 ? { ...x, group: "seed-vi" } : x)) };
    const errors = buildPlan(s, { ...opts, people: everyone }).errors.join("\n");
    for (const [field, who] of [["suggested_by", "seed-zed"], ["travelers", "seed-vo"], ["who", "seed-xu"], ["added_by", "seed-wu"], ["group", "seed-vi"]] as const) expect(errors, field).toContain(notOnTripMessage(field, who));
    expect(errors).toContain("data/restaurants.csv:2");
    expect(errors).toContain("data/transport.csv:2");
    expect(errors).toContain("itinerary/days/");
    // Without a roster the shape alone is checked: the same plan builds.
    expect(buildPlan(s, opts).errors).toEqual([]);
  });

  it("a former member and a placeholder pass when they are on the roster given, or are placeholders", () => {
    const s = fixture();
    s.prepTasks.rows[0].who = "seed-blair+ghost:Dana";
    expect(buildPlan(s, { ...opts, people: everyone }).errors).toEqual([]);
    expect(buildPlan(s, { ...opts, people: new Set(["seed-blair", "seed-alex"]) }).errors).toEqual([]);
    expect(buildPlan(s, { ...opts, people: new Set(["seed-casey"]) }).errors.join("\n")).toContain(notOnTripMessage("who", "seed-blair"));
  });

  it("a name in a field is a shape-only pass (it looks like an id) but fails the roster, with the sentence that says it is a name", () => {
    const s = fixture();
    s.prepTasks.rows[0].who = "alex";
    const errors = buildPlan(s, { ...opts, people: everyone }).errors.join("\n");
    expect(errors).toContain(notOnTripMessage("who", "alex"));
    expect(errors).toContain("not a name");
  });

  it("the schema refuses a value that cannot be an id, with or without a roster", () => {
    const s = fixture();
    s.items.transport.rows[0].travelers = "Blair, Casey";
    s.prepTasks.rows[0].who = "blair casey";
    const errors = buildPlan(s, opts).errors.join("\n");
    expect(errors).toContain("travelers holds");
    expect(errors).toContain("who holds");
  });
});
