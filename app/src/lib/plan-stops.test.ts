import { describe, expect, it } from "vitest";
import { cleanStop, type Stop, stopsOf, stopsReducer } from "./plan-stops";

const a: Stop = { time: "09:00", title: "Belém riverside walk", ref: "ht-walk" };
const b: Stop = { time: "12:30", title: "Lunch" };
const c: Stop = { time: "15:00", title: "Lookout", optional: true };

describe("a day's stops", () => {
  it("adds a stop at the end, or where asked, and never outside the list", () => {
    expect(stopsReducer([a, b], { type: "add", stop: c })).toEqual([a, b, c]);
    expect(stopsReducer([a, b], { type: "add", stop: c, at: 1 })).toEqual([a, c, b]);
    expect(stopsReducer([a], { type: "add", stop: c, at: 99 })).toEqual([a, c]);
  });

  it("changes one stop and leaves the others as they are", () => {
    const next = stopsReducer([a, b], { type: "change", index: 1, patch: { time: "13:00", notes: "book ahead" } });
    expect(next[1]).toEqual({ time: "13:00", title: "Lunch", notes: "book ahead" });
    expect(next[0]).toBe(a);
  });

  it("removes a stop", () => {
    expect(stopsReducer([a, b, c], { type: "remove", index: 1 })).toEqual([a, c]);
  });

  it("moves a stop up or down by one place, and not past either end", () => {
    expect(stopsReducer([a, b, c], { type: "move", index: 2, by: -1 })).toEqual([a, c, b]);
    expect(stopsReducer([a, b, c], { type: "move", index: 0, by: 1 })).toEqual([b, a, c]);
    const same = [a, b, c];
    expect(stopsReducer(same, { type: "move", index: 0, by: -1 })).toBe(same);
    expect(stopsReducer(same, { type: "move", index: 2, by: 1 })).toBe(same);
  });

  it("does not change the list it was given", () => {
    const list = [a, b];
    stopsReducer(list, { type: "move", index: 0, by: 1 });
    expect(list).toEqual([a, b]);
  });
});

describe("a stop as the day file keeps it", () => {
  it("leaves out what is empty and trims what is not", () => {
    expect(cleanStop({ time: "", end: undefined, title: "  Dinner ", refs: [], notes: "", optional: false, ref: "x" })).toEqual({ title: "Dinner", ref: "x" });
    expect(cleanStop({ title: "Walk", optional: true, refs: ["a", "b"] })).toEqual({ title: "Walk", optional: true, refs: ["a", "b"] });
  });

  it("reads the stops of a day's front matter, and none from a day without any", () => {
    expect(stopsOf({ stops: [{ title: "A", time: "09:00" }, "junk", { time: "10:00" }] })).toEqual([{ title: "A", time: "09:00" }, { title: "", time: "10:00" }]);
    expect(stopsOf({})).toEqual([]);
  });
});
