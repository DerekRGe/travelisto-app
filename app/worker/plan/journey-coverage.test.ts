/**
 * A chosen flight, train or ferry is on every day it covers (src/shared/plan/build.ts journeyCoverageProblems): the Worker's check
 * and publish share the builder, so a journey that vanished from a day blocks a publish, and the corrected plan goes out.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_ROOT } from "../../scripts/content-root";
import { readPlanFolder } from "../../scripts/plan-folder";
import type { PlanSource } from "../../src/shared/plan/source";
import { createHarness, type Harness } from "../test-harness";

let h: Harness;
const fixture: PlanSource = readPlanFolder(FIXTURE_ROOT);
const ALEX = { as: "alex@example.com" };

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  for (const o of (await h.files.list({ prefix: "trips/" })).objects) await h.files.delete(o.key);
});

/** The fixture plus a made-up flight that leaves on the 17th and lands on the 19th, with `cover` of its days carrying a stop for it. */
function withJourney(cover: string[]): PlanSource {
  const plan = structuredClone(fixture);
  const template = plan.items.transport.rows.find((r) => r.id === "tr-flight-out")!;
  plan.items.transport.rows.push({ ...template, id: "tr-x", date: "2027-02-10", arrive_date: "2027-02-12", number: "", depart_time: "", arrive_time: "", segments: "" });
  plan.prepTasks.rows.find((t) => t.id === "book-flights")!.items += " tr-x";
  for (const d of plan.days) {
    const date = String(d.data.date);
    if (cover.includes(date)) ((d.data.stops ??= []) as unknown[]).push({ title: `Journey on ${date}`, kind: "transport", ref: "tr-x" });
  }
  return plan;
}

describe("a journey missing from a day it covers", () => {
  it("blocks a publish, naming the row and the dates; the corrected plan publishes", async () => {
    expect((await h.call("PUT", "/api/plan/source", withJourney(["2027-02-10"]), ALEX)).status).toBe(200);
    const refused = await h.call("POST", "/api/plan/publish", {}, ALEX);
    expect(refused.status).toBe(422);
    expect(refused.json.errors.join("\n")).toContain("data/transport.csv (tr-x): chosen flight 2027-02-10 → 2027-02-12 is on no stop on 2027-02-11, 2027-02-12.");

    expect((await h.call("PUT", "/api/plan/source", withJourney(["2027-02-10", "2027-02-11", "2027-02-12"]), ALEX)).status).toBe(200);
    expect((await h.call("POST", "/api/plan/publish", {}, ALEX)).status).toBe(200);
  });
});
