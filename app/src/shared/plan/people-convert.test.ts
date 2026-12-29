import { describe, expect, it } from "vitest";
import { convertDraftPeople } from "./people-convert";
import { emptyPlanSource, type PlanSource } from "./source";

const roster = [
  { id: "u-alex", name: "Alex" },
  { id: "u-blair", name: "Blair" },
  { id: "u-sam1", name: "Sam" },
  { id: "u-sam2", name: "Sam" },
];
const draft = (): PlanSource => {
  const s = emptyPlanSource();
  s.items.hotels = { ...s.items.hotels, rows: [{ id: "ch-a", suggested_by: "Alex" }, { id: "ch-b", suggested_by: "triage" }, { id: "ch-c", suggested_by: "Sam" }, { id: "ch-d", suggested_by: "Zed" }] };
  s.items.transport = { ...s.items.transport, rows: [{ id: "tr-a", travelers: "Alex, blair", suggested_by: "u-blair" }, { id: "tr-b", travelers: "all" }, { id: "tr-c", travelers: "Blair, Sam" }] };
  s.prepTasks = { ...s.prepTasks, rows: [{ id: "pt-a", who: "alex+blair" }, { id: "pt-b", who: "group" }] };
  s.prepTips = { ...s.prepTips, rows: [{ id: "pp-a", added_by: " Blair " }] };
  s.days = [{ name: "2027-02-09.md", data: { stops: [{ title: "Dinner", group: "Alex & Blair" }, { title: "Walk", group: "" }] }, body: "" }];
  return s;
};

describe("a draft that still names people by display name", () => {
  const { source, report } = convertDraftPeople(draft(), roster);
  it("turns a name only one member has into that member's id, in every person field", () => {
    expect(source.items.hotels.rows.map((r) => r.suggested_by)).toEqual(["u-alex", "triage", "Sam", "Zed"]);
    expect(source.items.transport.rows[0]).toMatchObject({ travelers: "u-alex+u-blair", suggested_by: "u-blair" });
    expect(source.items.transport.rows[1].travelers).toBe("all");
    expect(source.prepTasks.rows.map((r) => r.who)).toEqual(["u-alex+u-blair", "group"]);
    expect(source.prepTips.rows[0].added_by).toBe("u-blair");
    expect((source.days[0].data as { stops: { group: string }[] }).stops.map((s) => s.group)).toEqual(["u-alex+u-blair", ""]);
  });
  it("never guesses: two members called Sam stay as written and are reported as ambiguous", () => {
    expect(report.ambiguous).toEqual([
      { where: "items/hotels: ch-c", field: "suggested_by", name: "Sam" },
      { where: "items/transport: tr-c", field: "travelers", name: "Sam" },
    ]);
    // the list with the ambiguous name keeps all of what was written, so nothing half-converted hides it
    expect(source.items.transport.rows[2].travelers).toBe("Blair, Sam");
  });
  it("reports a name nobody has as unmatched and leaves it", () => {
    expect(report.unmatched).toEqual([{ where: "items/hotels: ch-d", field: "suggested_by", name: "Zed" }]);
  });
  it("counts what it rewrote, by field", () => {
    expect(report.converted).toEqual({ suggested_by: 1, travelers: 1, who: 1, added_by: 1, group: 1 });
  });
  it("is idempotent, and does not change its input", () => {
    const again = convertDraftPeople(source, roster);
    expect(again.report.converted).toEqual({});
    expect(again.source).toEqual(source);
    const input = draft();
    convertDraftPeople(input, roster);
    expect(input).toEqual(draft());
  });
});

describe("lists are split on , + and & only", () => {
  it("never on the word \"and\": a name that holds it is one name, and an \"and\" list stays as written", () => {
    const r = [{ id: "u-a", name: "Alex" }, { id: "u-b", name: "Blair" }, { id: "u-t", name: "Tom and Jerry" }];
    const s = emptyPlanSource();
    s.prepTasks = { ...s.prepTasks, rows: [{ id: "pt-1", who: "Tom and Jerry" }, { id: "pt-2", who: "Alex and Blair" }, { id: "pt-3", who: "Alex & Blair" }] };
    const out = convertDraftPeople(s, r);
    expect(out.source.prepTasks.rows.map((x) => x.who)).toEqual(["u-t", "Alex and Blair", "u-a+u-b"]);
    expect(out.report.unmatched).toEqual([{ where: "prep-tasks: pt-2", field: "who", name: "Alex and Blair" }]);
  });
});

describe("the assistant's old name", () => {
  const withClaude = (): PlanSource => {
    const s = emptyPlanSource();
    s.items.destinations = { ...s.items.destinations, rows: [{ id: "d-a", suggested_by: "Claude" }, { id: "d-b", suggested_by: "claude " }] };
    s.prepTips = { ...s.prepTips, rows: [{ id: "pp-a", added_by: "Claude" }] };
    s.prepTasks = { ...s.prepTasks, rows: [{ id: "pt-a", who: "Claude" }] };
    return s;
  };

  it("becomes triage where the field allows it (suggested_by, added_by), whatever the case", () => {
    const { source, report } = convertDraftPeople(withClaude(), roster);
    expect(source.items.destinations.rows.map((r) => r.suggested_by)).toEqual(["triage", "triage"]);
    expect(source.prepTips.rows[0].added_by).toBe("triage");
    expect(report.converted).toMatchObject({ suggested_by: 2, added_by: 1 });
    // `who` names people, never the assistant: left and reported.
    expect(source.prepTasks.rows[0].who).toBe("Claude");
    expect(report.unmatched).toEqual([{ where: "prep-tasks: pt-a", field: "who", name: "Claude" }]);
  });

  it("is ambiguous when a traveler is called that too: never guessed", () => {
    const { source, report } = convertDraftPeople(withClaude(), [...roster, { id: "u-claude", name: "Claude" }]);
    expect(source.items.destinations.rows.map((r) => r.suggested_by)).toEqual(["Claude", "claude "]);
    expect(report.ambiguous.map((a) => a.where)).toEqual(["items/destinations: d-a", "items/destinations: d-b", "prep-tips: pp-a"]);
  });
});
