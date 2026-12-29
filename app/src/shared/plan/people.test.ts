import { describe, expect, it } from "vitest";
import { dayPeopleProblems, formatPeople, isPersonToken, nameForToken, nameText, notOnTripMessage, parsePeople, personProblem, personShapeProblem, recordPeopleProblems } from "./people";

const names: Record<string, string> = { "seed-blair": "Blair", "seed-casey": "Casey" };
const lookup = (id: string) => names[id];

describe("parsing and formatting a person field", () => {
  it("is ids joined by +, in order, with no repeats and no gaps", () => {
    expect(parsePeople("seed-blair+seed-casey")).toEqual(["seed-blair", "seed-casey"]);
    expect(parsePeople(" seed-blair + ghost:Dana ")).toEqual(["seed-blair", "ghost:Dana"]);
    expect(parsePeople("")).toEqual([]);
    expect(parsePeople(undefined)).toEqual([]);
    expect(formatPeople(["seed-casey", "seed-blair", "seed-casey"])).toBe("seed-casey+seed-blair");
    expect(formatPeople([])).toBe("");
    expect(parsePeople(formatPeople(["a1", "b2"]))).toEqual(["a1", "b2"]);
  });

  it("knows an id from a placeholder from something else", () => {
    for (const ok of ["seed-alex", "AbC123xyz", "u_1-2", "ghost:Dana", "ghost:Mary Jane"]) expect(isPersonToken(ok), ok).toBe(true);
    for (const bad of ["", "ghost:", "ghost:a+b", "ghost:a,b", "two words", "a+b", "-lead", "a,b"]) expect(isPersonToken(bad), bad).toBe(false);
  });
});

describe("the shape of each field", () => {
  it("takes the reserved words the field allows, alone", () => {
    expect(personShapeProblem("travelers", "all")).toBeUndefined();
    expect(personShapeProblem("who", "group")).toBeUndefined();
    expect(personShapeProblem("who", "all")).toBeUndefined();
    expect(personShapeProblem("suggested_by", "triage")).toBeUndefined();
    expect(personShapeProblem("added_by", "triage")).toBeUndefined();
    expect(personShapeProblem("travelers", "group")).toContain("not an account id");
    expect(personShapeProblem("group", "all")).toContain("not an account id");
    expect(personShapeProblem("who", "all+seed-blair")).toContain("stands alone");
  });

  it("takes one person where the field is one person, and a list where it is a list", () => {
    expect(personShapeProblem("suggested_by", "seed-blair")).toBeUndefined();
    expect(personShapeProblem("suggested_by", "seed-blair+seed-casey")).toContain("names one person");
    expect(personShapeProblem("travelers", "seed-blair+seed-casey")).toBeUndefined();
    expect(personShapeProblem("group", "seed-blair+seed-casey")).toBeUndefined();
    expect(personShapeProblem("who", "seed-blair++seed-casey")).toContain("empty place");
  });

  it("refuses what is not an account id, and leaves an empty value to the schema", () => {
    expect(personShapeProblem("who", "Blair Casey")).toContain("not an account id");
    expect(personShapeProblem("travelers", "Blair, Casey")).toContain("not an account id");
    expect(personShapeProblem("who", "")).toBeUndefined();
    expect(personShapeProblem("suggested_by", undefined)).toBeUndefined();
  });
});

describe("who is on the trip", () => {
  const isMember = (id: string) => id in names;
  it("says the same sentence wherever it is asked", () => {
    expect(personProblem("who", "seed-blair+seed-zed", isMember)).toBe(notOnTripMessage("who", "seed-zed"));
    expect(personProblem("who", "seed-blair+seed-casey", isMember)).toBeUndefined();
    expect(personProblem("who", "seed-zed")).toBeUndefined(); // no roster: the shape only
  });
  it("lets a placeholder and the reserved words through", () => {
    expect(personProblem("who", "ghost:Dana", isMember)).toBeUndefined();
    expect(personProblem("travelers", "all", isMember)).toBeUndefined();
    expect(personProblem("suggested_by", "triage", isMember)).toBeUndefined();
  });
  it("finds every field of a record, and of a day's stops", () => {
    expect(recordPeopleProblems("transport", { suggested_by: "seed-zed", travelers: "seed-blair+seed-vo" }, isMember)).toEqual([notOnTripMessage("suggested_by", "seed-zed"), notOnTripMessage("travelers", "seed-vo")]);
    expect(recordPeopleProblems("prepTask", { who: "Blair" }, isMember)).toEqual([notOnTripMessage("who", "Blair")]);
    expect(recordPeopleProblems("item", { travelers: "Blair" }, isMember)).toEqual([]); // not a field of this kind of row
    expect(dayPeopleProblems([{ title: "a" }, { title: "b", group: "seed-casey+seed-zed" }], isMember)).toEqual([`stops.1.${notOnTripMessage("group", "seed-zed")}`]);
  });
});

describe("names", () => {
  it("shows people by name, a placeholder by its own, and an id nobody knows as the neutral word, never the id", () => {
    expect(nameForToken("seed-blair", lookup, "someone")).toBe("Blair");
    expect(nameForToken("ghost:Dana", lookup, "someone")).toBe("Dana");
    expect(nameForToken("seed-nobody", lookup, "someone")).toBe("someone");
    expect(nameText("seed-blair+seed-casey", "travelers", lookup, "someone")).toBe("Blair, Casey");
    expect(nameText("seed-blair+seed-nobody", "group", lookup, "alguien")).toBe("Blair, alguien");
    expect(nameText("all", "travelers", lookup, "someone")).toBe("all");
    expect(nameText("group", "who", lookup, "someone")).toBe("group");
    expect(nameText("", "who", lookup, "someone")).toBe("");
  });
  it("follows a rename, because the name is read now", () => {
    const renamed = (id: string) => (id === "seed-blair" ? "Bea" : names[id]);
    expect(nameText("seed-blair+seed-casey", "travelers", renamed, "someone")).toBe("Bea, Casey");
  });
});
