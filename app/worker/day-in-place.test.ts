/** Changing a day in place (roadmap E.4 to E.6): POST /api/stops/changes, what followers see of it, and the fold. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarness, FIXTURE_TRIP, type Harness } from "./test-harness";

/** Something that lands after a route has read what it needs and before it stores its change. */
const race = vi.hoisted(() => ({ before: undefined as (() => Promise<void>) | undefined }));
vi.mock("./idempotency", async (orig) => {
  const real = await orig<typeof import("./idempotency")>();
  return {
    ...real,
    commit: async (...a: Parameters<typeof real.commit>) => {
      const first = race.before;
      race.before = undefined;
      await first?.();
      return real.commit(...a);
    },
  };
});

let h: Harness;
const ALEX = { as: "alex@example.com" };
const BLAIR = { as: "blair@example.com" };
const CASEY = { as: "casey@example.com" };
const MUM = { as: "mum@example.com" };
const TODAY = "2027-02-11";
const PAST = "2027-02-10";
const DRINKS = `${TODAY}~sh-pony-up`;

beforeAll(async () => {
  h = await createHarness({ settings: { timeZone: "Pacific/Apia" } });
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
const turnOn = (name: string) => h.db.prepare("INSERT OR IGNORE INTO trip_switches (trip_id,name,turned_on_at,turned_on_by) VALUES (?,?,'2026-12-31T00:00:00Z','x')").bind(FIXTURE_TRIP.id, name).run();
beforeEach(async () => {
  await h.reset();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-02-10T21:00:00Z")); // 10:00 on the trip's 11th
  await turnOn("day-in-place");
  await turnOn("past-days-open");
});
afterEach(async () => {
  vi.useRealTimers();
  await h.db.prepare("DELETE FROM trip_switches").run();
});

let n = 0;
const id = () => `se-place${String(++n).padStart(6, "0")}`;
const change = (body: Record<string, unknown>, who: { as: string } = BLAIR, headers?: Record<string, string>) => h.call("POST", "/api/stops/changes", body, { ...who, headers });
const state = async (who: { as: string } = CASEY) => (await h.call("GET", "/api/state", undefined, who)).json as { stop_edits: Record<string, unknown>[]; stop_outcomes: { stop_key: string; outcome: string }[] };
const familyDay = async () => (await h.call("GET", "/content/content.json", undefined, MUM)).json.days[0] as { title: string; summary?: string; stops: Record<string, unknown>[] };

describe("changing a day in place", () => {
  it("one Save changes the day's words and a planned stop for everyone, and one Undo takes all of it back; Undo of that puts it back", async () => {
    const edits = [
      { id: id(), date: TODAY, action: "day_title", title: "Along the river" },
      { id: id(), date: TODAY, action: "day_summary", summary: "" },
      { id: id(), date: TODAY, action: "rename", stop_key: DRINKS, title: "Drinks at the harbour", same_name: false },
      { id: id(), date: TODAY, action: "travel", stop_key: DRINKS, travel: "Ten minutes on foot" },
      { id: id(), date: TODAY, action: "notes", stop_key: DRINKS, note: "" },
      { id: id(), date: TODAY, action: "retime", stop_key: DRINKS, time: "" },
    ];
    expect((await change({ edits })).status).toBe(200);
    expect((await state()).stop_edits).toMatchObject(edits.map((e) => ({ ...e, set_by: "Blair" })));
    const ids = edits.map((e) => e.id);
    expect((await change({ undo: ids }, CASEY)).status).toBe(200);
    expect((await state()).stop_edits).toEqual([]);
    expect((await change({ redo: ids })).status).toBe(200);
    expect((await state()).stop_edits.map((e) => e.id)).toEqual(ids);
  });

  it("a new kind alone is stored as one that kept the name, and the day's history says so", async () => {
    const e = { id: id(), date: TODAY, action: "rename", stop_key: DRINKS, title: "Drinks", same_name: true, kind: "meal" };
    expect((await change({ edits: [e] })).status).toBe(200);
    const { edits } = (await h.call("GET", `/api/stops/history/${TODAY}`, undefined, CASEY)).json as { edits: { id: string; same_name?: boolean }[] };
    expect(edits.find((x) => x.id === e.id)?.same_name).toBe(true);
    expect((await change({ edits: [{ id: id(), date: TODAY, action: "travel", stop_key: DRINKS, travel: "On foot", same_name: true }] })).status).toBe(400);
  });

  it("someone's new name stays when another saves a new kind from a form opened before it, for followers too", async () => {
    const rename = (x: object) => ({ id: id(), date: TODAY, action: "rename", stop_key: DRINKS, ...x });
    expect((await change({ edits: [rename({ title: "Drinks at the harbour", same_name: false })] })).status).toBe(200);
    expect((await change({ edits: [rename({ title: "Drinks", same_name: true, kind: "meal" })] }, CASEY)).status).toBe(200);
    expect((await familyDay()).stops.find((s) => s.title === "Drinks at the harbour")).toMatchObject({ kind: "meal" });
  });

  it("who a stop is for goes by account id or name, and comes back as names with their ids; empty is everyone", async () => {
    const e = { id: id(), date: TODAY, action: "people", stop_key: DRINKS, stop_group: `${h.id("Blair")}+${h.id("Casey")}` };
    expect((await change({ edits: [e] })).json.edits[0]).toMatchObject({ stop_group: "Blair, Casey", stop_group_ids: [h.id("Blair"), h.id("Casey")] });
    expect((await change({ edits: [{ ...e, id: id(), stop_group: "Somebody Else" }] })).status).toBe(400);
    await change({ edits: [{ ...e, id: id(), stop_group: "" }] });
    expect((await state()).stop_edits.at(-1)).toMatchObject({ action: "people", stop_group: "" });
  });

  it("nothing is stored when one part is refused", async () => {
    const good = { id: id(), date: TODAY, action: "day_title", title: "Along the river" };
    expect((await change({ edits: [good, { id: id(), date: TODAY, action: "add", title: "Ghost", item_id: "no-such-place" }] })).status).toBe(400);
    expect((await change({ edits: [good], undo: ["se-nothere01"] })).status).toBe(404);
    expect((await state()).stop_edits).toEqual([]);
  });

  it("a retry is the same change, by its key or by its ids", async () => {
    const body = { edits: [{ id: id(), date: TODAY, action: "day_title", title: "Along the river" }] };
    const key = { "x-idempotency-key": "w-day-in-place-1" };
    for (const headers of [key, key, undefined]) expect((await change(body, BLAIR, headers)).status).toBe(200);
    expect((await state()).stop_edits).toHaveLength(1);
    expect((await change(body, CASEY)).status).toBe(409);
  });

  it("a request that names a stored change but says something else is refused, and one sent again is told the marks as they are", async () => {
    const e = { id: id(), date: TODAY, action: "rename", stop_key: DRINKS, title: "Drinks at the harbour", same_name: false };
    expect((await change({ edits: [e], marks: [{ stop_key: DRINKS, outcome: "done" }] })).status).toBe(200);
    expect((await change({ edits: [{ ...e, title: "Something else" }] })).status).toBe(409);
    expect((await change({ edits: [{ ...e, same_name: true }] })).status).toBe(409);
    const again = await change({ edits: [e], marks: [{ stop_key: DRINKS, outcome: "skipped" }] });
    expect([again.status, again.json.marks[0].outcome]).toEqual([200, "done"]);
    expect((await state()).stop_outcomes.map((o) => o.outcome)).toEqual(["done"]);
  });

  it("an Undo the timer overtakes is refused whole: the marks stay with the stops that are in the plan now", async () => {
    const add = { id: id(), date: TODAY, action: "add", title: "The other bar", kind: "meal", time: "20:00" };
    const added = `${TODAY}~${add.id}`;
    await change({ edits: [add], marks: [{ stop_key: DRINKS, outcome: "skipped" }, { stop_key: added, outcome: "done" }] });
    // The fold lands after the Undo has read the change and before it is stored.
    race.before = async () => {
      await h.tripDb.prepare("UPDATE stop_edits SET applied_at='2027-02-10T21:00:00Z' WHERE id=?").bind(add.id).run();
    };
    const undo = await change({ undo: [add.id], marks: [{ stop_key: DRINKS, outcome: null }, { stop_key: added, outcome: null }] });
    expect(undo.status).toBe(409);
    expect((await state()).stop_outcomes.map((o) => o.outcome).sort()).toEqual(["done", "skipped"]);
  });

  it("a day the owner locked is closed to a traveler, whatever day the request names; the owner still changes it", async () => {
    expect((await h.call("PUT", "/api/group-rules", { after_trip: "locked" }, ALEX)).status).toBe(200);
    const title = () => ({ edits: [{ id: id(), date: PAST, action: "day_title", title: "What we did" }] });
    expect((await change(title())).json.code).toBe("past_days_locked");
    // A stop of the locked day, dated today.
    expect((await change({ edits: [{ id: id(), date: TODAY, action: "rename", stop_key: `${PAST}~n0`, title: "Sneaky" }] })).json.code).toBe("past_days_locked");
    expect((await h.call("POST", "/api/stops/edits", { id: id(), date: TODAY, action: "drop", stop_key: `${PAST}~n0` }, BLAIR)).json.code).toBe("past_days_locked");
    expect((await change({ marks: [{ stop_key: `${PAST}~n0`, outcome: "skipped" }] })).json.code).toBe("past_days_locked");
    expect((await change(title(), ALEX)).status).toBe(200);
  });

  it("a change to a stop the owner then moved to a locked day cannot be undone by a traveler, on either route", async () => {
    const rename = { id: id(), date: TODAY, action: "rename", stop_key: DRINKS, title: "Drinks at the harbour" };
    await change({ edits: [rename] });
    await h.call("PUT", "/api/group-rules", { after_trip: "locked" }, ALEX);
    expect((await change({ edits: [{ id: id(), date: TODAY, action: "move", stop_key: DRINKS, to_date: PAST }] }, ALEX)).status).toBe(200);
    expect((await change({ undo: [rename.id] })).json.code).toBe("past_days_locked");
    expect((await h.call("POST", `/api/stops/edits/${rename.id}/revert`, undefined, BLAIR)).json.code).toBe("past_days_locked");
    expect((await change({ undo: [rename.id] }, ALEX)).status).toBe(200);
  });

  it("is off without its switch, and closed to followers", async () => {
    const body = { edits: [{ id: id(), date: TODAY, action: "day_title", title: "Along the river" }] };
    expect((await change(body, MUM)).status).toBe(403);
    await h.db.prepare("DELETE FROM trip_switches").run();
    expect((await change(body)).status).toBe(404);
  });

  it("we went somewhere else instead: the new stop is Went and the first Skipped at once, and one Undo puts both back", async () => {
    await h.call("PUT", "/api/stops/outcome", { stop_key: DRINKS, outcome: "done" }, BLAIR);
    const add = { id: id(), date: TODAY, action: "add", title: "The other bar", kind: "meal", time: "20:00" };
    const marks = [{ stop_key: DRINKS, outcome: "skipped" }, { stop_key: `${TODAY}~${add.id}`, outcome: "done" }];
    expect((await change({ edits: [add], marks })).status).toBe(200);
    expect((await state()).stop_outcomes.map(({ stop_key, outcome }) => ({ stop_key, outcome }))).toEqual(marks);
    await change({ undo: [add.id], marks: [{ stop_key: DRINKS, outcome: "done" }, { stop_key: `${TODAY}~${add.id}`, outcome: null }] });
    const after = await state();
    expect([after.stop_edits.length, after.stop_outcomes.map((o) => o.outcome)]).toEqual([0, ["done"]]);
  });
});

describe("a day's history", () => {
  const history = (date: string, who = BLAIR) => h.call("GET", `/api/stops/history/${date}`, undefined, who);

  it("lists who changed what, undone changes too; putting one change back leaves a later, unrelated one alone", async () => {
    const rename = { id: id(), date: TODAY, action: "rename", stop_key: DRINKS, title: "Drinks at the harbour" };
    const title = { id: id(), date: TODAY, action: "day_title", title: "Along the river" };
    await change({ edits: [rename] });
    vi.setSystemTime(new Date("2027-02-10T21:05:00Z"));
    await change({ edits: [title] }, CASEY);
    expect((await history(TODAY)).json.edits.map((e: { id: string; set_by: string }) => [e.id, e.set_by])).toEqual([[title.id, "Casey"], [rename.id, "Blair"]]);
    expect((await change({ undo: [rename.id] }, CASEY)).status).toBe(200);
    expect((await state()).stop_edits.map((e) => e.id)).toEqual([title.id]);
    expect((await history(TODAY)).json.edits[1]).toMatchObject({ id: rename.id, reverted_by: "Casey" });
    expect((await familyDay()).title).toBe("Along the river");
  });

  it("a stop moved to another day is in both days' history, and followers never read it", async () => {
    const move = { id: id(), date: TODAY, action: "move", stop_key: DRINKS, to_date: "2027-02-12" };
    await change({ edits: [move] });
    for (const d of [TODAY, "2027-02-12"]) expect((await history(d)).json.edits.map((e: { id: string }) => e.id)).toEqual([move.id]);
    expect((await history("2027-02-13")).json.edits).toEqual([]);
    expect((await history(TODAY, MUM)).status).toBe(403);
    expect((await history("not-a-day")).status).toBe(400);
  });
});

describe("what followers see of it", () => {
  it("the new title, summary and stop name, never the notes or the way there; words that read like a price are not shown", async () => {
    const before = await familyDay();
    const name = (d: Awaited<ReturnType<typeof familyDay>>) => d.stops.map((s) => s.title);
    await change({
      edits: [
        { id: id(), date: TODAY, action: "day_title", title: "Along the river" },
        { id: id(), date: TODAY, action: "day_summary", summary: "A slow day" },
        { id: id(), date: TODAY, action: "rename", stop_key: DRINKS, title: "Drinks at the harbour" },
        { id: id(), date: TODAY, action: "notes", stop_key: DRINKS, note: "SECRETNOTE" },
        { id: id(), date: TODAY, action: "travel", stop_key: DRINKS, travel: "SECRETWAY" },
      ],
    });
    const now = await familyDay();
    expect(now).toMatchObject({ title: "Along the river", summary: "A slow day" });
    expect(name(now)).toContain("Drinks at the harbour");
    expect(JSON.stringify(now)).not.toMatch(/SECRET/);
    await change({ edits: [{ id: id(), date: TODAY, action: "day_title", title: "Dinner for €240" }, { id: id(), date: TODAY, action: "rename", stop_key: DRINKS, title: "Drinks €90" }] });
    const guarded = await familyDay();
    expect(guarded.title).toBe(before.title);
    expect(JSON.stringify(guarded)).not.toMatch(/€/);
  });
});
