import { describe, expect, it } from "vitest";
import { profile as enProfile } from "../i18n/en/profile";
import { profile as esProfile } from "../i18n/es-MX/profile";
import { BASES, DRIVING, emptyProfileFields, GETTING_AROUND, INTERESTS, LODGINGS, MOBILITY, readProfile, ROOMS, TripProfileFieldsSchema, TripProfileSchema } from "./trip-profile";
import { setupFieldErrors } from "./trip-setup";

const errorsOf = (v: unknown) => {
  const r = TripProfileFieldsSchema.safeParse(v);
  return r.success ? {} : setupFieldErrors(r.error);
};

describe("the trip's profile (roadmap 5.5)", () => {
  it("is all optional: an empty answer is a profile with nothing known", () => {
    const p = emptyProfileFields();
    expect(p).toMatchObject({ essentials: { budget: null, departureCities: [] }, interests: { top: [], extra: null }, style: { pace: null }, constraints: { food: [], mustDos: [], hardNos: [], notes: null }, dateWindow: null, passports: [], bigChange: null });
    expect(TripProfileFieldsSchema.parse(p)).toEqual(p);
  });

  it("reads empty text as nothing, and trims what is typed", () => {
    const p = TripProfileFieldsSchema.parse({ essentials: { region: "   ", budgetNote: "  about half  " } });
    expect(p.essentials).toMatchObject({ region: null, budgetNote: "about half" });
  });

  it("checks each answer and names the field", () => {
    expect(errorsOf({ interests: { top: ["food", "food"] } })).toEqual({ "interests.top": "duplicate" });
    expect(errorsOf({ essentials: { departureCities: ["Lisbon", "lisbon"] } })).toEqual({ "essentials.departureCities.1": "duplicate" });
    expect(errorsOf({ essentials: { lengthDays: 0 } })).toEqual({ "essentials.lengthDays": "too_small" });
    expect(errorsOf({ style: { pace: "warp" } })).toEqual({ "style.pace": "invalid_value" });
    expect(errorsOf({ dateWindow: { earliest: "2027-05-10", latest: "2027-05-01", fixed: false } })).toEqual({ "dateWindow.latest": "end_before_start" });
    expect(errorsOf({ passports: [{ person: null, name: null, nationalities: ["PT"] }] })).toEqual({ "passports.0.name": "required" });
    expect(errorsOf({ passports: [{ person: "acct-1", nationalities: [] }] })).toEqual({ "passports.0.nationalities": "required" });
    expect(errorsOf({ bigChange: { amount: -1, currency: "EUR" } })).toEqual({ "bigChange.amount": "too_small" });
    expect(errorsOf({ bigChange: { amount: 10, currency: "euro" } })).toEqual({ "bigChange.currency": "currency" });
    expect(errorsOf({ constraints: { mustDos: ["<script>"] } })).toEqual({ "constraints.mustDos.0": "characters" });
  });

  it("has no field for a passport number, and refuses any key it does not know", () => {
    expect(Object.keys(errorsOf({ passports: [{ person: "acct-1", nationalities: ["PT"], number: "X123" }] }))).toEqual(["passports.0"]);
    expect(Object.keys(errorsOf({ surprise: true }))).toEqual(["form"]);
  });

  it("reads a stored profile back, and an absent or damaged one as none", () => {
    const stored = { ...emptyProfileFields(), version: 1, updatedAt: "2026-11-27T10:00:00.000Z", updatedBy: "acct-1" };
    expect(readProfile(JSON.stringify(stored))).toEqual(TripProfileSchema.parse(stored));
    expect(readProfile(null)).toBeNull();
    expect(readProfile("not json")).toBeNull();
    expect(readProfile(JSON.stringify({ version: 2 }))).toBeNull();
  });

  it("has words for every choice in English and Spanish", () => {
    for (const cat of [enProfile, esProfile]) {
      for (const k of INTERESTS) expect(cat.interests[k], k).toBeTruthy();
      for (const k of DRIVING) expect(cat.drivings[k], k).toBeTruthy();
      for (const k of BASES) expect(cat.basesOptions[k], k).toBeTruthy();
      for (const k of LODGINGS) expect(cat.lodgings[k], k).toBeTruthy();
      for (const k of GETTING_AROUND) expect(cat.gettingAroundOptions[k], k).toBeTruthy();
      for (const k of ROOMS) expect(cat.roomsOptions[k], k).toBeTruthy();
      for (const k of MOBILITY) expect(cat.mobilities[k], k).toBeTruthy();
      for (const code of ["required", "too_long", "too_many", "too_small", "characters", "date", "end_before_start", "duplicate", "country", "currency", "invalid_value", "invalid"]) expect(cat.errors[code], code).toBeTruthy();
    }
  });
});
