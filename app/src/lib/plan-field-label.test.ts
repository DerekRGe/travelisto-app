/** What a proposal's "What changes" line says for a field: a human label in both languages, never the plan's column key. */
import { describe, expect, it } from "vitest";
import { en } from "@/i18n/en";
import { esMX } from "@/i18n/es-MX";
import { changeFieldLabel } from "./plan-field-label";
import { COLLECTIONS, DAY_FIELDS, STOP_FIELDS } from "./plan-fields";

/** Every field a proposal can name: a column of any plan row, and a day's front matter (a stop's too: its `to` may name one). */
const FIELDS = [...new Set([...COLLECTIONS.flatMap((c) => c.fields.map((f) => f.key)), ...DAY_FIELDS.map((f) => f.key), ...STOP_FIELDS.map((f) => f.key)])];

describe("the labels a change shows", () => {
  it.each([
    ["English", en.planFields],
    ["Spanish", esMX.planFields],
  ] as const)("%s: every field of the plan has a label, and no label is a column key", (_lang, labels) => {
    const map = labels as Record<string, string>;
    for (const key of FIELDS) {
      const label = map[key]?.trim();
      expect(label, `no ${_lang} label for the plan field "${key}": add it to src/i18n/en/planFields.ts and es-MX/planFields.ts`).toBeTruthy();
      expect(label, `the ${_lang} label for "${key}" is the key itself`).not.toContain("_");
    }
  });

  it("reads a field through the catalogue, and gives nothing for a key it does not know (the card then leaves the field out)", () => {
    expect(changeFieldLabel("check_in")).toBe("check-in date");
    expect(changeFieldLabel("overnight")).toBeTruthy();
    expect(changeFieldLabel("no_such_column")).toBeUndefined();
  });
});
