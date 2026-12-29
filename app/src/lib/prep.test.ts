import { describe, expect, it } from "vitest";
import type { PrepTask } from "@/shared/schema";
import { addDays } from "./dates";
import { setRoster } from "./roster";
import { tripSettings } from "@/shared/trip-settings";
import type { PrepCustom, PrepOverride } from "@/shared/api";
import { applyOverrides, audienceOf, bookedIds, customTask, doneBy, effectiveDue, isFor, isNewTip, isSkipped, isTaskDoneFor, mine, mondayOf, nextUp, overridesFor, topicStatus, weekGroups, withCustom } from "./prep";

const TRAVELERS = ["Alex", "Blair", "Casey"];
const task = (over: Partial<PrepTask>): PrepTask => ({
  id: "t",
  topic: "money",
  status: "active",
  title: "A task",
  who: "all",
  minutes: 5,
  why: "Because",
  steps: ["Do it"],
  aliases: [],
  items: [],
  ...over,
});
/** ticks: { "id|user": done } */
const ticks = (map: Record<string, boolean>) => ({ isTicked: (id: string, user?: string) => map[`${id}|${user}`] });

describe("done", () => {
  it("a task that books plan items is done for everyone once all of them are booked, with no tick", () => {
    const x = task({ id: "book-flights", who: "seed-alex", items: ["fl-out", "fl-home"] });
    const none = ticks({});
    const booked = bookedIds({ transport: [{ id: "fl-out", status: "booked" }, { id: "fl-home", status: "chosen" }], hotels: [{ id: "h1", status: "booked" }] });
    expect([...booked].sort()).toEqual(["fl-out", "h1"]);
    expect(isTaskDoneFor(x, none, "Alex", TRAVELERS, booked)).toBe(false); // one flight still to book
    const all = new Set(["fl-out", "fl-home"]);
    expect(isTaskDoneFor(x, none, "Alex", TRAVELERS, all)).toBe(true);
    expect(doneBy(x, none, TRAVELERS, all)).toEqual(["Alex"]); // only the people it is for
    expect(isTaskDoneFor(task({ id: "plain" }), none, "Alex", TRAVELERS, all)).toBe(false); // no items: a tick is still needed
  });

  it("counts a tick on an older merged id", () => {
    const x = task({ id: "prep-cash", aliases: ["prepare/money#old"] });
    expect(isTaskDoneFor(x, ticks({ "prepare/money#old|Blair": true }), "Blair", TRAVELERS)).toBe(true);
    expect(isTaskDoneFor(x, ticks({ "prepare/money#old|Blair": true }), "Casey", TRAVELERS)).toBe(false);
  });
  it("lets an untick on the new id win over an old tick", () => {
    const x = task({ id: "prep-cash", aliases: ["prepare/money#old"] });
    expect(isTaskDoneFor(x, ticks({ "prepare/money#old|Blair": true, "prep-cash|Blair": false }), "Blair", TRAVELERS)).toBe(false);
  });
  it("counts one tick for the whole group on a group task", () => {
    const x = task({ id: "book", who: "group" });
    const tk = ticks({ "book|Casey": true });
    expect(isTaskDoneFor(x, tk, "Alex", TRAVELERS)).toBe(true);
    expect(doneBy(x, tk, TRAVELERS)).toEqual(["Casey"]);
  });
  it("knows who a task is for", () => {
    expect(isFor(task({ who: "seed-blair+seed-casey" }), "Casey")).toBe(true);
    expect(isFor(task({ who: "seed-blair+seed-casey" }), "Alex")).toBe(false);
    expect(isFor(task({ who: "seed-alex" }), "Alex")).toBe(true);
  });
  it("compares account ids: a rename keeps the task with its person, a name in the field matches nobody", () => {
    setRoster([{ id: "seed-alex", name: "Alexandra" }, { id: "seed-blair", name: "Blair" }]);
    expect(isFor(task({ who: "seed-alex" }), "Alexandra")).toBe(true);
    expect(isFor(task({ who: "seed-alex" }), { id: "seed-alex", name: "anything" })).toBe(true);
    expect(isFor(task({ who: "seed-alex" }), "Blair")).toBe(false);
    // Someone else who now has the old name is not the person the task names.
    setRoster([{ id: "seed-alex", name: "Alexandra" }, { id: "seed-blair", name: "Alex" }]);
    expect(isFor(task({ who: "seed-alex" }), "Alex")).toBe(false);
    expect(isFor(task({ who: "Alex" }), "Alex")).toBe(false);
    expect(mine([task({ id: "a", who: "seed-alex" }), task({ id: "b", who: "all" }), task({ id: "c", who: "seed-blair" })], "Alexandra").map((x) => x.id)).toEqual(["a", "b"]);
  });
});

describe("nextUp", () => {
  it("puts overdue first, skips unopened and done tasks", () => {
    const list = [
      task({ id: "later", due: "2026-11-06", opens: "2026-11-07" }),
      task({ id: "soon", due: "2026-10-24" }),
      task({ id: "late", due: "2026-10-14" }),
      task({ id: "done", due: "2026-10-10" }),
    ];
    expect(nextUp(list, (x) => x.id === "done", "2026-10-19").map((x) => x.id)).toEqual(["late", "soon"]);
  });
});

describe("weekGroups", () => {
  it("groups overdue, this week, later weeks, the day before and arrival", () => {
    // Dates relative to the trip (the trip settings (src/shared/trip-settings.ts)), so the test holds for any trip.
    const today = mondayOf(addDays(tripSettings().dates.start, -28));
    const list = [
      task({ id: "a", due: addDays(today, -5) }),
      task({ id: "b", due: addDays(today, 5) }),
      task({ id: "c", due: addDays(today, 17) }),
      task({ id: "d", due: addDays(tripSettings().dates.start, -1) }),
      task({ id: "e", due: addDays(tripSettings().dates.start, 1) }),
      task({ id: "f" }),
    ];
    const g = weekGroups(list, today);
    expect(g.map((x) => x.kind)).toEqual(["overdue", "thisWeek", "week", "dayBefore", "arrival", "anytime"]);
    expect(g[2].date).toBe(addDays(today, 14));
  });
  it("finds the Monday of a week", () => {
    expect(mondayOf("2026-11-05")).toBe("2026-11-02");
    expect(mondayOf("2026-11-02")).toBe("2026-11-02");
    expect(mondayOf("2026-11-08")).toBe("2026-11-02");
  });
});

describe("topicStatus", () => {
  const today = "2026-10-19";
  it("says overdue before to do, then when the next one opens, then done", () => {
    expect(topicStatus([task({ due: "2026-10-14" }), task({ id: "y", due: "2026-10-24" })], () => false, today)).toEqual({ tone: "late", count: 1 });
    expect(topicStatus([task({ due: "2026-10-24" })], () => false, today)).toEqual({ tone: "now", count: 1 });
    expect(topicStatus([task({ opens: "2026-11-07", due: "2026-11-06" })], () => false, today)).toEqual({ tone: "wait", date: "2026-11-07" });
    expect(topicStatus([task({ due: "2026-10-24" })], () => true, today)).toEqual({ tone: "ok" });
    expect(topicStatus([], () => false, today)).toEqual({ tone: "none" });
  });
});

describe("isNewTip", () => {
  it("is new for a week", () => {
    expect(isNewTip({ added_on: "2026-10-13" }, "2026-10-19")).toBe(true);
    expect(isNewTip({ added_on: "2026-10-12" }, "2026-10-19")).toBe(false);
  });
});

const ov = (over: Partial<PrepOverride>): PrepOverride => ({ task_id: "t", scope: "group", user: "", state: "skip", set_by: "Blair", set_at: "2026-11-06T09:00:00.000Z", ...over });

describe("Not needed and No deadline", () => {
  const today = "2026-11-06";
  it("applies the group's override to everyone, and a 'me' override only to that person", () => {
    const x = task({ id: "seacliff", due: "2026-11-01" });
    expect(isSkipped(x, [ov({ task_id: "seacliff" })], "Casey")).toBe(true);
    const mineOnly = [ov({ task_id: "seacliff", scope: "me", user: "Blair" })];
    expect(isSkipped(x, mineOnly, "Blair")).toBe(true);
    expect(isSkipped(x, mineOnly, "Casey")).toBe(false);
    expect(isSkipped(x, [], "Blair")).toBe(false);
  });
  it("counts an override on an older merged id, the task's own id first", () => {
    const x = task({ id: "prep-new", aliases: ["pc-abc123"], due: "2026-11-01" });
    expect(isSkipped(x, [ov({ task_id: "pc-abc123" })], "Alex")).toBe(true);
    const both = [ov({ task_id: "pc-abc123", state: "skip" }), ov({ task_id: "prep-new", state: "undated" })];
    expect(overridesFor(x, both, "Alex").group?.state).toBe("undated");
  });
  it("drops the due date for No deadline, so it's never late and sits in Anytime", () => {
    const x = task({ id: "app", due: "2026-11-01" });
    const o = [ov({ task_id: "app", state: "undated", scope: "me", user: "Casey" })];
    expect(effectiveDue(x, o, "Casey")).toBeUndefined();
    expect(effectiveDue(x, o, "Alex")).toBe("2026-11-01");
    const { tasks } = applyOverrides([x], o, "Casey");
    expect(tasks[0].due).toBeUndefined();
    expect(weekGroups(tasks, today).map((g) => g.kind)).toEqual(["anytime"]);
    expect(topicStatus(tasks, () => false, today)).toEqual({ tone: "now", count: 1 });
  });
  it("takes skipped tasks out of every count and queue", () => {
    const list = [task({ id: "late", due: "2026-11-01" }), task({ id: "skip-me", due: "2026-10-20" }), task({ id: "skip-all", due: "2026-10-21" })];
    const o = [ov({ task_id: "skip-all" }), ov({ task_id: "skip-me", scope: "me", user: "Alex" })];
    const { tasks, skipped } = applyOverrides(list, o, "Alex");
    expect(tasks.map((x) => x.id)).toEqual(["late"]);
    expect(skipped.map((x) => x.id)).toEqual(["skip-me", "skip-all"]);
    expect(nextUp(tasks, () => false, today).map((x) => x.id)).toEqual(["late"]);
    expect(topicStatus(tasks, () => false, today)).toEqual({ tone: "late", count: 1 });
    // Blair only lost the group's skip.
    expect(applyOverrides(list, o, "Blair").tasks.map((x) => x.id)).toEqual(["late", "skip-me"]);
  });
  it("lets a skip win over No deadline", () => {
    const x = task({ id: "x", due: "2026-11-01" });
    const o = [ov({ task_id: "x", state: "undated" }), ov({ task_id: "x", scope: "me", user: "Blair", state: "skip" })];
    expect(applyOverrides([x], o, "Blair").skipped).toHaveLength(1);
    expect(applyOverrides([x], o, "Alex").tasks[0].due).toBeUndefined();
  });
});

describe("tasks added in the app", () => {
  const added = (over: Partial<PrepCustom>): PrepCustom => ({
    id: "pc-abc123",
    topic: "money",
    title: "Get small notes",
    who: "group",
    created_by: "Casey",
    created_at: "2026-11-06T09:00:00.000Z",
    status: "active",
    due: null,
    ...over,
  });
  it("becomes a prep task: one tick for the group, or the creator's own", () => {
    const g = customTask(added({ due: "2026-11-07" }));
    expect(g).toMatchObject({ id: "pc-abc123", who: "group", due: "2026-11-07", topic: "money", status: "active", aliases: [], steps: [] });
    const m = customTask(added({ who: "me" }));
    expect(m.who).toBe("seed-casey"); // the creator's account id
    expect(m.due).toBeUndefined();
    expect(isFor(m, "Casey")).toBe(true);
    expect(isFor(m, "Blair")).toBe(false);
  });
  it("shows 'me' tasks only to their creator, and hides one once triage has copied it into the plan", () => {
    const list = [added({}), added({ id: "pc-mine01", who: "me", created_by: "Blair" }), added({ id: "pc-gone01", status: "removed" })];
    expect(withCustom([], list, "Blair").map((x) => x.id)).toEqual(["pc-abc123", "pc-mine01"]);
    expect(withCustom([], list, "Casey").map((x) => x.id)).toEqual(["pc-abc123"]);
    const copied = task({ id: "prep-small-notes", aliases: ["pc-abc123"] });
    expect(withCustom([copied], list, "Casey").map((x) => x.id)).toEqual(["prep-small-notes"]);
    expect(mine(withCustom([], list, "Blair"), "Blair")).toHaveLength(2);
  });
});

describe("a task for named travelers only", () => {
  const ROSTER = [
    { id: "seed-alex", name: "Alex" },
    { id: "seed-blair", name: "Blair" },
    { id: "seed-casey", name: "Casey" },
  ];
  const added = (over: Partial<PrepCustom>): PrepCustom => ({ id: "pc-abc123", topic: "entry", title: "Apply for the permit", who: "group", created_by: "Alex", created_by_id: "seed-alex", created_at: "2026-11-06T09:00:00.000Z", status: "active", due: null, ...over });

  it("says who a task names, and nobody for a task that is everyone's", () => {
    expect(audienceOf(task({ who: "all" }))).toBeNull();
    expect(audienceOf(task({ who: "group" }))).toBeNull();
    expect(audienceOf(task({ who: "seed-blair+seed-casey" }))).toEqual(["seed-blair", "seed-casey"]);
  });

  it("a task added in the app that names travelers is theirs alone, each ticking their own; with nobody named it stays the group's", () => {
    setRoster(ROSTER);
    const named = customTask(added({ audience_ids: ["seed-blair", "seed-casey"] }));
    expect(named.who).toBe("seed-blair+seed-casey");
    expect(isFor(named, "Blair")).toBe(true);
    expect(isFor(named, "Alex")).toBe(false); // whoever added it is not on it unless they are named
    // Not a group task any more: Casey's tick is Casey's, and Blair still has it to do.
    const tk = ticks({ "pc-abc123|Casey": true });
    expect(isTaskDoneFor(named, tk, "Casey", TRAVELERS)).toBe(true);
    expect(isTaskDoneFor(named, tk, "Blair", TRAVELERS)).toBe(false);
    expect(customTask(added({ audience_ids: null })).who).toBe("group");
    expect(customTask(added({ audience_ids: [] })).who).toBe("group");
    // "Just me" names nobody else, whatever the row carries.
    expect(customTask(added({ who: "me", audience_ids: ["seed-blair"] })).who).toBe("seed-alex");
  });

  it("is on the lists and in the numbers of the people it names, and still in everyone's full list", () => {
    setRoster(ROSTER);
    const today = "2026-11-03";
    const all = withCustom([task({ id: "everyone", due: "2026-11-01" }), task({ id: "permit", who: "seed-blair", due: "2026-11-01" })], [added({ audience_ids: ["seed-casey"], due: "2026-11-02" })], "Alex");
    // Everyone sees the three (the full list), so the group can correct who one is for.
    expect(all.map((x) => x.id)).toEqual(["everyone", "permit", "pc-abc123"]);
    expect(mine(all, "Alex").map((x) => x.id)).toEqual(["everyone"]);
    expect(mine(all, "Blair").map((x) => x.id)).toEqual(["everyone", "permit"]);
    expect(mine(all, "Casey").map((x) => x.id)).toEqual(["everyone", "pc-abc123"]);
    // Alex's numbers: one overdue task, not three; and "all done" once that one is ticked, whatever the others have left.
    const none = ticks({});
    const done = (who: string, tk = none) => (x: PrepTask) => isTaskDoneFor(x, tk, who, TRAVELERS);
    expect(topicStatus(mine(all, "Alex"), done("Alex"), today)).toEqual({ tone: "late", count: 1 });
    expect(topicStatus(mine(all, "Blair"), done("Blair"), today)).toEqual({ tone: "late", count: 2 });
    expect(nextUp(mine(all, "Alex"), done("Alex", ticks({ "everyone|Alex": true })), today)).toEqual([]);
    expect(topicStatus(mine(all, "Alex"), done("Alex", ticks({ "everyone|Alex": true })), today)).toEqual({ tone: "ok" });
  });

  it("someone who left the trip breaks nothing: the task is nobody's to do, and still listed", () => {
    // Casey has left: the roster no longer has them, and the task that named only them stays in the full list.
    setRoster(ROSTER.slice(0, 2));
    const gone = customTask(added({ audience_ids: ["seed-casey"] }));
    const both = task({ id: "both", who: "seed-blair+seed-casey" });
    expect(withCustom([both], [added({ audience_ids: ["seed-casey"] })], "Alex").map((x) => x.id)).toEqual(["both", "pc-abc123"]);
    for (const who of ["Alex", "Blair"]) expect(isFor(gone, who)).toBe(false);
    expect(isFor(both, "Blair")).toBe(true);
    expect(doneBy(both, ticks({ "both|Blair": true, "both|Casey": true }), ["Alex", "Blair"])).toEqual(["Blair"]);
    expect(mine([gone, both], "Blair").map((x) => x.id)).toEqual(["both"]);
  });
});
