/**
 * Every field of the plan has a name in both languages (roadmap 3.13). The test walks the zod schemas the plan is written through
 * (src/shared/schema.ts, and the three small ones the write routes add in worker/plan/collections.ts), collects every field name at any
 * depth, and fails on one the catalogue does not name, so a new column cannot ship unlabeled. The catalogue is `planFields`
 * (src/i18n/en/planFields.ts and es-MX): one label per field NAME, read by the History page and the plan edit forms (src/lib/plan-fields.ts).
 */
import { describe, expect, it } from "vitest";
import { planFields as en } from "../src/i18n/en/planFields";
import { planFields as esMX } from "../src/i18n/es-MX/planFields";
import * as schema from "../src/shared/schema";
import { Alias, PageData, RetiredFact } from "../worker/plan/collections";

interface Def {
  shape?: Record<string, unknown>;
  element?: unknown;
  innerType?: unknown;
  in?: unknown;
  out?: unknown;
  options?: unknown[];
  left?: unknown;
  right?: unknown;
  schema?: unknown;
}
const defOf = (s: unknown): Def => ((s as { _zod?: { def?: Def } } | null)?._zod?.def ?? {}) as Def;

/** Every key of every object schema inside `s`, however it is wrapped (optional, array, preprocess, union, refine). */
function fieldsOf(s: unknown, into = new Set<string>(), seen = new Set<unknown>()): Set<string> {
  if (!s || typeof s !== "object" || seen.has(s)) return into;
  seen.add(s);
  const def = defOf(s);
  if (def.shape) for (const [k, v] of Object.entries(def.shape)) {
    into.add(k);
    fieldsOf(v, into, seen);
  }
  for (const child of [def.element, def.innerType, def.in, def.out, def.left, def.right, def.schema, ...(def.options ?? [])]) fieldsOf(child, into, seen);
  return into;
}

/** The schemas a plan row, day, page or change set is written through. The family projection (`Family*`) is derived from these and is not written to. */
const PLAN_SCHEMAS: Record<string, unknown> = {
  Destination: schema.Destination,
  Hotel: schema.Hotel,
  Restaurant: schema.Restaurant,
  Shop: schema.Shop,
  Experience: schema.Experience,
  TransportLeg: schema.TransportLeg,
  Place: schema.Place,
  PrepTask: schema.PrepTask,
  PrepTip: schema.PrepTip,
  ImageRow: schema.ImageRow,
  BudgetRow: schema.BudgetRow,
  DayFrontMatter: schema.DayFrontMatter,
  DayStop: schema.DayStop,
  ChangesetFrontMatter: schema.ChangesetFrontMatter,
  Alias,
  RetiredFact,
  PageData,
};

/** Names the change log shows that are not columns of a schema: the stored row's own parts (worker/plan/history.ts `flat`). */
const VIEW_KEYS = ["kind", "name", "body", "updated"];

describe("the plan's field labels", () => {
  const all = new Set<string>(VIEW_KEYS);
  for (const [name, s] of Object.entries(PLAN_SCHEMAS)) for (const f of fieldsOf(s)) all.add(f);

  it("the walk finds the fields (a schema changed shape would otherwise pass with nothing to check)", () => {
    expect(PLAN_SCHEMAS.Hotel && fieldsOf(PLAN_SCHEMAS.Hotel).size).toBeGreaterThan(20);
    for (const name of Object.keys(PLAN_SCHEMAS)) expect(fieldsOf(PLAN_SCHEMAS[name]).size, name).toBeGreaterThan(1);
    for (const f of ["name_en", "stops", "options", "tldr", "alias", "pattern", "permission", "check_in"]) expect(all.has(f), f).toBe(true);
  });

  it("every field has a label in English", () => {
    const missing = [...all].filter((f) => !(en as Record<string, string>)[f]?.trim());
    expect(missing, `add these to src/i18n/en/planFields.ts (and es-MX): ${missing.join(", ")}`).toEqual([]);
  });

  it("every field has a label in Mexican Spanish", () => {
    const missing = [...all].filter((f) => !(esMX as Record<string, string>)[f]?.trim());
    expect(missing, `add these to src/i18n/es-MX/planFields.ts: ${missing.join(", ")}`).toEqual([]);
  });

  it("the two languages name the same fields, and nothing is labeled that no schema has", () => {
    expect(Object.keys(esMX).sort()).toEqual(Object.keys(en).sort());
    const stale = Object.keys(en).filter((k) => !all.has(k));
    expect(stale, `no schema has these fields any more: remove them from both planFields files`).toEqual([]);
  });

  it("a label never says vote", () => {
    for (const label of [...Object.values(en), ...Object.values(esMX)]) expect(label).not.toMatch(/\bvot/i);
  });
});
