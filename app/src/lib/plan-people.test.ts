import { describe, expect, it } from "vitest";
import type { ContentBundle } from "@/shared/schema";
import { ASSISTANT_NAME, isForPerson, planLookup, withPlanNames } from "./plan-people";

const people = { "seed-blair": { name: "Blair" }, "seed-casey": { name: "Casey" }, "seed-gone": { name: "Gone Gail" } };
const bundle = {
  restaurants: [{ id: "r1", suggested_by: "seed-blair" }, { id: "r2", suggested_by: "triage" }, { id: "r3", suggested_by: "seed-nobody" }, { id: "r4" }],
  transport: [{ id: "t1", suggested_by: "triage", travelers: "all" }, { id: "t2", travelers: "seed-blair+seed-casey" }, { id: "t3", travelers: "seed-casey+ghost:Dana" }],
  prepTips: [{ id: "p1", added_by: "seed-casey" }, { id: "p2" }],
  prepTasks: [{ id: "k1", who: "seed-blair" }],
  days: [{ date: "2027-02-10", stops: [{ title: "a" }, { title: "b", group: "seed-blair+seed-casey" }] }],
  hotels: [],
} as unknown as ContentBundle;

describe("the plan as the app shows it", () => {
  const shown = withPlanNames(bundle, planLookup(people), "someone") as unknown as Record<string, Record<string, unknown>[]> & { days: { stops: { group?: string }[] }[] };

  it("names the people a row, a leg, a tip and a stop name; the planner is the planner; an id nobody knows is the neutral word", () => {
    expect(shown.restaurants.map((r) => r.suggested_by)).toEqual(["Blair", ASSISTANT_NAME, "someone", undefined]);
    expect(shown.transport.map((r) => r.travelers)).toEqual(["all", "Blair, Casey", "Casey, Dana"]);
    expect(shown.transport[0].suggested_by).toBe(ASSISTANT_NAME);
    expect(shown.prepTips.map((r) => r.added_by)).toEqual(["Casey", undefined]);
    expect(shown.days[0].stops.map((s) => s.group)).toEqual([undefined, "Blair, Casey"]);
    expect(shown.transport.map((r) => r.traveler_ids)).toEqual([undefined, ["seed-blair", "seed-casey"], ["seed-casey", "ghost:Dana"]]); // the same people as ids, for comparing
    expect(shown.days[0].stops.map((s) => (s as { group_ids?: string[] }).group_ids)).toEqual([undefined, ["seed-blair", "seed-casey"]]);
    expect(JSON.stringify({ ...shown, prepTasks: [] }, (k, v) => (k === "traveler_ids" || k === "group_ids" ? undefined : v))).not.toContain("seed-"); // no id is shown: a task's who stays ids, shown through the roster
  });

  it("credits an uploaded photo to its uploader by name (roadmap O.9)", () => {
    const withPhoto = { ...bundle, images: { r1: { file: "fedcba987654", uploaded_by: "seed-casey" }, r2: { file: "0123456789ab", credit: "Photo: A" } } } as unknown as ContentBundle;
    const named = withPlanNames(withPhoto, planLookup(people), "someone");
    expect(named.images.r1.uploaded_by).toBe("Casey");
    expect(named.images.r2).toEqual(withPhoto.images.r2);
  });

  it("leaves a prepare task's who as ids (it is compared by id) and does not change the plan it was given", () => {
    expect(shown.prepTasks[0].who).toBe("seed-blair");
    expect((bundle.transport[1] as { travelers: string }).travelers).toBe("seed-blair+seed-casey");
  });

  it("follows a rename on the next render, and shows someone who left by the name they had", () => {
    const renamed = withPlanNames(bundle, planLookup({ ...people, "seed-blair": { name: "Bea" } }), "someone");
    expect(renamed.transport[1].travelers).toBe("Bea, Casey");
    const left = withPlanNames({ ...bundle, transport: [{ ...bundle.transport[1], travelers: "seed-gone" }] } as unknown as ContentBundle, planLookup(people), "someone");
    expect(left.transport[0].travelers).toBe("Gone Gail");
  });

  it("shows nobody a raw id before the roster has loaded", () => {
    const before = withPlanNames(bundle, planLookup(undefined), "alguien");
    expect(before.transport[1].travelers).toBe("alguien, alguien");
    expect(JSON.stringify({ ...before, prepTasks: [] }, (k, v) => (k === "traveler_ids" || k === "group_ids" ? undefined : v))).not.toContain("seed-");
  });
});

describe("who a prepare task is for", () => {
  it("is everyone, the group, or the named account ids", () => {
    expect(isForPerson("all", "seed-blair")).toBe(true);
    expect(isForPerson("group", "seed-blair")).toBe(true);
    expect(isForPerson("seed-blair+seed-casey", "seed-casey")).toBe(true);
    expect(isForPerson("seed-blair+seed-casey", "seed-alex")).toBe(false);
    expect(isForPerson("seed-blair", undefined)).toBe(false);
    expect(isForPerson("Blair", "seed-blair")).toBe(false);
  });
});
