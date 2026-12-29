import { describe, expect, it } from "vitest";
import type { ContentBundle } from "@/shared/schema";
import { assistantAuthor, isAssistant } from "./assistant";
import { author } from "./plan-history";
import { planLookup, withPlanNames } from "./plan-people";

describe("the assistant is shown as Robotita (the stored id stays `triage`)", () => {
  it("an author the Worker names `triage` is Robotita; a person keeps their name", () => {
    expect(assistantAuthor("triage", "triage")).toBe("Robotita");
    expect(assistantAuthor("u-blair", "Blair")).toBe("Blair");
    expect(isAssistant("triage")).toBe(true);
    expect(isAssistant("u-blair")).toBe(false);
  });

  it("History's versions, changes and failed publishes by the routine", () => {
    expect(author({ by: "triage", by_id: "triage" })).toBe("Robotita");
    expect(author({ by: "Blair", by_id: "u-blair" })).toBe("Blair");
  });

  it("a plan row the assistant suggested, and a tip it added", () => {
    const content = { restaurants: [{ id: "r1", suggested_by: "triage" }], prepTips: [{ id: "t1", added_by: "triage" }] } as unknown as ContentBundle;
    const shown = withPlanNames(content, planLookup({}), "someone");
    expect(shown.restaurants[0].suggested_by).toBe("Robotita");
    expect((shown.prepTips[0] as { added_by?: string }).added_by).toBe("Robotita");
  });
});
