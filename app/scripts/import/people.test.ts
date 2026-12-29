import { describe, expect, it } from "vitest";
import { buildPlan } from "../../src/shared/plan/build";
import type { PlanSource } from "../../src/shared/plan/source";
import { FIXTURE_ROOT } from "../content-root";
import { readPlanFolder } from "../plan-folder";
import { ASSISTANT_NAMES } from "./column-map";
import { convertPlanPeople, peopleSummary } from "./people";

const roster = [
  { id: "u-alex", name: "Alex", email: "alex@example.com" },
  { id: "u-blair", name: "Blair" },
  { id: "u-casey", name: "Casey" },
];

/** The fixture plan as an older app wrote it: people by display name. */
function oldPlan(): PlanSource {
  const s = readPlanFolder(FIXTURE_ROOT);
  // The fixture names its sample accounts by id; an older plan names them.
  for (const r of [...s.prepTasks.rows, ...s.prepTips.rows]) for (const k of ["who", "added_by"]) if (r[k]?.startsWith("seed-")) r[k] = "Alex";
  s.items.restaurants.rows[0].suggested_by = "blair";
  s.items.restaurants.rows[1].suggested_by = "Claude";
  s.items.restaurants.rows[2].suggested_by = "Dana";
  s.items.transport.rows[0].travelers = "Blair, CASEY";
  s.items.transport.rows[1].travelers = "ALL";
  s.items.transport.rows[2].travelers = "Alex, Dana";
  s.prepTasks.rows[0].who = "alex";
  s.prepTasks.rows[1].who = "blair+casey";
  s.prepTasks.rows[2].who = "Group";
  s.prepTips.rows[0].added_by = "Casey";
  s.days[0].data = { ...s.days[0].data, stops: (s.days[0].data.stops as object[]).map((x, i) => (i === 0 ? { ...x, group: "Blair and Casey" } : i === 1 ? { ...x, group: "Alex" } : x)) };
  return s;
}

describe("the roster step reaches the plan's person fields", () => {
  const { source, report } = convertPlanPeople(oldPlan(), roster);

  it("turns names into account ids, whatever the case, and the lists into ids joined by +", () => {
    expect(source.items.restaurants.rows[0].suggested_by).toBe("u-blair");
    expect(source.items.transport.rows[0].travelers).toBe("u-blair+u-casey");
    expect(source.prepTasks.rows[0].who).toBe("u-alex");
    expect(source.prepTasks.rows[1].who).toBe("u-blair+u-casey");
    expect(source.prepTips.rows[0].added_by).toBe("u-casey");
    const stops = source.days[0].data.stops as { group?: string }[];
    expect(stops[0].group).toBe("u-blair+u-casey");
    expect(stops[1].group).toBe("u-alex");
  });

  it("keeps the reserved words as words", () => {
    expect(source.items.transport.rows[1].travelers).toBe("all");
    expect(source.prepTasks.rows[2].who).toBe("group");
  });

  it("turns the assistant's name, from the declared list, into triage", () => {
    expect(ASSISTANT_NAMES.length).toBeGreaterThan(0);
    expect(source.items.restaurants.rows[1].suggested_by).toBe("triage");
    expect(report.assistant).toBeGreaterThan(0);
  });

  it("turns a name that matches no one into a placeholder, and counts them (the same placeholder once)", () => {
    expect(source.items.restaurants.rows[2].suggested_by).toBe("ghost:Dana");
    expect(source.items.transport.rows[2].travelers).toBe("u-alex+ghost:Dana");
    expect(report.placeholders).toBe(1);
    expect(peopleSummary(report)).toContain("1 name(s) matched no one");
    expect(peopleSummary(report)).not.toContain("Dana");
  });

  it("does not change the plan it was given, and a plan already in the engine's form stays as it is", () => {
    const old = oldPlan();
    convertPlanPeople(old, roster);
    expect(old.items.restaurants.rows[0].suggested_by).toBe("blair");
    const again = convertPlanPeople(source, roster);
    expect(again.source).toEqual(source);
    expect(again.report.converted).toEqual({});
  });

  it("the result passes the engine's check against the roster, and fails it if the roster lacks someone", () => {
    const opts = { generatedAt: new Date(0).toISOString() };
    expect(buildPlan(source, { ...opts, people: new Set(roster.map((r) => r.id)) }).errors).toEqual([]);
    expect(buildPlan(source, { ...opts, people: new Set(["u-alex"]) }).errors.join("\n")).toContain("u-blair");
  });
});

describe("with no roster", () => {
  it("everyone but the assistant becomes a placeholder, and the report says how many", () => {
    const { source, report } = convertPlanPeople(oldPlan(), []);
    expect(source.items.restaurants.rows[0].suggested_by).toBe("ghost:blair");
    expect(source.items.restaurants.rows[1].suggested_by).toBe("triage");
    expect(report.placeholders).toBeGreaterThanOrEqual(4);
    expect(buildPlan(source, { generatedAt: new Date(0).toISOString() }).errors).toEqual([]);
  });
});
