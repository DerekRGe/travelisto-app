/** planDay with blocks and planned ends (migration 0045): add a block, put places in and take them out, retime with an end, Undo, orphans, Went per place. */
import { describe, expect, it } from "vitest";
import { fixtureDay } from "./__fixtures__/block-day";
import type { Day } from "./schema";
import { lastChange, planDay, type StopEdit } from "./stop-edits";
import { memberKey } from "./stops";

type Stop = Day["stops"][number];
const DATE = "2026-11-18";
const BLOCK = `${DATE}~sh-anfu-road`;
const day = fixtureDay();
const stopsOf = (d: string) => (d === DATE ? day.stops : undefined);

let n = 0;
const edit = (e: Partial<StopEdit> & Pick<StopEdit, "action">): StopEdit => ({ id: `se-${String(++n).padStart(8, "0")}`, date: DATE, set_by: "Blair", set_at: `2026-11-18T0${n % 10}:00:00Z`, ...e });
const plan = (edits: StopEdit[], outcomes?: Map<string, "done" | "skipped">) => planDay<Stop>(DATE, stopsOf, { edits, outcomes }, { ghosts: true });
const block = (edits: StopEdit[], outcomes?: Map<string, "done" | "skipped">) => plan(edits, outcomes).stops.find((p) => p.key === BLOCK)!;

describe("a block in the plan", () => {
  it("keeps its range and places from the day file, keyed by its anchor", () => {
    const b = block([]);
    expect(b.stop).toMatchObject({ time: "13:00", end: "18:00" });
    expect(b.stop.refs).toEqual(["sh-jellycat-looknow", "sh-tagi", "sh-wiggle-wiggle-anfu", "sh-wukang-mansion-souvenirs"]);
    expect(plan([]).changed).toBe(false);
  });

  it("an add can make a block (start, end, places) and a stop with a planned end", () => {
    const add = edit({ action: "add", title: "Shopping · Huaihai Road", kind: "shopping", time: "19:30", end_time: "21:00", refs: ["sh-haus-nowhere", "sh-tx-huaihai"] });
    const market = edit({ action: "add", title: "Market", item_id: "x-1", time: "21:15", end_time: "22:15" });
    const r = plan([add, market]);
    const added = r.stops.find((p) => p.added?.id === add.id)!;
    expect(added.stop).toMatchObject({ time: "19:30", end: "21:00", refs: ["sh-haus-nowhere", "sh-tx-huaihai"], kind: "shopping" });
    expect(r.stops.find((p) => p.added?.id === market.id)!.stop).toMatchObject({ time: "21:15", end: "22:15", ref: "x-1" });
    expect(r.stops.map((p) => p.stop.time)).toEqual(["11:30", "13:00", "19:00", "19:30", "21:15"]);
  });

  it("puts a place in and takes one out; the latest edit per place wins, whatever the order they arrive in", () => {
    const inHaus = edit({ action: "block", stop_key: BLOCK, item_id: "sh-haus-nowhere", member: "in" });
    const outTagi = edit({ action: "block", stop_key: BLOCK, item_id: "sh-tagi", member: "out" });
    const backTagi = edit({ action: "block", stop_key: BLOCK, item_id: "sh-tagi", member: "in" });
    const b = block([backTagi, outTagi, inHaus].reverse());
    expect(b.stop.refs).toEqual(["sh-jellycat-looknow", "sh-tagi", "sh-wiggle-wiggle-anfu", "sh-wukang-mansion-souvenirs", "sh-haus-nowhere"]);
    // The latest edit of each place (what Undo takes back); the overtaken one is no orphan.
    expect(b.members?.map((e) => e.id)).toEqual([inHaus.id, backTagi.id]);
    expect(plan([outTagi, backTagi]).orphans).toEqual([]);
    expect(lastChange(b)).toMatchObject({ action: "block", edit: { id: backTagi.id } });
    expect(plan([inHaus]).changed).toBe(true);
    expect(block([outTagi]).stop.refs).not.toContain("sh-tagi");
  });

  it("Undo (a reverted edit) puts the place back where it was", () => {
    const out = edit({ action: "block", stop_key: BLOCK, item_id: "sh-tagi", member: "out", reverted_at: "2026-11-18T09:00:00Z" });
    expect(block([out]).stop.refs).toContain("sh-tagi");
    expect(block([out]).members).toBeUndefined();
  });

  it("a place edit for a stop that isn't a block, or that has gone, is an orphan", () => {
    const onMeal = edit({ action: "block", stop_key: `${DATE}~sh-dumpling`, item_id: "sh-tagi", member: "in" });
    const gone = edit({ action: "block", stop_key: `${DATE}~sh-old-street`, item_id: "sh-tagi", member: "in" });
    const r = plan([onMeal, gone]);
    expect(r.orphans.map((e) => e.id)).toEqual([onMeal.id, gone.id]);
    expect(r.stops.find((p) => p.key === `${DATE}~sh-dumpling`)!.stop.refs).toBeUndefined();
  });

  it("an edit already written into the day file (applied before this build) is not applied twice", () => {
    const applied = edit({ action: "block", stop_key: BLOCK, item_id: "sh-haus-nowhere", member: "in", applied_at: "2026-11-19T00:00:00Z" });
    const r = planDay<Stop>(DATE, stopsOf, { edits: [applied], generatedAt: "2026-11-20T00:00:00Z" });
    expect(r.stops.find((p) => p.key === BLOCK)!.stop.refs).not.toContain("sh-haus-nowhere");
  });
});

describe("retime with an end", () => {
  it("sets a new start and end", () => {
    const b = block([edit({ action: "retime", stop_key: BLOCK, time: "14:00", end_time: "17:30" })]);
    expect(b.stop).toMatchObject({ time: "14:00", end: "17:30" });
  });

  it("without an end it keeps the one the stop had, while it's still after the start", () => {
    expect(block([edit({ action: "retime", stop_key: BLOCK, time: "13:30" })]).stop.end).toBe("18:00");
    const lunch = plan([edit({ action: "retime", stop_key: `${DATE}~sh-dumpling`, time: "13:00" })]).stops.find((p) => p.key === `${DATE}~sh-dumpling`)!;
    expect(lunch.stop.time).toBe("13:00");
    expect(lunch.stop).not.toHaveProperty("end");
  });

  it('"" takes a stop\'s end away, but a block keeps its own (it can\'t be open-ended)', () => {
    const lunch = plan([edit({ action: "retime", stop_key: `${DATE}~sh-dumpling`, time: "11:30", end_time: "" })]).stops.find((p) => p.key === `${DATE}~sh-dumpling`)!;
    expect(lunch.stop).not.toHaveProperty("end");
    expect(lunch.retimed).toBeDefined();
    expect(block([edit({ action: "retime", stop_key: BLOCK, time: "13:00", end_time: "" })]).stop.end).toBe("18:00");
  });

  it("gives an added stop an end too", () => {
    const add = edit({ action: "add", title: "Tea", time: "18:15" });
    const r = plan([add, edit({ action: "retime", stop_key: `${DATE}~${add.id}`, time: "18:10", end_time: "18:50" })]);
    expect(r.stops.find((p) => p.added?.id === add.id)!.stop).toMatchObject({ time: "18:10", end: "18:50" });
  });
});

describe("Went per place", () => {
  it("each place keeps its own Went / Skip; the block counts as Went once any place is", () => {
    const outcomes = new Map([
      [memberKey(BLOCK, "sh-tagi"), "done" as const],
      [memberKey(BLOCK, "sh-jellycat-looknow"), "skipped" as const],
    ]);
    const b = block([], outcomes);
    expect(b.memberOutcomes).toEqual({ "sh-tagi": "done", "sh-jellycat-looknow": "skipped" });
    expect(b.outcome).toBe("done");
  });

  it("skipping places alone doesn't skip the block; its own mark wins", () => {
    expect(block([], new Map([[memberKey(BLOCK, "sh-tagi"), "skipped" as const]])).outcome).toBeUndefined();
    expect(block([], new Map([[BLOCK, "skipped" as const], [memberKey(BLOCK, "sh-tagi"), "done" as const]])).outcome).toBe("skipped");
  });

  it("a place taken out of the block loses its mark from the block", () => {
    const outcomes = new Map([[memberKey(BLOCK, "sh-tagi"), "done" as const]]);
    const b = block([edit({ action: "block", stop_key: BLOCK, item_id: "sh-tagi", member: "out" })], outcomes);
    expect(b.memberOutcomes).toBeUndefined();
    expect(b.outcome).toBeUndefined();
  });
});
