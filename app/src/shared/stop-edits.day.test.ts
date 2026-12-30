/** A day changed in place (roadmap E.4): its own words, and a planned stop's name, people, way there and notes. */
import { describe, expect, it } from "vitest";
import { type EditableStop, editedStops, notesOf, planDay, type StopEdit, withDayWords } from "./stop-edits";

const DAY = "2027-02-10";
const NEXT = "2027-02-11";
const STOPS: EditableStop[] = [
  { time: "09:00", title: "Riverside walk", ref: "lx-walk", kind: "sight", notes: "Flat all the way" },
  { time: "12:30", title: "Lunch by the tower (optional)", kind: "meal", travel: "Tram, about 20 min", travel_ref: "tr-tram", group: "a+b", group_ids: ["a", "b"] },
  { time: "15:00", title: "Lookout", kind: "sight", travel: "On foot, 10 min" },
];
let n = 0;
const edit = (e: Partial<StopEdit> & Pick<StopEdit, "action">): StopEdit => ({ id: `se-day${String(++n).padStart(6, "0")}`, date: DAY, set_by: "Blair", set_at: `2027-02-10T10:00:${String(n % 60).padStart(2, "0")}Z`, ...e });
const plan = (edits: StopEdit[], date = DAY) => planDay<EditableStop>(date, (d) => (d === DAY ? STOPS : []), { edits });
const LUNCH = `${DAY}~n1`;

describe("a planned stop changed in place", () => {
  it("takes a new name, and stays optional when only its old name said so", () => {
    const { stops, orphans, changed } = plan([edit({ action: "rename", stop_key: LUNCH, title: "Old name" }), edit({ action: "rename", stop_key: LUNCH, title: "Lunch at the market" })]);
    expect(stops[1].stop).toMatchObject({ title: "Lunch at the market", optional: true, time: "12:30", kind: "meal" });
    expect({ orphans, changed }).toEqual({ orphans: [], changed: true });
  });

  it("is for other people, or for everyone again", () => {
    expect(plan([edit({ action: "people", stop_key: LUNCH, stop_group: "Casey", stop_group_ids: ["c"] })]).stops[1].stop).toMatchObject({ group: "Casey", group_ids: ["c"] });
    const all = plan([edit({ action: "people", stop_key: LUNCH, stop_group: "" })]).stops[1].stop;
    expect([all.group, all.group_ids]).toEqual([undefined, undefined]);
  });

  it("the way there: a person's words hold even after another stop, keeping the drive they describe; none takes the drive away too", () => {
    const moved = plan([edit({ action: "add", title: "Coffee", time: "11:00" }), edit({ action: "travel", stop_key: LUNCH, travel: "Taxi from the cafe" })]);
    expect(moved.stops[2]).toMatchObject({ travelKept: true, stop: { travel: "Taxi from the cafe", travel_ref: "tr-tram" } });
    const none = editedStops(DAY, () => STOPS, { edits: [edit({ action: "travel", stop_key: LUNCH, travel: "" })] })[1];
    expect([none.travel, none.travel_ref]).toEqual([undefined, undefined]);
  });

  it("notes replace what was there, a note added before included; one added after joins them", () => {
    const key = `${DAY}~lx-walk`;
    const before = edit({ action: "note", stop_key: key, note: "Bring water" });
    expect(notesOf(plan([before]).stops[0])).toBe("Flat all the way · Bring water");
    const set = edit({ action: "notes", stop_key: key, note: "Start at the bridge" });
    expect(notesOf(plan([before, set]).stops[0])).toBe("Start at the bridge");
    expect(notesOf(plan([before, set, edit({ action: "note", stop_key: key, note: "Cash only" })]).stops[0])).toBe("Start at the bridge · Cash only");
    expect(notesOf(plan([before, edit({ action: "notes", stop_key: key, note: "" })]).stops[0])).toBe("");
  });

  it("loses its time and stays in its place in the day", () => {
    const { stops } = plan([edit({ action: "retime", stop_key: LUNCH, time: "" })]);
    expect(stops.map((s) => [s.stop.title, s.stop.time])).toEqual([["Riverside walk", "09:00"], ["Lunch by the tower (optional)", undefined], ["Lookout", "15:00"]]);
  });

  it("keeps its changes when it is moved to another day", () => {
    const edits = [edit({ action: "rename", stop_key: LUNCH, title: "Late lunch" }), edit({ action: "move", stop_key: LUNCH, to_date: NEXT })];
    expect(plan(edits, NEXT).stops.map((s) => s.stop.title)).toEqual(["Late lunch"]);
  });

  it("an added stop takes the same changes", () => {
    const add = edit({ action: "add", title: "Coffee", time: "11:00", note: "By the door", stop_group: "Blair", stop_group_ids: ["b"] });
    const key = `${DAY}~${add.id}`;
    const p = plan([add, edit({ action: "people", stop_key: key, stop_group: "" }), edit({ action: "notes", stop_key: key, note: "Upstairs" }), edit({ action: "travel", stop_key: key, travel: "Over the bridge" }), edit({ action: "rename", stop_key: key, title: "Coffee and cake" })]).stops[1];
    expect(p.stop).toMatchObject({ title: "Coffee and cake", notes: "Upstairs", travel: "Over the bridge" });
    expect([p.stop.group, notesOf(p)]).toEqual([undefined, "Upstairs"]);
  });
});

describe("the day's own words", () => {
  const bundle = { generatedAt: "2027-02-09T00:00:00Z", days: [{ date: DAY, title: "On foot", summary: "A slow day" }, { date: NEXT, title: "By train" }] };
  it("the latest title and summary show, and an empty summary takes it away; other days stay", () => {
    const edits = [edit({ action: "day_title", title: "First try" }), edit({ action: "day_title", title: "Along the river" }), edit({ action: "day_summary", summary: "" })];
    expect(withDayWords(bundle, edits).days).toEqual([{ date: DAY, title: "Along the river" }, { date: NEXT, title: "By train" }]);
  });
  it("once a published plan holds them, the plan's words show", () => {
    const e = edit({ action: "day_title", title: "Along the river", applied_at: "2027-02-08T00:00:00Z" });
    expect(withDayWords(bundle, [e])).toBe(bundle);
  });
});
