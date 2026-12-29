/**
 * One word per thing in Spanish (design review W-F28, O-F24, roadmap D.3): bookings are "reservaciones", never "reservas", and the
 * owner is "quien organiza el viaje" (the role's label "Organizador"), never "dueño" or "propietario". Read from the catalogue's files, so a string a
 * function builds is checked too. "Reservas" as a verb ("Tú reservas…") is not the noun.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { budgetCategoryKey } from "@/components/budget/model";
import { en } from "./en";
import { esMX } from "./es-MX";

const DIR = join(import.meta.dirname, "es-MX");
const lines = readdirSync(DIR)
  .filter((f) => f.endsWith(".ts"))
  .flatMap((f) => readFileSync(join(DIR, f), "utf8").split("\n").map((text, i) => ({ at: `${f}:${i + 1}`, text })));

describe("Spanish uses one word for each role and thing", () => {
  it("never calls the owner \"dueño\" or \"propietario\"", () => {
    expect(lines.filter((l) => /dueñ[oa]s?|propietari[oa]s?/i.test(l.text)).map((l) => l.at)).toEqual([]);
  });
  it("calls bookings \"reservaciones\", never \"reservas\" (the noun)", () => {
    expect(lines.filter((l) => /\b(?:las|los|de|sus|tus|ni|y|Reservas)\s*reservas\b|\bReservas\b/.test(l.text)).map((l) => l.at)).toEqual([]);
  });
});

describe("budget categories read in the reader's language (W-F27)", () => {
  it("a plan's own word for a category is labelled as that category, in English and Spanish", () => {
    for (const word of ["hotels", "experiences", "Hotels", "flight", "meals"]) {
      const key = budgetCategoryKey(word);
      expect(en.money.budget.categories[key], word).toBeTruthy();
      expect(esMX.money.budget.categories[key], word).toBeTruthy();
      expect(esMX.money.budget.categories[key]).not.toBe(en.money.budget.categories[key]);
    }
  });
});
