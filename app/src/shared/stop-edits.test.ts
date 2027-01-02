import { describe, expect, it } from "vitest";
import { addDays, addedStop, describeStopEdit, editableNow, isOptionalStop, editedStops, keepsName, editWindowEnd, lastChange, moveTargets, needsReview, ownStopId, planDay, timeBetween, type EditableStop, type StopEdit, timeMinutes, withDayEdits } from "./stop-edits";
import type { StopOrder } from "./stop-order";

const D1 = "2027-02-11";
const D2 = "2027-02-12";
const days: Record<string, EditableStop[]> = {
  [D1]: [
    { time: "09:00", title: "Yu Garden", ref: "sh-yu-garden", kind: "sight", travel: "Metro L10" },
    { time: "12:00", title: "Lunch", kind: "meal", travel: "walk 5 min" },
    { time: "15:00", title: "The Bund", ref: "sh-bund", kind: "sight", travel: "walk 20 min" },
    { time: "evening", title: "Drinks", ref: "sh-pony-up", kind: "meal" },
  ],
  [D2]: [
    { time: "10:00", title: "Museum", ref: "sh-museum", kind: "sight" },
    { time: "13:00", title: "Noodles", ref: "sh-noodles", kind: "meal" },
  ],
};
const stopsOf = (d: string) => days[d];
let n = 0;
const edit = (e: Partial<StopEdit> & Pick<StopEdit, "action">): StopEdit => ({ id: `se-test${String(++n).padStart(4, "0")}`, date: D1, set_by: "Blair", set_at: `2027-02-11T0${n % 10}:00:00Z`, ...e });
const titles = (r: ReturnType<typeof planDay>) => r.stops.map((s) => s.stop.title);

describe("planDay", () => {
  it("returns the day file unchanged without an overlay", () => {
    const r = planDay(D1, stopsOf, {});
    expect(titles(r)).toEqual(["Yu Garden", "Lunch", "The Bund", "Drinks"]);
    expect(r.changed).toBe(false);
    expect(r.stops.every((s) => s.travelKept)).toBe(true);
    expect(r.stops.map((s) => s.key)).toEqual([`${D1}~sh-yu-garden`, `${D1}~n1`, `${D1}~sh-bund`, `${D1}~sh-pony-up`]);
  });

  it("adds a catalogue item and a typed-in stop by their time", () => {
    const a = edit({ action: "add", item_id: "sh-dumplings", title: "Jia Jia Tang Bao", time: "13:30", kind: "meal" });
    const b = edit({ action: "add", title: "Walk by the river", title_local: "滨江", time: "08:00" });
    const r = planDay(D1, stopsOf, { edits: [a, b] });
    expect(titles(r)).toEqual(["Walk by the river 滨江", "Yu Garden", "Lunch", "Jia Jia Tang Bao", "The Bund", "Drinks"]);
    const added = r.stops[3];
    expect(added).toMatchObject({ key: `${D1}~${a.id}`, file: null, added: a, travelKept: false });
    expect(added.stop.ref).toBe("sh-dumplings");
    // The Bund no longer follows Lunch: its directions are stale; Yu Garden no longer comes first.
    expect(r.stops.find((s) => s.stop.title === "The Bund")?.travelKept).toBe(false);
    expect(r.stops.find((s) => s.stop.title === "Yu Garden")?.travelKept).toBe(false);
    expect(r.stops.find((s) => s.stop.title === "Lunch")?.travelKept).toBe(true);
    expect(lastChange(added)).toEqual({ action: "add", edit: a });
  });

  it("adds a stop without a time at the end", () => {
    const a = edit({ action: "add", title: "Massage" });
    expect(titles(planDay(D1, stopsOf, { edits: [a] })).at(-1)).toBe("Massage");
  });

  it("add then revert the add: back to the file", () => {
    const a = edit({ action: "add", title: "Tea", time: "16:00" });
    expect(titles(planDay(D1, stopsOf, { edits: [{ ...a, reverted_at: "2027-02-11T05:00:00Z", reverted_by: "Blair" }] }))).toEqual(["Yu Garden", "Lunch", "The Bund", "Drinks"]);
  });

  it("add then drop the added stop: gone, or a ghost on the Day page", () => {
    const a = edit({ action: "add", title: "Tea", time: "16:00" });
    const d = edit({ action: "drop", stop_key: `${D1}~${a.id}`, set_by: "Casey" });
    expect(titles(planDay(D1, stopsOf, { edits: [a, d] }))).not.toContain("Tea");
    const g = planDay(D1, stopsOf, { edits: [a, d] }, { ghosts: true });
    expect(g.stops.find((s) => s.stop.title === "Tea")).toMatchObject({ dropped: d, added: a });
  });

  it("drops a stop: left out, or kept struck through with who dropped it; Undo brings it back", () => {
    const d = edit({ action: "drop", stop_key: `${D1}~n1`, set_by: "Casey" });
    expect(titles(planDay(D1, stopsOf, { edits: [d] }))).toEqual(["Yu Garden", "The Bund", "Drinks"]);
    const g = planDay(D1, stopsOf, { edits: [d] }, { ghosts: true });
    expect(g.stops[1]).toMatchObject({ dropped: d });
    expect(lastChange(g.stops[1])?.edit.set_by).toBe("Casey");
    // The Bund now follows Yu Garden: its directions no longer hold.
    expect(g.stops[2].travelKept).toBe(false);
    expect(titles(planDay(D1, stopsOf, { edits: [{ ...d, reverted_at: "x" }] }))).toHaveLength(4);
  });

  it("retimes a stop and puts it in its new place", () => {
    const e = edit({ action: "retime", stop_key: `${D1}~sh-bund`, time: "10:30", set_by: "Alex" });
    const r = planDay(D1, stopsOf, { edits: [e] });
    expect(titles(r)).toEqual(["Yu Garden", "The Bund", "Lunch", "Drinks"]);
    expect(r.stops[1]).toMatchObject({ retimed: e, stop: { time: "10:30" } });
    // The latest new time wins.
    const later = edit({ action: "retime", stop_key: `${D1}~sh-bund`, time: "16:00", set_at: "2027-02-11T18:00:00Z" });
    expect(planDay(D1, stopsOf, { edits: [e, later] }).stops[2].stop.time).toBe("16:00");
  });

  it("moves a stop between today and tomorrow, and back", () => {
    const m = edit({ action: "move", stop_key: `${D1}~sh-bund`, to_date: D2 });
    expect(titles(planDay(D1, stopsOf, { edits: [m] }))).toEqual(["Yu Garden", "Lunch", "Drinks"]);
    const g = planDay(D1, stopsOf, { edits: [m] }, { ghosts: true });
    expect(g.stops[2]).toMatchObject({ movedOut: m });
    const tomorrow = planDay(D2, stopsOf, { edits: [m] });
    expect(titles(tomorrow)).toEqual(["Museum", "Noodles", "The Bund"]);
    expect(tomorrow.stops[2]).toMatchObject({ movedIn: m, file: null, key: `${D1}~sh-bund` });
    // Retimed on its new day.
    const t = edit({ action: "retime", date: D2, stop_key: `${D1}~sh-bund`, time: "11:00" });
    expect(titles(planDay(D2, stopsOf, { edits: [m, t] }))).toEqual(["Museum", "The Bund", "Noodles"]);
    // Moved back home: a later move to its own day.
    const back = edit({ action: "move", date: D2, stop_key: `${D1}~sh-bund`, to_date: D1, set_at: "2027-02-11T18:59:00Z" });
    expect(titles(planDay(D1, stopsOf, { edits: [m, back] }))).toEqual(["Yu Garden", "Lunch", "The Bund", "Drinks"]);
    expect(titles(planDay(D2, stopsOf, { edits: [m, back] }))).toEqual(["Museum", "Noodles"]);
  });

  it("moves an added stop to the other day", () => {
    const a = edit({ action: "add", title: "Tea", time: "16:00" });
    const m = edit({ action: "move", stop_key: `${D1}~${a.id}`, to_date: D2 });
    expect(titles(planDay(D1, stopsOf, { edits: [a, m] }))).not.toContain("Tea");
    expect(planDay(D2, stopsOf, { edits: [a, m] }).stops.at(-1)).toMatchObject({ stop: { title: "Tea" }, added: a, movedIn: m });
  });

  it("renames an added stop: the latest rename wins, Undo restores the old title, and a stop of the plan is renamed too", () => {
    const a = edit({ action: "add", title: "Cafe Rose", title_local: "玫瑰", time: "16:00", kind: "meal" });
    const key = `${D1}~${a.id}`;
    const one = edit({ action: "rename", stop_key: key, title: "Cafe Roseto", set_at: "2027-02-11T05:00:00Z" });
    const two = edit({ action: "rename", stop_key: key, title: "Cafe Rosa", title_local: "玫", kind: "sight", address: "12 Quay St", set_at: "2027-02-11T06:00:00Z" });
    const r = planDay(D1, stopsOf, { edits: [a, one, two] });
    const added = r.stops.find((s) => s.key === key)!;
    expect(added).toMatchObject({ stop: { title: "Cafe Rosa 玫", kind: "sight", notes: "12 Quay St" }, added: a, renamed: two });
    expect(r.orphans).toEqual([]);
    expect(lastChange(added)).toEqual({ action: "rename", edit: two });
    // Undo of the latest brings the one before it back; Undo of both, the add's own title.
    expect(planDay(D1, stopsOf, { edits: [a, one, { ...two, reverted_at: "2027-02-11T07:00:00Z" }] }).stops.find((s) => s.key === key)!.stop).toMatchObject({ title: "Cafe Roseto 玫瑰", kind: "meal" });
    const plain = planDay(D1, stopsOf, { edits: [a, { ...one, reverted_at: "x" }, { ...two, reverted_at: "x" }] }).stops.find((s) => s.key === key)!;
    expect(plain.stop.title).toBe("Cafe Rose 玫瑰");
    expect(plain.renamed).toBeUndefined();
    // A rename of a stop that was not added in the app changes nothing, and is listed.
    const file = edit({ action: "rename", stop_key: `${D1}~sh-bund`, title: "Not the Bund" });
    const f = planDay(D1, stopsOf, { edits: [file] });
    expect(titles(f)).toEqual(["Yu Garden", "Lunch", "Not the Bund", "Drinks"]);
    expect(f.orphans).toEqual([]);
  });

  it("two people with one stop open each keep what they changed, and Undo takes back only its own", () => {
    const a = edit({ action: "add", title: "Lunch", time: "16:00", kind: "meal", address: "1 First Rd" });
    const key = `${D1}~${a.id}`;
    const at = (h: number) => `2027-02-11T0${h}:00:00Z`;
    const named = edit({ action: "rename", stop_key: key, title: "Brunch", same_name: false, set_at: at(5) });
    const moved = edit({ action: "rename", stop_key: key, title: "Lunch", same_name: true, address: "2 Second Rd", item_id: "pl-event-1", set_at: at(6) });
    // Saved last, from a form opened first.
    const kind = edit({ action: "rename", stop_key: key, title: "Lunch", same_name: true, kind: "show", set_at: at(7) });
    const stop = (...edits: StopEdit[]) => planDay(D1, stopsOf, { edits: [a, ...edits] }).stops.find((s) => s.key === key)!;
    const all = stop(named, moved, kind);
    expect(all.stop).toMatchObject({ title: "Brunch", kind: "show", ref: "pl-event-1" });
    expect(all.renamed).toMatchObject({ id: kind.id, title: "Brunch", kind: "show", address: "2 Second Rd" });
    expect(stop(moved, kind).stop).toMatchObject({ title: "Lunch", kind: "show" });
    expect(stop(named, moved).stop).toMatchObject({ title: "Brunch", kind: "meal" });
    // A stop of the plan, whose reader may see its name in another language.
    const bund = `${D1}~sh-bund`;
    const planned = (...edits: StopEdit[]) => planDay(D1, stopsOf, { edits }).stops.find((s) => s.key === bund)!.stop;
    const plannedKind = { ...kind, stop_key: bund, title: "El Bund" };
    expect(planned(plannedKind)).toMatchObject({ title: "The Bund", kind: "show" });
    expect(planned({ ...named, stop_key: bund }, plannedKind)).toMatchObject({ title: "Brunch", kind: "show" });
    expect(describeStopEdit(plannedKind, () => "X")).toBe("CHANGE X, its name stays: kind show");
  });

  it("a new address on a renamed event leaves its old place until the new one is linked; a catalogue item keeps its ref", () => {
    const ev = edit({ action: "add", title: "Party", time: "19:00", address: "1 Old Rd", item_id: "pl-event-2027-02-11-1" });
    const key = `${D1}~${ev.id}`;
    const stopOf = (edits: ReturnType<typeof edit>[]) => planDay(D1, stopsOf, { edits }).stops.find((s) => s.key === key)!.stop;
    // Linked: the place carries the address, so the notes don't repeat it.
    expect(stopOf([ev])).toMatchObject({ ref: "pl-event-2027-02-11-1" });
    expect(stopOf([ev]).notes).toBeUndefined();
    // Renamed to a new address: no place yet, the address as text.
    const moved = edit({ action: "rename", stop_key: key, title: "Party", address: "9 New St" });
    expect(stopOf([ev, moved]).ref).toBeUndefined();
    expect(stopOf([ev, moved]).notes).toBe("9 New St");
    // Triage linked the new place: its ref, and the notes drop the address again.
    const linked = { ...moved, item_id: "pl-event-2027-02-11-2" };
    expect(stopOf([ev, linked])).toMatchObject({ ref: "pl-event-2027-02-11-2" });
    expect(stopOf([ev, linked]).notes).toBeUndefined();
    // "" clears: no address, no place, and the local name is gone from the title.
    const cleared = stopOf([ev, edit({ action: "rename", stop_key: key, title: "Party", address: "", title_local: "" })]);
    expect(cleared.ref).toBeUndefined();
    expect(cleared.notes).toBeUndefined();
    expect(cleared.title).toBe("Party");
    // A title-only rename keeps the place.
    expect(stopOf([ev, edit({ action: "rename", stop_key: key, title: "Birthday" })])).toMatchObject({ title: "Birthday", ref: "pl-event-2027-02-11-1" });
    // A catalogue item (no address of its own) keeps its ref when renamed with a Where.
    const item = edit({ action: "add", title: "Lunch spot", item_id: "rs-lunch" });
    const ik = `${D1}~${item.id}`;
    const r = planDay(D1, stopsOf, { edits: [item, edit({ action: "rename", stop_key: ik, title: "Lunch spot", address: "5 Side St" })] });
    expect(r.stops.find((s) => s.key === ik)!.stop).toMatchObject({ ref: "rs-lunch" });
  });

  it("a renamed added stop keeps its new title when it moves to the other day", () => {
    const a = edit({ action: "add", title: "Tea", time: "16:00" });
    const m = edit({ action: "move", stop_key: `${D1}~${a.id}`, to_date: D2 });
    const rn = edit({ action: "rename", stop_key: `${D1}~${a.id}`, title: "Green tea" });
    expect(planDay(D2, stopsOf, { edits: [a, m, rn] }).stops.at(-1)).toMatchObject({ stop: { title: "Green tea" }, renamed: rn, movedIn: m });
  });

  it("ignores an edit whose stop has gone since a deploy, and lists it", () => {
    const gone = edit({ action: "drop", stop_key: `${D1}~sh-closed` });
    const goneMove = edit({ action: "move", stop_key: `${D1}~sh-closed2`, to_date: D2 });
    const r = planDay(D1, stopsOf, { edits: [gone, goneMove] });
    expect(titles(r)).toEqual(["Yu Garden", "Lunch", "The Bund", "Drinks"]);
    expect(r.orphans).toEqual([gone, goneMove]);
    expect(planDay(D2, stopsOf, { edits: [goneMove] }).orphans).toEqual([goneMove]);
  });

  it("stops applying once triage wrote it into a day file that's deployed", () => {
    const d = edit({ action: "drop", stop_key: `${D1}~n1`, applied_at: "2027-02-11T21:00:00Z" });
    expect(titles(planDay(D1, stopsOf, { edits: [d], generatedAt: "2027-02-11T20:00:00Z" }))).toHaveLength(3);
    expect(titles(planDay(D1, stopsOf, { edits: [d], generatedAt: "2027-02-11T22:00:00Z" }))).toHaveLength(4);
  });

  it("never adds an item twice once the day file has it", () => {
    const a = edit({ action: "add", item_id: "sh-bund", title: "The Bund", time: "18:00", applied_at: "2027-02-11T21:00:00Z" });
    expect(titles(planDay(D1, stopsOf, { edits: [a] })).filter((t) => t === "The Bund")).toHaveLength(1);
  });

  it("lays edits over the saved order", () => {
    const orders = new Map<string, StopOrder>([[D1, { date: D1, stop_keys: [`${D1}~sh-bund`, `${D1}~sh-yu-garden`, `${D1}~n1`, `${D1}~sh-pony-up`], set_by: "Alex", set_at: "x" }]]);
    const d = edit({ action: "drop", stop_key: `${D1}~sh-yu-garden` });
    const r = planDay(D1, stopsOf, { orders, edits: [d] });
    expect(titles(r)).toEqual(["The Bund", "Lunch", "Drinks"]);
    expect(r.stops[0]).toMatchObject({ reordered: true, stop: { time: "09:00" } });
  });

  it("a skipped stop is no longer where the next stop's directions start", () => {
    const outcomes = new Map([[`${D1}~n1`, "skipped" as const]]);
    const r = planDay(D1, stopsOf, { outcomes });
    expect(r.stops.map((s) => s.travelKept)).toEqual([true, true, false, true]);
    // Went doesn't change it.
    expect(planDay(D1, stopsOf, { outcomes: new Map([[`${D1}~n1`, "done" as const]]) }).stops.every((s) => s.travelKept)).toBe(true);
  });

  describe("a saved order on a day with edits", () => {
    const order = (keys: string[]): Map<string, StopOrder> => new Map([[D1, { date: D1, stop_keys: keys, set_by: "Alex", set_at: "x" }]]);
    const add = () => edit({ action: "add", title: "Tea", time: "13:30", kind: "meal" });

    it("puts an added stop where the order has it, and re-deals the day's times", () => {
      const a = add();
      const k = `${D1}~${a.id}`;
      // Tea dragged to the front.
      const r = planDay(D1, stopsOf, { orders: order([k, `${D1}~sh-yu-garden`, `${D1}~n1`, `${D1}~sh-bund`, `${D1}~sh-pony-up`]), edits: [a] });
      expect(titles(r)).toEqual(["Tea", "Yu Garden", "Lunch", "The Bund", "Drinks"]);
      expect(r.stops.map((s) => s.stop.time)).toEqual(["09:00", "12:00", "13:30", "15:00", "evening"]);
      expect(r.stops[0].reordered).toBe(true);
      expect(r.changed).toBe(true);
    });

    it("keeps an order that also moves file stops", () => {
      const a = add();
      const k = `${D1}~${a.id}`;
      const r = planDay(D1, stopsOf, { orders: order([`${D1}~sh-bund`, k, `${D1}~sh-yu-garden`, `${D1}~n1`, `${D1}~sh-pony-up`]), edits: [a] });
      expect(titles(r)).toEqual(["The Bund", "Tea", "Yu Garden", "Lunch", "Drinks"]);
    });

    it("a stop added after the order was saved goes in by its time", () => {
      const a = add();
      const b = edit({ action: "add", title: "Massage", time: "16:30" });
      const r = planDay(D1, stopsOf, { orders: order([`${D1}~${a.id}`, `${D1}~sh-yu-garden`, `${D1}~n1`, `${D1}~sh-bund`, `${D1}~sh-pony-up`]), edits: [a, b] });
      expect(titles(r)).toEqual(["Tea", "Yu Garden", "Lunch", "The Bund", "Massage", "Drinks"]);
      expect(r.stops.find((s) => s.stop.title === "Massage")?.stop.time).toBe("16:30");
    });

    it("a retimed stop keeps its time and a dropped stop keeps its place as a ghost", () => {
      const a = add();
      const k = `${D1}~${a.id}`;
      const retime = edit({ action: "retime", stop_key: `${D1}~sh-bund`, time: "17:00" });
      const drop = edit({ action: "drop", stop_key: `${D1}~n1` });
      const keys = [`${D1}~sh-yu-garden`, k, `${D1}~n1`, `${D1}~sh-pony-up`, `${D1}~sh-bund`];
      const r = planDay(D1, stopsOf, { orders: order(keys), edits: [a, retime, drop] }, { ghosts: true });
      expect(r.stops.map((s) => s.stop.title)).toEqual(["Yu Garden", "Tea", "Lunch", "Drinks", "The Bund"]);
      expect(r.stops[2].dropped).toBe(drop);
      expect(r.stops.find((s) => s.stop.title === "The Bund")?.stop.time).toBe("17:00");
    });

    it("falls back to the file order for a stop whose add was undone", () => {
      const a = { ...add(), reverted_at: "2027-02-11T05:00:00Z", reverted_by: "Blair" };
      const r = planDay(D1, stopsOf, { orders: order([`${D1}~${a.id}`, `${D1}~sh-bund`, `${D1}~sh-yu-garden`, `${D1}~n1`, `${D1}~sh-pony-up`]), edits: [a] });
      expect(titles(r)).toEqual(["The Bund", "Yu Garden", "Lunch", "Drinks"]);
    });

    it("stops applying once triage wrote the order into the day file", () => {
      const a = add();
      const o = order([`${D1}~${a.id}`, `${D1}~sh-yu-garden`, `${D1}~n1`, `${D1}~sh-bund`, `${D1}~sh-pony-up`]);
      o.set(D1, { ...o.get(D1)!, applied_at: "2027-02-11T19:00:00Z" });
      const r = planDay(D1, stopsOf, { orders: o, edits: [a], generatedAt: "2027-02-12T19:00:00Z" });
      // The order is in the file already; the add (not yet written) goes in by its time.
      expect(titles(r)).toEqual(["Yu Garden", "Lunch", "Tea", "The Bund", "Drinks"]);
    });
  });

  it("applies Went / Skip, and family leave out what's skipped", () => {
    const outcomes = new Map([[`${D1}~n1`, "skipped" as const]]);
    expect(planDay(D1, stopsOf, { outcomes }).stops[1].outcome).toBe("skipped");
    expect(titles(planDay(D1, stopsOf, { outcomes }, { hideSkipped: true }))).toEqual(["Yu Garden", "The Bund", "Drinks"]);
  });

  it("on a split day adds a stop to its own group's part", () => {
    const split: EditableStop[] = [
      { time: "09:00", title: "Flight", kind: "transport", group: "Alex" },
      { time: "12:00", title: "Lounge", group: "Alex" },
      { time: "10:00", title: "Temple", group: "Blair and Casey" },
      { time: "14:00", title: "Hotpot", group: "Blair and Casey" },
    ];
    const a = edit({ action: "add", title: "Tea", time: "11:00", stop_group: "Blair and Casey" });
    const b = edit({ action: "add", title: "Coffee", time: "10:00", stop_group: "Alex" });
    const r = planDay(D1, () => split, { edits: [a, b] });
    expect(r.stops.map((s) => `${s.stop.group}:${s.stop.title}`)).toEqual(["Alex:Flight", "Alex:Coffee", "Alex:Lounge", "Blair and Casey:Temple", "Blair and Casey:Tea", "Blair and Casey:Hotpot"]);
  });

  it("uses the keys a family file carries", () => {
    const fam = [{ title: "Lunch", key: `${D1}~n1`, time: "12:00" }, { title: "Drinks", key: `${D1}~sh-pony-up`, time: "evening" }];
    const d = edit({ action: "drop", stop_key: `${D1}~n1` });
    const r = planDay(D1, () => fam, { edits: [d] }, { keys: (_, s) => s.map((x) => x.key) });
    expect(titles(r)).toEqual(["Drinks"]);
  });
});

describe("editedStops and withDayEdits", () => {
  it("returns the same array when nothing changes, and drops stale directions", () => {
    expect(editedStops(D1, stopsOf, {})).toBe(days[D1]);
    const d = edit({ action: "drop", stop_key: `${D1}~n1` });
    const s = editedStops(D1, stopsOf, { edits: [d] });
    expect(s.map((x) => x.title)).toEqual(["Yu Garden", "The Bund", "Drinks"]);
    expect(s[1].travel).toBeUndefined();
    expect(s[0].travel).toBe("Metro L10");
  });

  it("applies every day of a bundle, moves included", () => {
    const bundle = { generatedAt: "2026-10-01", days: [D1, D2].map((date) => ({ date, stops: days[date] })) };
    expect(withDayEdits(bundle, {})).toBe(bundle);
    const m = edit({ action: "move", stop_key: `${D2}~sh-museum`, date: D2, to_date: D1 });
    const out = withDayEdits(bundle, { edits: [m] });
    expect(out.days[0].stops.map((s) => s.title)).toEqual(["Yu Garden", "Museum", "Lunch", "The Bund", "Drinks"]);
    expect(out.days[1].stops.map((s) => s.title)).toEqual(["Noodles"]);
  });
});

describe("optional stops", () => {
  const opt = (o: Partial<StopEdit>) => edit({ action: "optional", stop_key: `${D1}~sh-bund`, ...o });

  it("marks a stop optional, and the latest edit wins", () => {
    const on = opt({ optional: true, set_at: "2027-02-11T01:00:00Z" });
    const r = planDay(D1, stopsOf, { edits: [on] });
    const bund = r.stops.find((s) => s.key === `${D1}~sh-bund`)!;
    expect(bund.stop.optional).toBe(true);
    expect(bund.optionalSet).toBe(on);
    expect(r.changed).toBe(true);
    expect(lastChange(bund)).toEqual({ action: "optional", edit: on });
    const off = opt({ optional: false, set_at: "2027-02-11T02:00:00Z" });
    expect(planDay(D1, stopsOf, { edits: [off, on] }).stops.find((s) => s.key === `${D1}~sh-bund`)!.stop.optional).toBeUndefined();
    // Undone: back to the day file.
    expect(planDay(D1, stopsOf, { edits: [{ ...on, reverted_at: "2027-02-11T03:00:00Z" }] }).changed).toBe(false);
  });

  it("not optional takes the word out of the title too, so the stop is part of the day again", () => {
    const stops = { [D1]: [{ time: "09:00", title: "The Roof (optional)", ref: "sh-roof" }, { time: "10:00", title: "Optional: Market", optional: true }] };
    const off1 = edit({ action: "optional", stop_key: `${D1}~sh-roof`, optional: false });
    const off2 = edit({ action: "optional", stop_key: `${D1}~n1`, optional: false });
    const out = planDay(D1, (d) => stops[d as typeof D1], { edits: [off1, off2] }).stops.map((p) => p.stop);
    expect(out).toEqual([
      { time: "09:00", title: "The Roof", ref: "sh-roof" },
      { time: "10:00", title: "Market" },
    ]);
    expect(isOptionalStop(out[0])).toBe(false);
    expect(isOptionalStop({ title: "The Roof (optional)" })).toBe(true);
  });

  it("an optional edit on a stop that has gone is an orphan", () => {
    const gone = opt({ stop_key: `${D1}~sh-gone`, optional: true });
    expect(planDay(D1, stopsOf, { edits: [gone] }).orphans).toEqual([gone]);
  });

  it("triage-client lists it in words the routine writes back to the day file", () => {
    const name = (k?: string | null) => `"The Bund" (${k})`;
    expect(describeStopEdit(opt({ optional: true }), name)).toBe(`OPTIONAL "The Bund" (${D1}~sh-bund) (set optional: true)`);
    expect(describeStopEdit(opt({ optional: false }), name)).toMatch(/^NOT OPTIONAL "The Bund" .*remove optional: true/);
    expect(describeStopEdit(edit({ action: "drop", stop_key: `${D1}~n1` }), name)).toBe(`DROP "The Bund" (${D1}~n1)`);
  });

  it("an added event's address reaches triage, and shows with the event before its note", () => {
    const party = edit({ action: "add", title: "Potluck", kind: "activity", time: "18:00", end_time: "22:00", address: "12 Rose St", note: "Bring a dish" });
    expect(describeStopEdit(party, () => "")).toMatch(/^ADD "Potluck" kind activity at 18:00 until 22:00 -- address: 12 Rose St -- note: Bring a dish {2}\(its key/);
    const day = planDay(D1, stopsOf, { edits: [party] });
    expect(day.stops.find((s) => s.stop.title === "Potluck")?.stop.notes).toBe("12 Rose St · Bring a dish");
  });

  it("once the event has its place, the notes leave the address out (the place shows it)", () => {
    const linked = edit({ action: "add", title: "Potluck", item_id: "pl-event-1", address: "12 Rose St", note: "Bring a dish" });
    expect(addedStop(linked).notes).toBe("Bring a dish");
    expect(addedStop({ ...linked, note: null }).notes).toBeUndefined();
    expect(addedStop({ ...linked, item_id: null }).notes).toBe("12 Rose St · Bring a dish");
  });

  it("withDayEdits carries the flag to the plan the map and Home read", () => {
    const bundle = { days: [{ date: D1, stops: days[D1] }] };
    expect(withDayEdits(bundle, { edits: [opt({ optional: true })] }).days[0].stops[2]).toMatchObject({ title: "The Bund", optional: true });
  });
});

describe("dates and times", () => {
  it("after the trip every day is closed, except to someone the after-trip rule lets in (late)", () => {
    const after = "2027-02-22";
    for (const scope of ["near", "any"] as const) {
      expect(editableNow("2027-02-11", after, scope)).toBe(false);
      expect(editableNow("2027-02-11", after, scope, "after")).toBe(true);
      expect(editableNow("2027-02-09", after, scope, "after")).toBe(true);
      expect(editableNow("2027-02-14", after, scope, "after")).toBe(true);
      // Never a day outside the trip.
      expect(editableNow("2027-02-08", after, scope, "after")).toBe(false);
      expect(editableNow("2027-02-15", after, scope, "after")).toBe(false);
    }
    // During the trip `late` opens nothing: a day that has passed stays closed until the trip is over.
    expect(editableNow("2027-02-10", "2027-02-12", "any", "after")).toBe(false);
    expect(moveTargets("2027-02-11", after, "any", "after")).toEqual(["2027-02-10", "2027-02-12"]);
    expect(moveTargets("2027-02-11", after, "any")).toEqual([]);
  });

  it("with past days open, any trip day that has passed can be changed, during the trip and after it", () => {
    for (const scope of ["near", "any"] as const) {
      expect(editableNow("2027-02-10", "2027-02-12", scope, "all")).toBe(true);
      expect(editableNow("2027-02-10", "2027-02-22", scope, "all")).toBe(true);
      // Never a day outside the trip, and a day still to come keeps its own rule.
      expect(editableNow("2027-02-08", "2027-02-12", scope, "all")).toBe(false);
      expect(editableNow("2027-02-15", "2027-02-22", scope, "all")).toBe(false);
    }
    expect(editableNow("2027-02-14", "2026-11-27", "near", "all")).toBe(false);
    expect(moveTargets("2027-02-11", "2027-02-12", "any", "all")).toEqual(["2027-02-10", "2027-02-12"]);
  });

  it("before the trip only today and tomorrow are editable", () => {
    expect(editableNow("2027-02-06", "2027-02-06", "near")).toBe(true);
    expect(editableNow("2027-02-07", "2027-02-06", "near")).toBe(true);
    expect(editableNow("2027-02-08", "2027-02-06", "near")).toBe(false);
    expect(editableNow("2027-02-05", "2027-02-06", "near")).toBe(false);
    // The eve of the trip: tomorrow is day one, and nothing later.
    expect(editableNow("2027-02-09", "2027-02-08", "near")).toBe(true);
    expect(editableNow("2027-02-10", "2027-02-08", "near")).toBe(false);
    expect(addDays("2027-02-21", 1)).toBe("2027-02-22");
  });

  it("while the trip is under way every day from today to the last one is editable", () => {
    expect(editWindowEnd("2027-02-09", "near")).toBe("2027-02-14");
    expect(editableNow("2027-02-14", "2027-02-09", "near")).toBe(true);
    expect(editableNow("2027-02-11", "2027-02-11", "near")).toBe(true);
    expect(editableNow("2027-02-13", "2027-02-11", "near")).toBe(true);
    expect(editableNow("2027-02-14", "2027-02-11", "near")).toBe(true);
    expect(editableNow("2027-02-10", "2027-02-11", "near")).toBe(false); // a past day stays closed
    expect(editableNow("2027-02-15", "2027-02-11", "near")).toBe(false); // after the last trip day
    // The last day itself.
    expect(editableNow("2027-02-14", "2027-02-14", "near")).toBe(true);
    expect(editableNow("2027-02-13", "2027-02-14", "near")).toBe(false);
  });

  it("after the trip nothing is wider than today and tomorrow", () => {
    expect(editWindowEnd("2027-02-15", "near")).toBe("2027-02-16");
    expect(editableNow("2027-02-21", "2027-02-15", "near")).toBe(false);
  });

  it('with the rule "any", every trip day from today on is editable, before the trip too', () => {
    expect(editWindowEnd("2026-11-26", "any")).toBe("2027-02-14");
    expect(editableNow("2027-02-12", "2026-11-26", "any")).toBe(true);
    expect(editableNow("2027-02-14", "2026-11-26", "any")).toBe(true);
    expect(editableNow("2027-02-15", "2026-11-26", "any")).toBe(false); // after the last trip day
    expect(editableNow("2026-11-25", "2026-11-26", "any")).toBe(false); // a past day stays closed
    expect(editableNow("2027-02-10", "2027-02-11", "any")).toBe(false);
    // After the trip it is no wider than "near".
    expect(editWindowEnd("2027-02-15", "any")).toBe("2027-02-16");
    expect(moveTargets("2027-02-12", "2026-11-26", "any")).toEqual(["2027-02-11", "2027-02-13"]);
    expect(moveTargets("2027-02-14", "2026-11-26", "any")).toEqual(["2027-02-13"]);
  });

  it("an edit onto a day after tomorrow, judged when it was made, is reviewed", () => {
    expect(needsReview("2027-02-12", "2027-02-11")).toBe(false);
    expect(needsReview("2027-02-13", "2027-02-11")).toBe(true);
    expect(needsReview("2027-02-11", "2027-02-11")).toBe(false);
  });

  it("a stop moves to the day before or after, inside the window", () => {
    expect(moveTargets("2027-02-11", "2027-02-11", "near")).toEqual(["2027-02-12"]);
    expect(moveTargets("2027-02-12", "2027-02-11", "near")).toEqual(["2027-02-11", "2027-02-13"]);
    expect(moveTargets("2027-02-14", "2027-02-11", "near")).toEqual(["2027-02-13"]);
    expect(moveTargets("2027-02-07", "2027-02-06", "near")).toEqual(["2027-02-06"]);
  });

  it("suggests a time between two stops", () => {
    expect(timeBetween("09:00", "12:00")).toBe("10:30");
    expect(timeBetween("12:00", "evening")).toBe("15:15");
    expect(timeBetween("09:00", undefined)).toBe("10:00");
    expect(timeBetween(undefined, "12:00")).toBe("11:00");
    expect(timeBetween("22:30", undefined)).toBe("23:30");
    expect(timeBetween("23:30", undefined)).toBe("23:55");
    expect(timeBetween("09:00", "09:05")).toBe("09:05");
    expect(timeBetween(undefined, undefined)).toBeUndefined();
    expect(timeBetween("whenever", undefined)).toBeUndefined();
  });

  it("reads times", () => {
    expect(timeMinutes("09:30")).toBe(570);
    expect(timeMinutes("~18:00")).toBe(1080);
    expect(timeMinutes("evening")).toBe(1110);
    expect(timeMinutes("whenever")).toBeUndefined();
  });
});

describe("what kind of stop it is, and its own id", () => {
  it("an added stop can become a hotel and stop being one; with the pin of its address too", () => {
    const a = edit({ action: "add", title: "The lodge", kind: "hotel" });
    const key = `${D1}~${a.id}`;
    const kindOf = (stop_key: string, stops: typeof stopsOf, edits: StopEdit[]) => planDay(D1, stops, { edits }).stops.find((s) => s.key === stop_key)!.stop.kind;
    const now = edit({ action: "rename", stop_key: key, title: "The lodge", kind: "meal" });
    expect(kindOf(key, stopsOf, [a])).toBe("hotel");
    expect(kindOf(key, stopsOf, [a, now])).toBe("meal");
    // In its day's file by now, without and with the place made from its address.
    expect(kindOf(key, () => [{ id: a.id, title: "The lodge", kind: "hotel" }], [now])).toBe("meal");
    expect(kindOf(key, () => [{ id: a.id, title: "The lodge", kind: "hotel", ref: "pl-event-1" }], [now])).toBe("meal");
    expect([ownStopId(key), ownStopId(`${D1}~n1`), ownStopId(undefined)]).toEqual([a.id, undefined, undefined]);
  });
});

it("a rename says itself whether the name stayed, whatever the plan calls the stop by now", () => {
  const e: StopEdit = { id: "se-kind000001", date: "2027-02-11", action: "rename", stop_key: "2027-02-11~n1", title: "Lunch", kind: "show", set_by: "Blair", set_at: "2027-02-11T01:00:00Z" };
  const other = { ...e, id: "se-name000001", title: "Almuerzo", set_at: "2027-02-11T00:00:00Z" };
  expect([keepsName({ ...e, same_name: true }, [other]), keepsName({ ...e, same_name: false }, [{ ...e, id: other.id }])]).toEqual([true, false]);
  // Stored before it could say so: two in the same moment are read by id, as the plan reads them.
  const first = { ...e, id: "se-aaaaaa0001", title: "Brunch" };
  const then = { ...e, id: "se-bbbbbb0001", title: "Brunch" };
  for (const edits of [[first, then], [then, first]]) expect([keepsName(first, edits), keepsName(then, edits)]).toEqual([false, true]);
});
