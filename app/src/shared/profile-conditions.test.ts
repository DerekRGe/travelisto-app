import { describe, expect, it } from "vitest";
import { dropHidden, holds, isAsked, isShown, SHOW_IF, travelersOf } from "./profile-conditions";
import { emptyProfileFields, type TripProfileFields } from "./trip-profile";

const fields = (patch: { essentials?: object; style?: object; constraints?: object } = {}): TripProfileFields => {
  const p = emptyProfileFields();
  return { ...p, essentials: { ...p.essentials, ...patch.essentials }, style: { ...p.style, ...patch.style }, constraints: { ...p.constraints, ...patch.constraints } };
};

describe("who drives (essentials.driving)", () => {
  it("is shown when getting around uses a car, alone or in a mix", () => {
    expect(isShown("essentials.driving", fields({ style: { gettingAround: "drive" } }))).toBe(true);
    expect(isShown("essentials.driving", fields({ style: { gettingAround: "mixed" } }))).toBe(true);
  });
  it("is hidden for tours, public transport, and before getting around is answered", () => {
    for (const g of ["tours", "public", null]) expect(isShown("essentials.driving", fields({ style: { gettingAround: g } }))).toBe(false);
  });
});

describe("rooms (style.rooms)", () => {
  it("is shown for more than one traveler", () => {
    expect(isShown("style.rooms", fields(), { travelers: 2 })).toBe(true);
    expect(isShown("style.rooms", fields(), { travelers: 5 })).toBe(true);
  });
  it("is hidden for one traveler", () => {
    expect(isShown("style.rooms", fields(), { travelers: 1 })).toBe(false);
  });
  it("stays when the count is not known, so a later edit never drops an answer on a guess", () => {
    expect(isShown("style.rooms", fields({ style: { rooms: "together" } }))).toBe(true);
  });
  it("counts the creator and each invited traveler, not followers", () => {
    expect(travelersOf([])).toBe(1);
    expect(travelersOf([{ role: "traveler" }, { role: "follower" }, { role: "owner" }])).toBe(3);
  });
});

describe("the note about walking (constraints.mobilityNote)", () => {
  it("is always shown: 5.11 named only who drives and rooms", () => {
    for (const m of ["any", "easy", null]) expect(isShown("constraints.mobilityNote", fields({ constraints: { mobility: m } }))).toBe(true);
  });
});

describe("a question with no condition", () => {
  it("is always shown", () => {
    expect(isShown("essentials.region", fields())).toBe(true);
    expect(isShown("style.pace", fields())).toBe(true);
  });
});

describe("holds", () => {
  it("reads a path that is not a string answer as not holding", () => {
    expect(holds({ field: "essentials.departureCities", oneOf: ["x"] }, fields())).toBe(false);
    expect(holds({ field: "nope.nothing", oneOf: ["x"] }, fields())).toBe(false);
  });
  it("names no place: conditions are paths and generic answers only", () => {
    expect(JSON.stringify(SHOW_IF)).not.toMatch(/[A-Z][a-z]+land|city/);
  });
});

describe("how many days (roadmap D.13, P-F18)", () => {
  const withDays = { ...emptyProfileFields(), essentials: { ...emptyProfileFields().essentials, lengthDays: 10 } };
  it("is asked only while the dates are open, and kept when nobody knows", () => {
    expect(isShown("essentials.lengthDays", withDays, { datesFixed: true })).toBe(false);
    expect(isShown("essentials.lengthDays", withDays, { datesFixed: false })).toBe(true);
    expect(isShown("essentials.lengthDays", withDays)).toBe(true);
    expect(dropHidden(withDays, { datesFixed: true }).essentials.lengthDays).toBeNull();
    expect(dropHidden(withDays, { datesFixed: false }).essentials.lengthDays).toBe(10);
    expect(dropHidden(withDays).essentials.lengthDays).toBe(10);
    // The Profile page keeps an answer it already holds, so the owner can see and clear it.
    expect(isAsked("essentials.lengthDays", withDays, { datesFixed: true })).toBe(true);
  });
});

describe("dropHidden", () => {
  const stale = fields({ essentials: { driving: "shared" }, style: { gettingAround: "tours", rooms: "per_couple" }, constraints: { mobility: "any", mobilityNote: "knee" } });
  it("clears each hidden answer and nothing else", () => {
    const out = dropHidden(stale, { travelers: 1 });
    expect(out.essentials.driving).toBeNull();
    expect(out.style.rooms).toBeNull();
    expect(out.constraints.mobilityNote).toBe("knee");
    expect(out.style.gettingAround).toBe("tours");
    expect(out.constraints.mobility).toBe("any");
  });
  it("keeps every shown answer", () => {
    const shown = fields({ essentials: { driving: "one" }, style: { gettingAround: "drive", rooms: "together" }, constraints: { mobility: "easy", mobilityNote: "knee" } });
    expect(dropHidden(shown, { travelers: 3 })).toEqual(shown);
  });
  it("keeps rooms when the count is unknown", () => {
    expect(dropHidden(stale).style.rooms).toBe("per_couple");
  });
});

describe("an answer with its controlling answer empty (a profile saved before 5.11)", () => {
  const old = fields({ essentials: { driving: "one" }, constraints: { mobilityNote: "Left knee" } });
  it("is kept on save: nothing rules it out", () => {
    const out = dropHidden(old, { travelers: 3 });
    expect(out.essentials.driving).toBe("one");
    expect(out.constraints.mobilityNote).toBe("Left knee");
  });
  it("is still dropped once the controlling answer rules it out", () => {
    expect(dropHidden({ ...old, style: { ...old.style, gettingAround: "tours" } }).essentials.driving).toBeNull();
    expect(dropHidden({ ...old, constraints: { ...old.constraints, mobility: "any" } }).constraints.mobilityNote).toBe("Left knee");
  });
  it("is asked where it holds an answer, and not where it does not", () => {
    expect(isAsked("essentials.driving", old)).toBe(true);
    expect(isAsked("essentials.driving", fields())).toBe(false);
    expect(isAsked("essentials.driving", { ...old, style: { ...old.style, gettingAround: "public" } })).toBe(true);
    expect(isAsked("essentials.driving", fields({ style: { gettingAround: "public" } }))).toBe(false);
  });
});
