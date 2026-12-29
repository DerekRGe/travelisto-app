import { describe, expect, it } from "vitest";
import { newtrip as en } from "@/i18n/en/newtrip";
import { newtrip as esMX } from "@/i18n/es-MX/newtrip";
import { currencies, initialState, profileErrorKey, stepErrors, stepOfField, suggestAddress, timeZones, toInput, visibleProfile } from "./form-state";

const filled = () => ({
  ...initialState(),
  name: "Ridge Walk",
  country: "Portugal",
  start: "2027-05-01",
  end: "2027-05-10",
  timeZone: "Europe/Lisbon",
  address: "ridge-walk",
});

describe("the setup form's state", () => {
  it("suggests an address from the name: lower case, single hyphens, no accents, at most 40 letters", () => {
    expect(suggestAddress("Ridge Walk")).toBe("ridge-walk");
    expect(suggestAddress("  Café  de la Plage! 2027 ")).toBe("cafe-de-la-plage-2027");
    expect(suggestAddress("---")).toBe("");
    const long = suggestAddress("a".repeat(30) + " " + "b".repeat(30));
    expect(long.length).toBeLessThanOrEqual(40);
    expect(long.endsWith("-")).toBe(false);
  });

  it("sends only what was answered", () => {
    const body = toInput(filled());
    expect(body).toMatchObject({ name: "Ridge Walk", address: "ridge-walk", when: { kind: "dates", start: "2027-05-01", end: "2027-05-10" }, theme: null });
    expect("shortName" in body).toBe(false);
    expect("notes" in body).toBe(false);
    const quiet = filled();
    quiet.profile = { ...quiet.profile, constraints: { ...quiet.profile.constraints, notes: "Quiet." } };
    expect(toInput({ ...quiet, shortName: "Ridge" })).toMatchObject({ shortName: "Ridge", notes: "Quiet." });
    expect(toInput({ ...filled(), whenKind: "unsure", windowStart: "2027-09-01", windowEnd: "2027-10-01" }).when).toEqual({ kind: "unsure", windowStart: "2027-09-01", windowEnd: "2027-10-01" });
    // Unavailable hours (issue 73): off unless the person says someone will have hours they cannot join.
    expect(body.unavailableHours).toBe(false);
    expect(toInput({ ...filled(), unavailableHours: true }).unavailableHours).toBe(true);
    expect(stepOfField("unavailableHours")).toBe("who");
  });

  it("reports a step's own problems only, so an empty later step does not block an earlier one", () => {
    const empty = initialState();
    expect(Object.keys(stepErrors(empty, "trip")).sort()).toEqual(["name", "where.country"]);
    expect(stepErrors(filled(), "trip")).toEqual({});
    expect(Object.keys(stepErrors(empty, "when"))).toEqual(expect.arrayContaining(["when.start", "when.end"]));
    expect(stepErrors(filled(), "when")).toEqual({});
    expect(stepErrors({ ...filled(), people: [{ name: "Dana", email: "nope", role: "traveler", nationalities: [] }] }, "who")).toEqual({ "people.0.email": "email" });
    expect(stepErrors({ ...filled(), languages: [] }, "trip")).toEqual({ languages: "required" });
    expect(stepErrors({ ...filled(), address: "no" }, "address")).toEqual({ address: "too_short" });
    expect(stepErrors(filled(), "review")).toEqual({});
  });

  it("knows which step asks for each answer", () => {
    expect(stepOfField("where.country")).toBe("trip");
    expect(stepOfField("when.end")).toBe("when");
    expect(stepOfField("people.2.email")).toBe("who");
    expect(stepOfField("theme")).toBe("look");
    expect(stepOfField("address")).toBe("address");
    expect(stepOfField("pace")).toBe("style");
    expect(stepOfField("budget")).toBe("essentials");
    expect(stepOfField("ownerNationalities.0")).toBe("who");
    expect(stepOfField("profile.interests.top")).toBe("interests");
    expect(stepOfField("profile.constraints.food.1")).toBe("constraints");
    expect(stepOfField("profile.bigChange.amount")).toBe("essentials");
  });

  it("sends the profile steps' answers, with its pace, budget and notes as the setup's own (roadmap 5.5)", () => {
    const s = filled();
    s.ownerNationalities = ["PT"];
    s.profile = { ...s.profile, interests: { top: ["food", "hiking"], extra: null }, style: { ...s.profile.style, pace: "relaxed" }, essentials: { ...s.profile.essentials, budget: "generous", departureCities: ["Lisbon"] } };
    const body = toInput(s);
    expect(body).toMatchObject({ pace: "relaxed", budget: "generous", ownerNationalities: ["PT"], profile: { interests: { top: ["food", "hiking"] }, essentials: { departureCities: ["Lisbon"] } } });
    expect(stepErrors(s, "review")).toEqual({});
    // A fourth top interest and a pace left unset are named at their steps, through the profile's own paths.
    s.profile = { ...s.profile, interests: { top: ["food", "hiking", "art", "markets"], extra: null }, style: { ...s.profile.style, pace: null } };
    expect(stepErrors(s, "interests")).toEqual({ "profile.interests.top": "too_many" });
    expect(Object.keys(stepErrors(s, "style"))).toContain("pace");
    expect(profileErrorKey({ pace: "invalid_value" }, "style.pace")).toBe("invalid_value");
    expect(profileErrorKey({ "profile.style.rooms": "invalid_value" }, "style.rooms")).toBe("invalid_value");
  });

  it("offers any ISO currency the browser knows, in code order, with no list of its own", () => {
    const list = currencies();
    expect([...list].sort()).toEqual(list);
    expect(new Set(list).size).toBe(list.length);
    expect(list.every((c) => /^[A-Z]{3}$/.test(c))).toBe(true);
    expect(list.length).toBeGreaterThan(8);
  });

  it("offers time zones, the device's own among them, and always UTC", () => {
    const zones = timeZones("Europe/Lisbon");
    expect(zones).toContain("UTC");
    expect(zones).toContain("Europe/Lisbon");
    expect(timeZones("Nowhere/Made_Up")[0]).toBe("Nowhere/Made_Up");
  });
});

describe("the form's text", () => {
  const leaves = (o: unknown, at: string[] = []): [string, unknown][] => (o && typeof o === "object" && !Array.isArray(o) ? Object.entries(o).flatMap(([k, v]) => leaves(v, [...at, k])) : [[at.join("."), o]]);

  it("has every Spanish line, filled in", () => {
    const es = new Map(leaves(esMX));
    const missing = leaves(en).filter(([k, v]) => (typeof v === "string" ? typeof es.get(k) !== "string" || !(es.get(k) as string).trim() : typeof es.get(k) !== "function" && typeof v === "function"));
    expect(missing.map(([k]) => k)).toEqual([]);
  });

  it("never says vote", () => {
    const all = JSON.stringify([leaves(en), leaves(esMX)].flat().map(([, v]) => (typeof v === "function" ? v(1, 2, 3) : v)));
    expect(all).not.toMatch(/\bvot/i);
  });

  it("covers every code the checks can give for a field", () => {
    for (const code of ["required", "email", "too_long", "too_many", "characters", "date", "end_before_start", "too_long_a_trip", "time_zone", "currency", "country", "duplicate", "theme", "taken", "reserved", "invalid"]) {
      expect((en.errors as Record<string, string>)[code], code).toBeTruthy();
      expect((esMX.errors as Record<string, string>)[code], code).toBeTruthy();
    }
  });
});

describe("questions that depend on earlier answers (roadmap 5.11)", () => {
  const withStale = () => {
    const s = initialState();
    return { ...s, profile: { ...s.profile, essentials: { ...s.profile.essentials, driving: "one" as const }, style: { ...s.profile.style, gettingAround: "tours" as const, rooms: "together" as const } } };
  };
  it("does not send a hidden answer: who drives without a car, rooms for one traveler", () => {
    const p = toInput(withStale()).profile!;
    expect(p.essentials?.driving).toBeNull();
    expect(p.style?.rooms).toBeNull();
  });
  it("sends them again once the earlier answers call for them", () => {
    const s = withStale();
    const on = { ...s, people: [{ name: "Dana", email: "dana@example.com", role: "traveler" as const, nationalities: [] }], profile: { ...s.profile, style: { ...s.profile.style, gettingAround: "mixed" as const } } };
    expect(visibleProfile(on).essentials.driving).toBe("one");
    expect(visibleProfile(on).style.rooms).toBe("together");
  });
});
