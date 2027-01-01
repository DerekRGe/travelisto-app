/**
 * The timer's third job (roadmap O.10c): once a day is over, the group's stop edits are folded into the day file, as the routine's skill says
 * (`trip-triage/references/days.md`, "Stop edits"), and what takes judgment is left for the routine.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_ROOT } from "../scripts/content-root";
import { readPlanFolder } from "../scripts/plan-folder";
import type { PlanSource } from "../src/shared/plan/source";
import type { StopEdit } from "../src/shared/stop-edits";
import { timerTick } from "./timer";
import { components, planStops, readHorizon, STOP_EDITS_READ } from "./timer-stops";
import { acquireLock } from "./triage";
import { createHarness, FIXTURE_TRIP, type Harness } from "./test-harness";

let h: Harness;
const ALEX = { as: "alex@example.com" };
const DAY = "2027-02-10";
/** After every fixture day: they are all over. */
const AFTER = Date.parse("2027-02-22T12:00:00Z");

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  for (const o of (await h.files.list({ prefix: "trips/" })).objects) await h.files.delete(o.key);
  expect((await h.call("PUT", "/api/plan/source", readPlanFolder(FIXTURE_ROOT), ALEX)).status).toBe(200);
  const first = await h.call("POST", "/api/plan/publish", { summary: "v1" }, ALEX);
  expect(first.json, JSON.stringify(first.json)).toMatchObject({ version: 1 });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(AFTER));
});
afterEach(() => {
  vi.useRealTimers();
});

let n = 0;
/** One edit as the app stores it. */
const edit = (e: { date?: string; action: string; stop_key?: string; item_id?: string; title?: string; kind?: string; time?: string; note?: string; to_date?: string; set_at?: string }) => {
  const id = `se-edit${String(++n).padStart(4, "0")}`;
  return h.tripDb
    .prepare("INSERT INTO stop_edits (id,date,action,stop_key,item_id,title,kind,time,note,to_date,set_by_id,set_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
    .bind(id, e.date ?? DAY, e.action, e.stop_key ?? null, e.item_id ?? null, e.title ?? null, e.kind ?? null, e.time ?? null, e.note ?? null, e.to_date ?? null, h.id("Alex"), e.set_at ?? "2027-02-09T10:00:00Z")
    .run()
    .then(() => id);
};
const applied = async (id: string) => (await h.tripDb.prepare("SELECT applied_at FROM stop_edits WHERE id=?").bind(id).first<{ applied_at: string | null }>())!.applied_at;
const draft = async () => (await h.call("GET", "/api/plan/draft", undefined, ALEX)).json as { source: PlanSource; unpublished: number };
const stopsOf = async (date: string) => ((await draft()).source.days.find((d) => d.name === `${date}.md`)!.data.stops as { title: string; notes?: string; time?: string }[]);
const versions = () => h.tripDb.prepare("SELECT version, published_by_id FROM plan_versions ORDER BY version").all<{ version: number; published_by_id: string }>().then((r) => r.results);
const outcomeKeys = () => h.tripDb.prepare("SELECT stop_key FROM stop_outcomes ORDER BY stop_key").all<{ stop_key: string }>().then((r) => r.results.map((x) => x.stop_key));
const tick = () => h.inTrip(() => timerTick(h.env));

describe("timer: folding a finished day's stop edits into the day", () => {
  it("adds, drops and notes stops as the day shows them, carries Went / Skip to the keys that changed, publishes as the assistant, and marks the edits applied", async () => {
    const drop = await edit({ action: "drop", stop_key: `${DAY}~lx-miradouro-cafe` });
    const add = await edit({ action: "add", item_id: undefined, title: "Gelato by the pier", kind: "meal", time: "16:00" });
    const note = await edit({ action: "note", stop_key: `${DAY}~lx-santa-luzia`, note: "Closed that day" });
    await h.tripDb.prepare("INSERT INTO stop_outcomes (stop_key,outcome,set_by_id,set_at) VALUES (?,?,?,?)").bind(`${DAY}~lx-santa-luzia`, "skipped", h.id("Alex"), "x").run();
    expect(await tick()).toBe(3);
    const stops = await stopsOf(DAY);
    expect(stops.map((s) => s.title)).toEqual(["Belém riverside walk", "Santa Luzia lookout (optional)", "Gelato by the pier"]);
    // The added stop is known by its edit from now on: its own photo is kept under that (src/shared/stop-edits.ts ownStopId).
    expect(stops[2]).toMatchObject({ id: add });
    expect(stops[1].notes).toBe("Skip it if it rains. · Closed that day");
    for (const id of [drop, add, note]) expect(await applied(id)).not.toBeNull();
    // The lookout is a place (its key is its item), so dropping the stop before it does not move its "Skipped". Keys by position are in the next test.
    expect(await outcomeKeys()).toEqual([`${DAY}~lx-santa-luzia`]);
    expect((await draft()).unpublished).toBe(0);
    expect(await versions()).toEqual([expect.objectContaining({ version: 1 }), { version: 2, published_by_id: "triage" }]);
    const log = await h.tripDb.prepare("SELECT DISTINCT by_id, triage_run FROM plan_changes WHERE version=2").all<{ by_id: string; triage_run: string }>();
    expect(log.results).toHaveLength(1);
    expect(log.results[0].triage_run).toMatch(/^timer-/);
  });

  it("a day changed in place (E.4): its title and summary, and a planned stop's name, people, way there and notes go into the day", async () => {
    const key = `${DAY}~lx-santa-luzia`;
    const put = (id: string, action: string, cols: Record<string, string>) => {
      const all = { id, date: DAY, action, set_by_id: h.id("Alex"), set_at: "2027-02-09T10:00:00Z", ...cols };
      return h.tripDb.prepare(`INSERT INTO stop_edits (${Object.keys(all).join(",")}) VALUES (${Object.keys(all).map(() => "?").join(",")})`).bind(...Object.values(all)).run();
    };
    await put("se-word0001", "day_title", { title: "Along the river" });
    await put("se-word0002", "day_summary", { summary: "A slow day" });
    await put("se-word0003", "rename", { stop_key: key, title: "The high lookout" });
    await put("se-word0004", "people", { stop_key: key, stop_group: h.id("Blair") });
    await put("se-word0005", "travel", { stop_key: key, travel: "Up the steps" });
    await put("se-word0006", "notes", { stop_key: key, note: "Best at dusk" });
    expect(await tick()).toBe(6);
    const day = (await draft()).source.days.find((d) => d.name === `${DAY}.md`)!.data as { title: string; summary: string; stops: Record<string, unknown>[] };
    expect([day.title, day.summary]).toEqual(["Along the river", "A slow day"]);
    expect(day.stops.find((s) => s.ref === "lx-santa-luzia")).toMatchObject({ title: "The high lookout", optional: true, group: h.id("Blair"), travel: "Up the steps", notes: "Best at dusk" });
  });

  it("moves a stop to the other day, and the two days are folded together", async () => {
    const move = await edit({ action: "move", stop_key: `${DAY}~lx-miradouro-cafe`, to_date: "2027-02-11" });
    expect(await tick()).toBe(1);
    expect((await stopsOf(DAY)).map((s) => s.title)).not.toContain("Lunch at Miradouro Cafe");
    expect((await stopsOf("2027-02-11")).map((s) => s.title)).toContain("Lunch at Miradouro Cafe");
    expect(await applied(move)).not.toBeNull();
  });

  it("leaves what takes judgment: a day with a reordered-days order waiting, a day the plan has no file for, and a fold the draft would fail on", async () => {
    const ordered = await edit({ action: "drop", stop_key: `${DAY}~lx-miradouro-cafe` });
    await h.tripDb.prepare("INSERT INTO stop_orders (date,stop_keys,set_by_id,set_at,applied_at) VALUES (?,?,?,?,NULL)").bind(DAY, JSON.stringify([`${DAY}~lx-santa-luzia`, `${DAY}~lx-belem-walk`]), h.id("Alex"), "x").run();
    const nofile = await edit({ date: "2027-02-18", action: "add", title: "A walk", kind: "sight", time: "10:00" });
    const bad = await edit({ date: "2027-02-11", action: "add", item_id: "no-such-id", title: "Somewhere", kind: "sight", time: "10:00" });
    expect(await tick()).toBe(0);
    for (const id of [ordered, nofile, bad]) expect(await applied(id)).toBeNull();
    expect(await versions()).toHaveLength(1);
    // Looked at once: a second tick does not build the plan again for them.
    expect(JSON.parse((await h.tripDb.prepare("SELECT value FROM meta WHERE key='timer_left_stops'").first<{ value: string }>())!.value)).toHaveLength(3);
  });

  it("leaves a day that is not over", async () => {
    const today = await edit({ date: "2027-02-22", action: "add", title: "A walk", kind: "sight", time: "10:00" });
    expect(await tick()).toBe(0);
    expect(await applied(today)).toBeNull();
  });

  it("waits until a finished day has been left alone for a day, so a correction can still be undone, with the days a move joins to it", async () => {
    const move = await edit({ action: "move", stop_key: `${DAY}~lx-miradouro-cafe`, to_date: "2027-02-11" });
    const fresh = await edit({ date: "2027-02-11", action: "add", title: "A walk", kind: "sight", time: "18:00", set_at: "2027-02-22T11:00:00Z" });
    const apart = await edit({ date: "2027-02-12", action: "add", title: "A swim", kind: "sight", time: "18:00" });
    expect(await tick()).toBe(1);
    expect(await applied(apart)).not.toBeNull();
    for (const id of [move, fresh]) expect(await applied(id)).toBeNull();
    vi.setSystemTime(new Date("2027-02-23T11:00:01Z"));
    expect(await tick()).toBe(2);
    for (const id of [move, fresh]) expect(await applied(id)).not.toBeNull();
  });

  it("undoing a change to a finished day, or putting one back, starts the day's wait again", async () => {
    const old = await edit({ action: "add", title: "Gelato by the pier", kind: "meal", time: "16:00" });
    const other = await edit({ action: "drop", stop_key: `${DAY}~lx-miradouro-cafe` });
    await h.db.prepare("INSERT OR IGNORE INTO trip_switches (trip_id,name,turned_on_at,turned_on_by) VALUES (?,'past-days-open','2026-12-31T00:00:00Z','x')").bind(FIXTURE_TRIP.id).run();
    const undo = async (id: string, what: "revert" | "restore") => expect((await h.call("POST", `/api/stops/edits/${id}/${what}`, undefined, ALEX)).status).toBe(200);
    await undo(other, "revert");
    expect(await tick()).toBe(0);
    vi.setSystemTime(new Date("2027-02-23T11:00:00Z"));
    await undo(other, "restore");
    vi.setSystemTime(new Date("2027-02-24T10:59:00Z")); // over a day after the Undo, not after putting it back
    expect(await tick()).toBe(0);
    vi.setSystemTime(new Date("2027-02-24T11:00:01Z"));
    expect(await tick()).toBe(2);
    for (const id of [old, other]) expect(await applied(id)).not.toBeNull();
    await h.db.prepare("DELETE FROM trip_switches").run();
  });

  it("a correction made while the timer works keeps the day's earlier changes out of the plan, so they can still be undone", async () => {
    const old = await edit({ action: "drop", stop_key: `${DAY}~lx-miradouro-cafe` });
    const late = () => edit({ action: "add", title: "Corner tapas bar", kind: "meal", time: "17:00", set_at: "2027-02-22T12:00:00Z" }).then(() => undefined);
    expect(await h.inTrip(() => timerTick(h.env, { afterRead: late }))).toBe(0);
    expect(await applied(old)).toBeNull();
    expect(await versions()).toHaveLength(1);
  });

  it("a correction made after the day was written into the plan is written too, once", async () => {
    await edit({ action: "add", title: "Gelato by the pier", kind: "meal", time: "16:00" });
    expect(await tick()).toBe(1);
    const later = await edit({ action: "add", title: "Corner tapas bar", kind: "meal", time: "17:00", set_at: "2027-02-22T13:00:00Z" });
    vi.setSystemTime(new Date("2027-02-23T14:00:00Z"));
    expect(await tick()).toBe(1);
    expect(await tick()).toBe(0);
    expect(await applied(later)).not.toBeNull();
    const titles = (await stopsOf(DAY)).map((s) => s.title);
    for (const t of ["Gelato by the pier", "Corner tapas bar"]) expect(titles.filter((x) => x === t)).toHaveLength(1);
  });

  it("does nothing while a run holds the trip's lock", async () => {
    const id = await edit({ action: "drop", stop_key: `${DAY}~lx-miradouro-cafe` });
    await h.inTrip(() => acquireLock("run-held"));
    expect(await tick()).toBe(0);
    expect(await applied(id)).toBeNull();
  });

  it("works through the cron tick, with no routine configured", async () => {
    const id = await edit({ action: "drop", stop_key: `${DAY}~lx-miradouro-cafe` });
    await h.scheduled();
    expect(await applied(id)).not.toBeNull();
  });

  it("an edit undone after the timer read it: nothing is folded, published or marked, and the next tick folds what still waits", async () => {
    const undone = await edit({ action: "drop", stop_key: `${DAY}~lx-miradouro-cafe` });
    const kept = await edit({ date: "2027-02-11", action: "add", title: "A walk", kind: "sight", time: "18:00" });
    const undo = () => h.tripDb.prepare("UPDATE stop_edits SET reverted_at=?, reverted_by_id=? WHERE id=?").bind("2027-02-21T10:00:00Z", h.id("Alex"), undone).run().then(() => undefined);
    expect(await h.inTrip(() => timerTick(h.env, { afterRead: undo }))).toBe(0);
    expect((await stopsOf(DAY)).map((s) => s.title)).toContain("Lunch at Miradouro Cafe");
    expect((await draft()).unpublished).toBe(0);
    expect(await versions()).toHaveLength(1);
    for (const id of [undone, kept]) expect(await applied(id)).toBeNull();
    expect(await tick()).toBe(1);
    expect(await applied(kept)).not.toBeNull();
    expect(await applied(undone)).toBeNull();
    expect((await stopsOf(DAY)).map((s) => s.title)).toContain("Lunch at Miradouro Cafe");
    expect((await stopsOf("2027-02-11")).map((s) => s.title)).toContain("A walk");
  });

  it("a dropped stop's Went goes with it: the stop after it keeps its own key and only its own mark", async () => {
    const plan = readPlanFolder(FIXTURE_ROOT);
    (plan.days.find((d) => d.name === `${DAY}.md`)!.data.stops as unknown[]).push({ id: "n3", time: "16:00", title: "Sunset terrace", kind: "sight" }, { id: "n4", time: "17:00", title: "Sunset bench", kind: "sight" });
    vi.useRealTimers();
    expect((await h.call("PUT", "/api/plan/source", plan, ALEX)).status).toBe(200);
    expect((await h.call("POST", "/api/plan/publish", { summary: "v2" }, ALEX)).status).toBe(200);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(AFTER));
    const mark = (key: string, outcome: string) => h.tripDb.prepare("INSERT INTO stop_outcomes (stop_key,outcome,set_by_id,set_at) VALUES (?,?,?,?)").bind(key, outcome, h.id("Alex"), "x").run();
    await mark(`${DAY}~n3`, "done"); // the terrace (stored with no id of its own: its place in the day is its key), dropped below
    await mark(`${DAY}~n4`, "skipped"); // the bench, still n4 once the terrace is gone
    const drop = await edit({ action: "drop", stop_key: `${DAY}~n3` });
    expect(await tick()).toBe(1);
    expect(await applied(drop)).not.toBeNull();
    expect((await stopsOf(DAY)).map((s) => s.title)).toEqual(["Belém riverside walk", "Lunch at Miradouro Cafe", "Santa Luzia lookout (optional)", "Sunset bench"]);
    const marks = await h.tripDb.prepare("SELECT stop_key, outcome FROM stop_outcomes ORDER BY stop_key").all<{ stop_key: string; outcome: string }>();
    expect(marks.results).toEqual([{ stop_key: `${DAY}~n4`, outcome: "skipped" }]);
  });

  it("a day with an edit left for the routine is the routine's whole: a newer edit there, or on a day a move joins to it, is not folded", async () => {
    const left = await edit({ date: "2027-02-11", action: "add", item_id: "no-such-id", title: "Somewhere", kind: "sight", time: "10:00" });
    expect(await tick()).toBe(0);
    expect(await applied(left)).toBeNull();
    const newer = await edit({ date: "2027-02-11", action: "add", title: "A walk", kind: "sight", time: "18:00" });
    const joined = await edit({ action: "move", stop_key: `${DAY}~lx-miradouro-cafe`, to_date: "2027-02-11" });
    const apart = await edit({ date: "2027-02-12", action: "add", title: "A swim", kind: "sight", time: "18:00" });
    expect(await tick()).toBe(1);
    for (const id of [newer, joined, left]) expect(await applied(id)).toBeNull();
    expect(await applied(apart)).not.toBeNull();
    expect((await stopsOf("2027-02-11")).map((s) => s.title)).not.toContain("A walk");
    const leftList = JSON.parse((await h.tripDb.prepare("SELECT value FROM meta WHERE key='timer_left_stops'").first<{ value: string }>())!.value);
    expect(leftList).toEqual(expect.arrayContaining([left, newer, joined]));
  });

  it("edits left for the routine never take the places of ones it can fold", async () => {
    // More edits than one read takes, on a day the plan has no file for: the routine's. The fold that can be done is read after them.
    const ins = h.tripDb.prepare("INSERT INTO stop_edits (id,date,action,title,kind,time,set_by_id,set_at) VALUES (?,?,?,?,?,?,?,?)");
    await h.tripDb.batch(Array.from({ length: STOP_EDITS_READ }, (_, i) => ins.bind(`se-left${String(i).padStart(4, "0")}`, "2027-02-03", "add", "A walk", "sight", "10:00", h.id("Alex"), "2027-02-03T10:00:00Z")));
    const drop = await edit({ action: "drop", stop_key: `${DAY}~lx-miradouro-cafe` });
    expect(await tick()).toBe(0);
    expect(await tick()).toBe(1);
    expect(await applied(drop)).not.toBeNull();
  });

  it("a group the read did not reach the end of waits for a later tick, whole", async () => {
    const source = readPlanFolder(FIXTURE_ROOT);
    const e = (id: string, over: Partial<StopEdit>) => ({ id, set_by: "a", set_at: "2027-02-09T10:00:00Z", ...over }) as StopEdit;
    const drop = e("se-a", { date: DAY, action: "drop", stop_key: `${DAY}~lx-miradouro-cafe` });
    const move = e("se-b", { date: "2027-02-11", action: "move", stop_key: "2027-02-11~si-pena-trail", to_date: "2027-02-12" });
    const ok = async () => true;
    const cut = await planStops(source, [drop, move], new Set(), "2027-02-22", 3, ok, "2027-02-12");
    expect(cut.applied.map((x) => x.id)).toEqual(["se-a"]);
    expect(cut.examined.size).toBe(0);
    const all = await planStops(source, [drop, move], new Set(), "2027-02-22", 3, ok, null);
    expect(all.applied.map((x) => x.id)).toEqual(["se-a", "se-b"]);
    expect(readHorizon([drop])).toBeNull();
  });

  it("a move joins its two days into one group, oldest day first", () => {
    const e = (id: string, date: string, to_date?: string) => ({ id, date, to_date }) as Parameters<typeof components>[0][number];
    expect(components([e("a", "2027-02-12"), e("b", "2027-02-10", "2027-02-11"), e("c", "2027-02-11"), e("d", "2027-02-14")]).map((g) => [g.dates, g.edits.map((x) => x.id)])).toEqual([
      [["2027-02-10", "2027-02-11"], ["b", "c"]],
      [["2027-02-12"], ["a"]],
      [["2027-02-14"], ["d"]],
    ]);
  });
});
