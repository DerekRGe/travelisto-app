/** Today's and tomorrow's stops changed at once (C1, migration 0033): the window, who may, Undo, family's view, triage. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FamilyStop } from "../src/shared/schema";
import { createHarness, FIXTURE_TRIP, type Harness } from "./test-harness";

let h: Harness;
const BLAIR = { as: "blair@example.com" };
const CASEY = { as: "casey@example.com" };
const MUM = { as: "mum@example.com" };
const TRIAGE = { triage: true };
const TODAY = "2027-02-11";
const TOMORROW = "2027-02-12";

beforeAll(async () => {
  h = await createHarness({ settings: { timeZone: "Pacific/Apia" } });
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
/** The group rule "Who can change a day's stops directly" (worker/group-rules.ts), as Alex would set it in Settings. */
const ALEX = { as: "alex@example.com" };
const setScope = async (stop_edits: "near" | "any") => expect((await h.call("PUT", "/api/group-rules", { stop_edits }, ALEX)).status).toBe(200);

beforeEach(async () => {
  await h.reset();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-02-10T21:00:00Z")); // 10:00 on the trip's clock on the 18th
  // Most of these describe the rule "near" (today and tomorrow; the rest of the trip once it is under way).
  await setScope("near");
});
afterEach(() => {
  vi.useRealTimers();
});

let n = 0;
const id = () => `se-test${String(++n).padStart(6, "0")}`;
const post = (body: Record<string, unknown>, who: { as: string } = BLAIR, headers?: Record<string, string>) => h.call("POST", "/api/stops/edits", body, { ...who, headers });
const edits = async (who: { as: string } = BLAIR) => (await h.call("GET", "/api/state", undefined, who)).json.stop_edits as Record<string, unknown>[];
const familyStops = async () => (await h.call("GET", "/content/content.json", undefined, MUM)).json.days[0].stops as Record<string, unknown>[];

describe("stop edits", () => {
  it("any traveler drops, retimes, adds and notes a stop on today, with their name on it", async () => {
    const drop = await post({ id: id(), date: TODAY, action: "drop", stop_key: `${TODAY}~n0` }, CASEY);
    expect(drop.status).toBe(201);
    expect(drop.json).toMatchObject({ action: "drop", stop_key: `${TODAY}~n0`, set_by: "Casey" });
    expect((await post({ id: id(), date: TODAY, action: "retime", stop_key: `${TODAY}~sh-pony-up`, time: "21:00" })).status).toBe(201);
    expect((await post({ id: id(), date: TODAY, action: "add", item_id: "x-1", title: "Acrobats", kind: "activity", time: "19:00" })).status).toBe(201);
    expect((await post({ id: id(), date: TODAY, action: "note", stop_key: `${TODAY}~sh-pony-up`, note: "Ask for the terrace" })).status).toBe(201);
    const list = await edits(CASEY);
    expect(list.map((e) => e.action)).toEqual(["drop", "retime", "add", "note"]);
    expect(list[0]).not.toHaveProperty("reverted_at");
  });

  it("moves a stop to any day in the window, and not to a closed one", async () => {
    expect((await post({ id: id(), date: TODAY, action: "move", stop_key: `${TODAY}~n0`, to_date: TOMORROW })).status).toBe(201);
    expect((await post({ id: id(), date: TODAY, action: "move", stop_key: `${TODAY}~n2`, to_date: "2027-02-13" })).status).toBe(201);
    expect((await post({ id: id(), date: TODAY, action: "move", stop_key: `${TODAY}~n2`, to_date: "2027-02-10" })).status).toBe(422);
    expect((await post({ id: id(), date: TODAY, action: "move", stop_key: `${TODAY}~n2`, to_date: "2027-02-15" })).status).toBe(422);
    expect((await post({ id: id(), date: TODAY, action: "move", stop_key: `${TODAY}~n0`, to_date: TODAY })).status).toBe(400);
  });

  it("while the trip is under way any day from today to the last one is open; past days and days after the trip are closed", async () => {
    expect((await post({ id: id(), date: "2027-02-13", action: "drop", stop_key: "2027-02-13~n0" })).status).toBe(201);
    expect((await post({ id: id(), date: "2027-02-14", action: "drop", stop_key: "2027-02-14~n0" })).status).toBe(201);
    const closed = await post({ id: id(), date: "2027-02-10", action: "drop", stop_key: "2027-02-10~n0" });
    expect(closed.status).toBe(422);
    expect(closed.json.error).toMatch(/Only today and the trip days after it/);
    expect((await post({ id: id(), date: "2027-02-15", action: "drop", stop_key: "2027-02-15~n0" })).status).toBe(422);
    // Midnight trip time on the 18th to the 19th: yesterday closes.
    vi.setSystemTime(new Date("2027-02-11T11:30:00Z"));
    expect((await post({ id: id(), date: TODAY, action: "drop", stop_key: `${TODAY}~n1` })).status).toBe(422);
    // On the last day only that day (and nothing after) is open.
    vi.setSystemTime(new Date("2027-02-13T21:00:00Z"));
    expect((await post({ id: id(), date: "2027-02-14", action: "drop", stop_key: "2027-02-14~n1" })).status).toBe(201);
    expect((await post({ id: id(), date: "2027-02-13", action: "drop", stop_key: "2027-02-13~n1" })).status).toBe(422);
    expect((await post({ id: id(), date: "2027-02-15", action: "drop", stop_key: "2027-02-15~n1" })).status).toBe(422);
  });

  it("before the trip nothing changes: only today and tomorrow, with the old message", async () => {
    vi.setSystemTime(new Date("2027-02-03T21:00:00Z"));
    expect((await post({ id: id(), date: "2027-02-05", action: "drop", stop_key: "2027-02-05~n0" })).status).toBe(201);
    const later = await post({ id: id(), date: "2027-02-06", action: "drop", stop_key: "2027-02-06~n0" });
    expect(later.status).toBe(422);
    expect(later.json.error).toMatch(/today's and tomorrow's/);
    expect(later.json.code).toBe("not_today_or_tomorrow");
    // The eve of the trip: day one is tomorrow, day two is still out of reach.
    vi.setSystemTime(new Date("2027-02-07T21:00:00Z"));
    expect((await post({ id: id(), date: "2027-02-09", action: "drop", stop_key: "2027-02-09~n0" })).status).toBe(201);
    expect((await post({ id: id(), date: "2027-02-10", action: "drop", stop_key: "2027-02-10~n0" })).status).toBe(422);
  });

  it("is judged when the person acted: an edit made offline the evening before the trip doesn't reach further than the old window", async () => {
    // Made at 23:50 on 7 Nov (before the trip), sent at 00:20 on the 15th (day one).
    vi.setSystemTime(new Date("2027-02-08T11:20:00Z"));
    const eve = { "x-action-at": "2027-02-08T10:50:00Z" };
    expect((await post({ id: id(), date: "2027-02-11", action: "drop", stop_key: "2027-02-11~n0" }, BLAIR, eve)).status).toBe(422);
    expect((await post({ id: id(), date: "2027-02-11", action: "drop", stop_key: "2027-02-11~n0" })).status).toBe(201);
    // Made at 23:50 on the 25th (mid-trip), sent at 00:20 on the 26th: the 25th and the 28th count, as when it was made.
    vi.setSystemTime(new Date("2027-02-11T11:20:00Z"));
    const made = { "x-action-at": "2027-02-11T10:50:00Z" };
    expect((await post({ id: id(), date: TODAY, action: "drop", stop_key: `${TODAY}~n3` }, BLAIR, made)).status).toBe(201);
    expect((await post({ id: id(), date: "2027-02-14", action: "drop", stop_key: "2027-02-14~n3" }, BLAIR, made)).status).toBe(201);
  });

  it("an added event keeps the address a traveler typed; only an add or a rename takes one", async () => {
    const add = await post({ id: id(), date: TODAY, action: "add", title: "Potluck", kind: "activity", time: "18:00", end_time: "22:00", address: "12 Rose St, Testville" });
    expect(add.status).toBe(201);
    expect((await edits()).find((e) => e.title === "Potluck")).toMatchObject({ address: "12 Rose St, Testville", time: "18:00", end_time: "22:00" });
    for (const other of [
      { action: "note", stop_key: `${TODAY}~n0`, note: "Bring a dish" },
      { action: "drop", stop_key: `${TODAY}~n0` },
      { action: "retime", stop_key: `${TODAY}~n0`, time: "11:00" },
      { action: "move", stop_key: `${TODAY}~n0`, to_date: TOMORROW },
      { action: "optional", stop_key: `${TODAY}~n0`, optional: true },
    ])
      expect((await post({ id: id(), date: TODAY, ...other, address: "12 Rose St" })).status).toBe(400);
    const key = `${TODAY}~${add.json.id}`;
    expect((await post({ id: id(), date: TODAY, action: "rename", stop_key: key, title: "Potluck", address: "9 New St, Testville" })).status).toBe(201);
    expect((await post({ id: id(), date: TODAY, action: "add", title: "Too far", address: "x".repeat(201) })).status).toBe(400);
  });

  it("checks the shape of each action and the item against the catalogue", async () => {
    expect((await post({ id: id(), date: TODAY, action: "drop" })).status).toBe(400);
    expect((await post({ id: id(), date: TODAY, action: "retime", stop_key: `${TODAY}~n0`, time: "7pm" })).status).toBe(400);
    expect((await post({ id: id(), date: TODAY, action: "add", time: "12:00" })).status).toBe(400);
    expect((await post({ id: id(), date: TODAY, action: "drop", stop_key: `${TODAY}~n0`, time: "12:00" })).status).toBe(400);
    expect((await post({ id: "bad", date: TODAY, action: "drop", stop_key: `${TODAY}~n0` })).status).toBe(400);
    expect((await post({ id: id(), date: TODAY, action: "add", item_id: "nope-1", title: "Nope" })).status).toBe(400);
    expect((await post({ id: id(), date: TODAY, action: "add", title: "Walk by the river", kind: "free" })).status).toBe(201);
  });

  it("keeps who an added stop is for as account ids, shows the app their names, and refuses someone who is not on the trip (roadmap 3.11)", async () => {
    const added = await post({ id: id(), date: TODAY, action: "add", title: "Tea for two", kind: "free", time: "15:00", stop_group: "Blair, Casey" });
    expect(added.status, added.text).toBe(201);
    const stored = await h.tripDb.prepare("SELECT stop_group FROM stop_edits WHERE id=?").bind(added.json.id).first<{ stop_group: string }>();
    expect(stored?.stop_group).toBe(`${h.id("Blair")}+${h.id("Casey")}`);
    expect((await edits(CASEY)).find((e) => e.id === added.json.id)?.stop_group).toBe("Blair, Casey");
    // The ids come beside the names, so the app tells two people of one name apart (roadmap 3.15).
    expect((await edits(CASEY)).find((e) => e.id === added.json.id)).toMatchObject({ stop_group_ids: [h.id("Blair"), h.id("Casey")] });
    // A rename is the next answer's name; ids written directly are the same thing.
    await h.db.prepare("UPDATE trip_members SET display_name='Bea' WHERE trip_id='fixture' AND user_id=?").bind(h.id("Blair")).run();
    expect((await edits(CASEY)).find((e) => e.id === added.json.id)?.stop_group).toBe("Bea, Casey");
    expect((await post({ id: id(), date: TODAY, action: "add", title: "Solo", kind: "free", stop_group: h.id("Casey") })).status).toBe(201);
    const nobody = await post({ id: id(), date: TODAY, action: "add", title: "Ghost walk", kind: "free", stop_group: "Nobody Here" });
    expect(nobody.status).toBe(400);
    expect(nobody.json.error).toContain("stop_group");
    // Family are served the names of the same stop, and no ids.
    const family = JSON.stringify(await familyStops());
    expect(family).toContain("Bea, Casey");
    expect(family).not.toContain(h.id("Casey"));
  });

  it("is for travelers only", async () => {
    expect((await post({ id: id(), date: TODAY, action: "drop", stop_key: `${TODAY}~n0` }, MUM)).status).toBe(403);
    expect((await h.call("POST", "/api/stops/edits/se-test999999/revert", undefined, MUM)).status).toBe(403);
    expect((await h.call("POST", "/api/triage/stop-edits/applied", { applied: ["se-test999999"] }, BLAIR)).status).toBe(401);
  });

  it("a retry is the same edit: by idempotency key, or by its own id", async () => {
    const body = { id: id(), date: TODAY, action: "drop", stop_key: `${TODAY}~n0` };
    const key = { "x-idempotency-key": "w-retry-123456" };
    const a = await post(body, BLAIR, key);
    const b = await post(body, BLAIR, key);
    expect(b.status).toBe(201);
    expect(b.headers.get("x-idempotent-replay")).toBe("1");
    expect((await post(body)).json).toEqual(a.json);
    expect((await post({ ...body, stop_key: `${TODAY}~sh-pony-up` })).status).toBe(409);
    expect(await edits()).toHaveLength(1);
  });

  it("Undo reverts it for everyone, and Undo again restores it", async () => {
    const e = id();
    await post({ id: e, date: TODAY, action: "drop", stop_key: `${TODAY}~n0` });
    const r = await h.call("POST", `/api/stops/edits/${e}/revert`, undefined, CASEY);
    expect(r.json).toMatchObject({ id: e, reverted_by: "Casey" });
    expect(await edits()).toEqual([]);
    expect((await h.call("POST", `/api/stops/edits/${e}/revert`, undefined, CASEY)).status).toBe(200);
    const back = await h.call("POST", `/api/stops/edits/${e}/restore`, undefined, BLAIR);
    expect(back.json).not.toHaveProperty("reverted_at");
    expect(await edits()).toHaveLength(1);
    expect((await h.call("POST", "/api/stops/edits/se-missing000/revert", undefined, BLAIR)).status).toBe(404);
    // Once the day is over it stays as it is.
    vi.setSystemTime(new Date("2027-02-11T21:00:00Z"));
    expect((await h.call("POST", `/api/stops/edits/${e}/revert`, undefined, BLAIR)).status).toBe(422);
  });
});

describe("what family see", () => {
  it("the result only: dropped, retimed, added and moved stops, without notes or who", async () => {
    await post({ id: id(), date: TODAY, action: "drop", stop_key: `${TODAY}~n0` });
    await post({ id: id(), date: TODAY, action: "retime", stop_key: `${TODAY}~sh-pony-up`, time: "21:00" });
    await post({ id: id(), date: TODAY, action: "add", title: "Massage", kind: "free", time: "15:00", note: "Paid €300 cash, ask for Lily", address: "7 Elm Rd" });
    const stops = await familyStops();
    expect(stops).toEqual([
      { time: "15:00", title: "Massage", kind: "free" },
      { time: "21:00", title: "Drinks" },
    ]);
    for (const s of stops) expect(FamilyStop.safeParse(s).success).toBe(true);
    expect(JSON.stringify(stops)).not.toMatch(/Blair|Lily|300|se-test|Elm/);
  });

  it("an added stop that reads like a price never reaches them, and an item they don't have loses its link", async () => {
    await post({ id: id(), date: TODAY, action: "add", title: "Dinner €500 set menu", time: "18:00" });
    await post({ id: id(), date: TODAY, action: "add", item_id: "x-1", title: "Acrobats", time: "19:00" });
    const titles = (await familyStops()).map((s) => s.title);
    expect(titles).toContain("Acrobats");
    expect(titles.join()).not.toMatch(/500/);
    expect((await familyStops()).find((s) => s.title === "Acrobats")).not.toHaveProperty("ref");
  });

  it("a stop moved to tomorrow leaves today; Undo brings it back", async () => {
    const e = id();
    await post({ id: e, date: TODAY, action: "move", stop_key: `${TODAY}~sh-pony-up`, to_date: TOMORROW });
    expect((await familyStops()).map((s) => s.title)).toEqual(["Lunch"]);
    await h.call("POST", `/api/stops/edits/${e}/revert`, undefined, BLAIR);
    expect((await familyStops()).map((s) => s.title)).toEqual(["Lunch", "Drinks"]);
  });
});

describe("triage hand-off", () => {
  it("lists edits once their day is over, and an ack marks them applied and carries keys over", async () => {
    const drop = id();
    const reverted = id();
    await post({ id: drop, date: TODAY, action: "drop", stop_key: `${TODAY}~n0` });
    await post({ id: reverted, date: TODAY, action: "add", title: "Tea", time: "16:00" });
    await post({ id: id(), date: TOMORROW, action: "retime", stop_key: `${TOMORROW}~n3`, time: "10:00" });
    await h.call("POST", `/api/stops/edits/${reverted}/revert`, undefined, BLAIR);
    await h.call("PUT", "/api/stops/outcome", { stop_key: `${TODAY}~n2`, outcome: "done" }, BLAIR);
    // Not while the day is on.
    expect((await h.call("GET", "/api/triage/pending", undefined, TRIAGE)).json.stop_edits).toEqual([]);
    // Nor for a day after the last change: someone may still be putting it right (02-10T21:00Z is when these were made).
    for (const at of ["2027-02-11T12:00:00Z", "2027-02-11T20:59:00Z"]) {
      vi.setSystemTime(new Date(at));
      expect((await h.call("GET", "/api/triage/pending", undefined, TRIAGE)).json.stop_edits, at).toEqual([]);
    }
    vi.setSystemTime(new Date("2027-02-11T21:00:00Z"));
    const pending = (await h.call("GET", "/api/triage/pending", undefined, TRIAGE)).json.stop_edits as { id: string }[];
    expect(pending.map((e) => e.id)).toEqual([drop]);
    const ack = await h.call("POST", "/api/triage/stop-edits/applied", { applied: [drop, "se-unknown000"], renames: { [`${TODAY}~n2`]: `${TODAY}~n1` } }, TRIAGE);
    expect(ack.json).toMatchObject({ ok: true, applied: 1, unmatched: ["se-unknown000"] });
    expect((await h.call("GET", "/api/triage/pending", undefined, TRIAGE)).json.stop_edits).toEqual([]);
    const outcomes = (await h.call("GET", "/api/state", undefined, BLAIR)).json.stop_outcomes as { stop_key: string }[];
    expect(outcomes.map((o) => o.stop_key)).toEqual([`${TODAY}~n1`]);
    // Applied edits still reach phones for a while (until the deploy that has them), marked applied.
    expect((await edits()).find((e) => e.id === drop)).toHaveProperty("applied_at");
    // And can no longer be undone here.
    expect((await h.call("POST", `/api/stops/edits/${drop}/revert`, undefined, BLAIR)).status).toBe(409);
  });
});

describe("an event's typed address (migration 0102)", () => {
  it("is listed for triage at once, whatever its day; placing it links the event to the place, and it leaves the list", async () => {
    const party = id();
    await post({ id: party, date: TOMORROW, action: "add", title: "Potluck", kind: "activity", time: "18:00", address: "12 Rose St" });
    await post({ id: id(), date: TOMORROW, action: "add", title: "No address", time: "19:00" });
    const listed = (await h.call("GET", "/api/triage/pending", undefined, TRIAGE)).json.stop_places as { id: string; address: string }[];
    expect(listed).toEqual([expect.objectContaining({ id: party, address: "12 Rose St" })]);
    const placed = await h.call("POST", "/api/triage/stop-edits/placed", { placed: [{ id: party, item_id: "pl-potluck" }, { id: "se-unknown000", item_id: "pl-x" }] }, TRIAGE);
    expect(placed.json).toMatchObject({ ok: true, placed: 1, unmatched: ["se-unknown000"] });
    expect((await edits()).find((e) => e.id === party)).toMatchObject({ item_id: "pl-potluck", address: "12 Rose St" });
    expect((await h.call("GET", "/api/triage/pending", undefined, TRIAGE)).json.stop_places).toEqual([]);
    // Once only: a second placing changes nothing.
    expect((await h.call("POST", "/api/triage/stop-edits/placed", { placed: [{ id: party, item_id: "pl-other" }] }, TRIAGE)).json).toMatchObject({ placed: 0 });
  });

  it("a rename lists only the address the stop has now: a name-only change keeps its place, a new one replaces the old, an empty one clears it (#151)", async () => {
    const pending = async () => ((await h.call("GET", "/api/triage/pending", undefined, TRIAGE)).json.stop_places as { id: string; address: string }[]).map((e) => e.address);
    const party = id();
    await post({ id: party, date: TOMORROW, action: "add", title: "Potluck", kind: "activity", time: "18:00", address: "12 Rose St" });
    await h.call("POST", "/api/triage/stop-edits/placed", { placed: [{ id: party, item_id: "pl-potluck" }] }, TRIAGE);
    const key = `${TOMORROW}~${party}`;
    // The dialog sends the whole stop: a new name with the same address carries the place along, and nothing is listed.
    const same = await post({ id: id(), date: TOMORROW, action: "rename", stop_key: key, title: "Big potluck", address: "12 Rose St" });
    expect(same.json).toMatchObject({ item_id: "pl-potluck" });
    expect(await pending()).toEqual([]);
    // Two new addresses in a row: only the latest is listed, and the add's own is not.
    await post({ id: id(), date: TOMORROW, action: "rename", stop_key: key, title: "Big potluck", address: "1 First Rd" });
    await post({ id: id(), date: TOMORROW, action: "rename", stop_key: key, title: "Big potluck", address: "2 Second Rd" });
    expect(await pending()).toEqual(["2 Second Rd"]);
    // "" takes the address away: nothing to put on the map.
    expect((await post({ id: id(), date: TOMORROW, action: "rename", stop_key: key, title: "Big potluck", address: "" })).status).toBe(201);
    expect(await pending()).toEqual([]);
    // An add never sends one empty.
    expect((await post({ id: id(), date: TOMORROW, action: "add", title: "Picnic", address: "" })).status).toBe(400);
  });

  it("a change of kind or name that says no address leaves the one waiting for its place, and the place once it is made", async () => {
    const pending = async () => ((await h.call("GET", "/api/triage/pending", undefined, TRIAGE)).json.stop_places as { id: string }[]).map((e) => e.id);
    const [party, where] = [id(), id()];
    const key = `${TOMORROW}~${party}`;
    const rename = (x: object) => post({ id: id(), date: TOMORROW, action: "rename", stop_key: key, title: "Potluck", same_name: true, ...x });
    await post({ id: party, date: TOMORROW, action: "add", title: "Potluck", kind: "activity", time: "18:00", address: "12 Rose St" });
    expect((await rename({ id: where, address: "1 First Rd" })).status).toBe(201);
    expect((await rename({ kind: "meal" })).status).toBe(201);
    expect(await pending()).toEqual([where]);
    await h.call("POST", "/api/triage/stop-edits/placed", { placed: [{ id: where, item_id: "pl-first" }] }, TRIAGE);
    await rename({ kind: "show" });
    // A page from before this sends the address again, unchanged: it still carries the place.
    expect((await rename({ address: "1 First Rd" })).json).toMatchObject({ item_id: "pl-first" });
    expect(await pending()).toEqual([]);
  });

  it("a place from our list keeps its own address: its rename takes no Where (#151)", async () => {
    const item = "x-1";
    const add = id();
    expect((await post({ id: add, date: TOMORROW, action: "add", item_id: item, title: "Lunch spot", time: "12:00" })).status).toBe(201);
    const key = `${TOMORROW}~${add}`;
    expect((await post({ id: id(), date: TOMORROW, action: "rename", stop_key: key, title: "Lunch", address: "5 Side St" })).status).toBe(400);
    expect((await post({ id: id(), date: TOMORROW, action: "rename", stop_key: key, title: "Lunch" })).status).toBe(201);
  });

  it("is triage's to place: a traveler can't", async () => {
    expect((await h.call("POST", "/api/triage/stop-edits/placed", { placed: [{ id: id(), item_id: "pl-x" }] }, BLAIR)).status).toBe(401);
  });
});

describe("blocks and planned ends (migration 0045)", () => {
  const BLOCK = `${TODAY}~n4`;

  it("adds a block (start, end, places) and a stop with a planned end; refs come back as a list", async () => {
    const block = id();
    expect((await post({ id: block, date: TODAY, action: "add", title: "Shopping", kind: "shopping", time: "13:00", end_time: "18:00", refs: ["x-1", "h-1"], item_id: "h-2" })).status).toBe(201);
    expect((await post({ id: id(), date: TODAY, action: "add", title: "Market", time: "19:00", end_time: "21:00" })).status).toBe(201);
    const row = (await edits()).find((e) => e.id === block);
    expect(row).toMatchObject({ action: "add", time: "13:00", end_time: "18:00", refs: ["x-1", "h-1"], item_id: "h-2" });
  });

  it("refuses a block without an end, an end before the start, an unknown or repeated place", async () => {
    expect((await post({ id: id(), date: TODAY, action: "add", title: "Shopping", time: "13:00", refs: ["x-1"] })).status).toBe(400);
    expect((await post({ id: id(), date: TODAY, action: "add", title: "Shopping", time: "13:00", end_time: "12:00", refs: ["x-1"] })).status).toBe(400);
    expect((await post({ id: id(), date: TODAY, action: "add", title: "Shopping", end_time: "12:00" })).status).toBe(400);
    expect((await post({ id: id(), date: TODAY, action: "add", title: "Shopping", time: "13:00", end_time: "18:00", refs: ["x-1", "x-1"] })).status).toBe(400);
    expect((await post({ id: id(), date: TODAY, action: "add", title: "Shopping", time: "13:00", end_time: "18:00", refs: ["nope-1"] })).status).toBe(400);
  });

  it("puts a place in a block and takes one out (one edit per place), with Undo", async () => {
    const put = id();
    expect((await post({ id: put, date: TODAY, action: "block", stop_key: BLOCK, item_id: "x-1", member: "in" })).status).toBe(201);
    expect((await post({ id: id(), date: TODAY, action: "block", stop_key: BLOCK, item_id: "h-1", member: "out" })).status).toBe(201);
    expect((await post({ id: id(), date: TODAY, action: "block", stop_key: BLOCK, item_id: "x-1" })).status).toBe(400);
    expect((await post({ id: id(), date: TODAY, action: "block", stop_key: BLOCK, item_id: "x-1", member: "in", time: "13:00" })).status).toBe(400);
    expect((await post({ id: id(), date: TODAY, action: "block", stop_key: BLOCK, item_id: "nope-1", member: "in" })).status).toBe(400);
    expect((await h.call("POST", `/api/stops/edits/${put}/revert`, undefined, BLAIR)).json).toHaveProperty("reverted_at");
    // Outside the window, like every edit.
    expect((await post({ id: id(), date: "2027-02-10", action: "block", stop_key: "2027-02-10~n4", item_id: "x-1", member: "in" })).status).toBe(422);
  });

  it('retime carries an end, or "" to take it away', async () => {
    expect((await post({ id: id(), date: TODAY, action: "retime", stop_key: BLOCK, time: "14:00", end_time: "17:00" })).status).toBe(201);
    expect((await post({ id: id(), date: TODAY, action: "retime", stop_key: `${TODAY}~n0`, time: "09:00", end_time: "" })).status).toBe(201);
    expect((await post({ id: id(), date: TODAY, action: "retime", stop_key: `${TODAY}~n0`, time: "09:00", end_time: "08:00" })).status).toBe(400);
    const list = await edits();
    expect(list.map((e) => e.end_time)).toEqual(["17:00", ""]);
  });

  it("a place in a block has its own Went, and a rename carries it over with the block", async () => {
    expect((await h.call("PUT", "/api/stops/outcome", { stop_key: `${BLOCK}#x-1`, outcome: "done" }, BLAIR)).status).toBe(200);
    expect((await h.call("PUT", "/api/stops/outcome", { stop_key: `${BLOCK}#X 1`, outcome: "done" }, BLAIR)).status).toBe(400);
    await h.call("PUT", "/api/stops/outcome", { stop_key: BLOCK, outcome: "done" }, BLAIR);
    const drop = id();
    await post({ id: drop, date: TODAY, action: "drop", stop_key: `${TODAY}~n0` });
    vi.setSystemTime(new Date("2027-02-11T21:00:00Z"));
    await h.call("POST", "/api/triage/stop-edits/applied", { applied: [drop], renames: { [BLOCK]: `${TODAY}~n3` } }, TRIAGE);
    const outcomes = ((await h.call("GET", "/api/state", undefined, BLAIR)).json.stop_outcomes as { stop_key: string }[]).map((o) => o.stop_key).sort();
    expect(outcomes).toEqual([`${TODAY}~n3`, `${TODAY}~n3#x-1`]);
  });
});

describe("review of far-ahead edits (migration 0044)", () => {
  const pending = async () => (await h.call("GET", "/api/triage/pending", undefined, TRIAGE)).json.stop_reviews as { id: string; action: string }[];

  it("lists any change onto a day after tomorrow (add, move, drop, retime), and nothing for today, tomorrow or notes", async () => {
    const far = id();
    const farMove = id();
    await post({ id: far, date: "2027-02-13", action: "add", title: "Hotpot", kind: "meal", time: "19:00" });
    await post({ id: farMove, date: TODAY, action: "move", stop_key: `${TODAY}~n0`, to_date: "2027-02-14" });
    await post({ id: id(), date: TODAY, action: "add", title: "Tea", time: "16:00" });
    await post({ id: id(), date: TOMORROW, action: "add", title: "Dumplings", time: "12:00" });
    await post({ id: id(), date: TODAY, action: "move", stop_key: `${TODAY}~n1`, to_date: TOMORROW });
    const farDrop = id();
    const farRetime = id();
    await post({ id: farDrop, date: "2027-02-13", action: "drop", stop_key: "2027-02-13~n0" });
    await post({ id: farRetime, date: "2027-02-13", action: "retime", stop_key: "2027-02-13~n1", time: "10:00" });
    await post({ id: id(), date: "2027-02-13", action: "note", stop_key: "2027-02-13~n1", note: "Book ahead" });
    expect((await pending()).map((e) => e.id)).toEqual([far, farMove, farDrop, farRetime]);
    // Kept apart from the write-back list.
    expect((await h.call("GET", "/api/triage/pending", undefined, TRIAGE)).json.stop_edits).toEqual([]);
  });

  it("is judged by when the edit was made: still reviewed once its day is tomorrow, not once it has started", async () => {
    const e = id();
    await post({ id: e, date: "2027-02-13", action: "add", title: "Hotpot", time: "19:00" });
    vi.setSystemTime(new Date("2027-02-11T21:00:00Z"));
    expect((await pending()).map((x) => x.id)).toEqual([e]);
    vi.setSystemTime(new Date("2027-02-12T21:00:00Z"));
    expect(await pending()).toEqual([]);
  });

  it("an undone edit is not reviewed", async () => {
    const e = id();
    await post({ id: e, date: "2027-02-13", action: "add", title: "Hotpot", time: "19:00" });
    await h.call("POST", `/api/stops/edits/${e}/revert`, undefined, BLAIR);
    expect(await pending()).toEqual([]);
  });

  it("marks edits reviewed once, with the proposal that was opened, and shows it on the edit", async () => {
    const a = id();
    const b = id();
    await post({ id: a, date: "2027-02-13", action: "add", title: "Hotpot", time: "19:00" });
    await post({ id: b, date: "2027-02-14", action: "add", title: "Massage", time: "15:00" });
    const r = await h.call("POST", "/api/triage/stop-edits/reviewed", { reviewed: [{ id: a, changeset: "2027-02-11-01" }, { id: b }, { id: "se-unknown000" }] }, TRIAGE);
    expect(r.json).toMatchObject({ ok: true, reviewed: 2, unmatched: ["se-unknown000"] });
    expect(await pending()).toEqual([]);
    const list = await edits();
    expect(list.find((e) => e.id === a)).toMatchObject({ review_changeset: "2027-02-11-01" });
    expect(list.find((e) => e.id === a)).toHaveProperty("reviewed_at");
    expect(list.find((e) => e.id === b)).not.toHaveProperty("review_changeset");
    // Once: a second pass doesn't overwrite it.
    const again = await h.call("POST", "/api/triage/stop-edits/reviewed", { reviewed: [{ id: a, changeset: "2027-02-11-09" }] }, TRIAGE);
    expect(again.json).toMatchObject({ reviewed: 0, unmatched: [a] });
    expect((await edits()).find((e) => e.id === a)).toMatchObject({ review_changeset: "2027-02-11-01" });
    // The edit stays in the plan while the proposal is open: nothing reverted it.
    expect((await edits()).find((e) => e.id === a)).not.toHaveProperty("reverted_at");
  });

  it("is for triage only, and checks the shape", async () => {
    expect((await h.call("POST", "/api/triage/stop-edits/reviewed", { reviewed: [{ id: "se-test999999" }] }, BLAIR)).status).toBe(401);
    expect((await h.call("POST", "/api/triage/stop-edits/reviewed", { reviewed: [] }, TRIAGE)).status).toBe(400);
    expect((await h.call("POST", "/api/triage/stop-edits/reviewed", { reviewed: [{ id: "se-test999999", changeset: "nope" }] }, TRIAGE)).status).toBe(400);
  });

  it("never reaches family", async () => {
    await post({ id: id(), date: "2027-02-13", action: "add", title: "Hotpot", time: "19:00" });
    expect(JSON.stringify((await h.call("GET", "/content/content.json", undefined, MUM)).json)).not.toMatch(/review/);
  });
});

describe('the group rule "any": every trip day, any time', () => {
  beforeEach(async () => {
    await setScope("any");
    vi.setSystemTime(new Date("2026-11-26T21:00:00Z")); // 27 Nov 2026 on the trip's clock, months before the trip
  });

  it("adds, drops, retimes, moves and marks optional on a trip day months ahead; past days and days after the trip stay closed", async () => {
    expect((await post({ id: id(), date: "2027-02-13", action: "add", title: "Hotpot", kind: "meal", time: "19:00" })).status).toBe(201);
    expect((await post({ id: id(), date: "2027-02-13", action: "drop", stop_key: "2027-02-13~n0" })).status).toBe(201);
    expect((await post({ id: id(), date: "2027-02-13", action: "retime", stop_key: "2027-02-13~n1", time: "10:00" })).status).toBe(201);
    expect((await post({ id: id(), date: TODAY, action: "move", stop_key: `${TODAY}~n0`, to_date: TOMORROW })).status).toBe(201);
    expect((await post({ id: id(), date: TODAY, action: "optional", stop_key: `${TODAY}~sh-pony-up`, optional: true })).status).toBe(201);
    const after = await post({ id: id(), date: "2027-02-15", action: "drop", stop_key: "2027-02-15~n0" });
    expect(after.status).toBe(422);
    expect(after.json.error).toMatch(/trip days after it/);
    expect((await post({ id: id(), date: "2026-11-26", action: "drop", stop_key: "2026-11-26~n0" })).status).toBe(422);
  });

  it("the same edit is refused under \"near\", and Undo follows the rule as it is now", async () => {
    const e = id();
    expect((await post({ id: e, date: "2027-02-13", action: "drop", stop_key: "2027-02-13~n0" })).status).toBe(201);
    await setScope("near");
    expect((await post({ id: id(), date: "2027-02-13", action: "drop", stop_key: "2027-02-13~n1" })).status).toBe(422);
    expect((await h.call("POST", `/api/stops/edits/${e}/revert`, undefined, BLAIR)).status).toBe(422);
    await setScope("any");
    expect((await h.call("POST", `/api/stops/edits/${e}/revert`, undefined, BLAIR)).status).toBe(200);
  });

  it("edits that far ahead go to triage review, not to the write-back list", async () => {
    const a = id();
    const b = id();
    await post({ id: a, date: "2027-02-13", action: "add", title: "Hotpot", time: "19:00" });
    await post({ id: b, date: "2027-02-13", action: "optional", stop_key: "2027-02-13~n1", optional: true });
    const p = (await h.call("GET", "/api/triage/pending", undefined, TRIAGE)).json;
    expect((p.stop_reviews as { id: string }[]).map((x) => x.id)).toEqual([a, b]);
    expect(p.stop_edits).toEqual([]);
  });
});

describe('the group rule "After the trip"', () => {
  const setAfter = async (after_trip: "locked" | "admin") => expect((await h.call("PUT", "/api/group-rules", { after_trip }, ALEX)).status).toBe(200);
  beforeEach(async () => {
    await setScope("any");
    vi.setSystemTime(new Date("2027-02-22T21:00:00Z")); // 23 Feb 2027 on the trip's clock, after the last trip day
  });

  it('"admin": only the administrator can still change a trip day; nobody can change a day outside the trip', async () => {
    await setAfter("admin");
    expect((await post({ id: id(), date: TODAY, action: "add", title: "The cafe we forgot to note", kind: "meal", time: "10:30" }, ALEX)).status).toBe(201);
    expect((await post({ id: id(), date: TODAY, action: "drop", stop_key: `${TODAY}~n0` }, ALEX)).status).toBe(201);
    const blair = await post({ id: id(), date: TODAY, action: "drop", stop_key: `${TODAY}~n1` }, BLAIR);
    expect(blair.status).toBe(422);
    expect(blair.json.error).toMatch(/trip is over/);
    expect((await post({ id: id(), date: "2027-02-15", action: "add", title: "Extra day" }, ALEX)).status).toBe(422);
  });

  it('"locked": not even the administrator', async () => {
    await setAfter("locked");
    expect((await post({ id: id(), date: TODAY, action: "drop", stop_key: `${TODAY}~n0` }, ALEX)).status).toBe(422);
    expect((await post({ id: id(), date: TODAY, action: "drop", stop_key: `${TODAY}~n0` }, BLAIR)).status).toBe(422);
  });

  it("during the trip the rule changes nothing: a day that has passed stays closed, even to the administrator", async () => {
    await setAfter("admin");
    vi.setSystemTime(new Date("2027-02-11T21:00:00Z")); // 12 Feb on the trip's clock
    expect((await post({ id: id(), date: "2027-02-10", action: "drop", stop_key: "2027-02-10~n0" }, ALEX)).status).toBe(422);
  });
});

describe("past days open (switch past-days-open, decided 2026-12-31)", () => {
  const PASSED = "2027-02-10";
  const lock = async (after_trip: "locked" | "admin") => expect((await h.call("PUT", "/api/group-rules", { after_trip }, ALEX)).status).toBe(200);
  const order = (who: { as: string }) => h.call("PUT", "/api/stops/order", { date: PASSED, order: [`${PASSED}~n1`, `${PASSED}~n0`] }, who);
  beforeEach(async () => {
    await h.db.prepare("INSERT OR IGNORE INTO trip_switches (trip_id,name,turned_on_at,turned_on_by) VALUES (?,'past-days-open','2026-12-31T00:00:00Z','x')").bind(FIXTURE_TRIP.id).run();
    await setScope("any");
  });
  afterEach(async () => {
    await h.db.prepare("DELETE FROM trip_switches").run();
  });

  for (const [when, at] of [["during the trip", "2027-02-11T21:00:00Z"], ["after it", "2027-02-22T21:00:00Z"]] as const)
    it(`${when}: any traveler adds a stop to a passed day and undoes it; a lock stops them, never the owner`, async () => {
      vi.setSystemTime(new Date(at));
      const a = id();
      expect((await post({ id: a, date: PASSED, action: "add", title: "Corner cafe", time: "12:30" }, BLAIR)).status).toBe(201);
      expect((await h.call("POST", `/api/stops/edits/${a}/revert`, undefined, CASEY)).status).toBe(200);
      expect((await order(BLAIR)).status).toBe(200);
      await lock("locked");
      const refused = await post({ id: id(), date: PASSED, action: "add", title: "Corner cafe", time: "12:30" }, BLAIR);
      expect(refused.status).toBe(422);
      expect(refused.json.code).toBe("past_days_locked");
      expect((await order(BLAIR)).status).toBe(422);
      expect((await post({ id: id(), date: PASSED, action: "add", title: "Corner cafe", time: "12:30" }, ALEX)).status).toBe(201);
      expect((await order(ALEX)).status).toBe(200);
      await lock("admin");
      expect((await post({ id: id(), date: PASSED, action: "drop", stop_key: `${PASSED}~n0` }, BLAIR)).status).toBe(201);
      expect((await post({ id: id(), date: "2027-02-08", action: "add", title: "Before the trip" }, ALEX)).status).toBe(422);
    });

  it("the lock counts by the clock now: a change the phone says was made before midnight is refused all the same", async () => {
    const TOLD = { ...BLAIR, headers: { "x-action-at": "2027-02-10T10:30:00Z" } }; // 23:30 on the day itself
    vi.setSystemTime(new Date("2027-02-10T10:30:00Z"));
    const a = id();
    expect((await post({ id: a, date: PASSED, action: "add", title: "Corner cafe", time: "12:30" }, BLAIR)).status).toBe(201);
    vi.setSystemTime(new Date("2027-02-10T12:00:00Z")); // 01:00 the next day
    const answers = async () => {
      const said = [
        await post({ id: id(), date: PASSED, action: "add", title: "Late cafe", time: "13:30" }, TOLD),
        await post({ id: id(), date: "2027-02-11", action: "move", stop_key: "2027-02-11~n0", to_date: PASSED }, TOLD),
        await h.call("POST", `/api/stops/edits/${a}/revert`, undefined, TOLD),
        await h.call("PUT", "/api/stops/order", { date: PASSED, order: [`${PASSED}~n1`, `${PASSED}~n0`] }, TOLD),
      ];
      return said.map((r) => `${r.status} ${r.json.code ?? ""}`);
    };
    await lock("locked");
    expect(await answers()).toEqual(Array(4).fill("422 past_days_locked"));
    await lock("admin");
    expect(await answers()).toEqual(["201 ", "201 ", "200 ", "200 "]);
  });
});

describe("marking a stop optional (migration 0047)", () => {
  it("marks a stop optional or not, latest wins, comes back as a boolean, with Undo", async () => {
    const on = id();
    const off = id();
    expect((await post({ id: on, date: TODAY, action: "optional", stop_key: `${TODAY}~sh-pony-up`, optional: true })).json).toMatchObject({ action: "optional", optional: true });
    expect((await post({ id: off, date: TODAY, action: "optional", stop_key: `${TODAY}~n1`, optional: false }, CASEY)).status).toBe(201);
    const list = await edits();
    expect(list.find((e) => e.id === on)).toMatchObject({ optional: true, set_by: "Blair" });
    expect(list.find((e) => e.id === off)).toMatchObject({ optional: false, set_by: "Casey" });
    expect((await h.call("POST", `/api/stops/edits/${on}/revert`, undefined, BLAIR)).status).toBe(200);
    expect((await edits()).map((e) => e.id)).toEqual([off]);
  });

  it("checks the shape: it needs a stop and true or false, and no other action takes it", async () => {
    expect((await post({ id: id(), date: TODAY, action: "optional", stop_key: `${TODAY}~n1` })).status).toBe(400);
    expect((await post({ id: id(), date: TODAY, action: "optional", optional: true })).status).toBe(400);
    expect((await post({ id: id(), date: TODAY, action: "optional", stop_key: `${TODAY}~n1`, optional: "yes" })).status).toBe(400);
    expect((await post({ id: id(), date: TODAY, action: "drop", stop_key: `${TODAY}~n1`, optional: true })).status).toBe(400);
  });

  it("a stop marked optional leaves family's day until someone marks it Went", async () => {
    expect((await familyStops()).map((s) => s.title)).toContain("Drinks");
    await post({ id: id(), date: TODAY, action: "optional", stop_key: `${TODAY}~sh-pony-up`, optional: true });
    const after = await familyStops();
    expect(after.map((s) => s.title)).not.toContain("Drinks");
    expect(JSON.stringify(after)).not.toMatch(/"optional"/);
    expect((await h.call("PUT", "/api/stops/outcome", { stop_key: `${TODAY}~sh-pony-up`, outcome: "done" }, BLAIR)).status).toBe(200);
    expect((await familyStops()).map((s) => s.title)).toContain("Drinks");
  });
});

describe("renaming a stop added in the app (migration 0105)", () => {
  it("retitles an added stop for everyone, latest wins, and Undo takes the rename back", async () => {
    const add = id();
    const one = id();
    const two = id();
    expect((await post({ id: add, date: TODAY, action: "add", title: "Cafe Rose", kind: "meal", time: "10:00" })).status).toBe(201);
    const key = `${TODAY}~${add}`;
    expect((await post({ id: one, date: TODAY, action: "rename", stop_key: key, title: "Cafe Roseto", title_local: "玫瑰", kind: "sight", address: "12 Quay St" }, CASEY)).json).toMatchObject({ action: "rename", stop_key: key, title: "Cafe Roseto", title_local: "玫瑰", kind: "sight", address: "12 Quay St", set_by: "Casey" });
    expect((await post({ id: two, date: TODAY, action: "rename", stop_key: key, title: "Cafe Rosa" })).status).toBe(201);
    expect((await edits()).filter((e) => e.action === "rename").map((e) => e.id)).toEqual([one, two]);
    // What everyone sees: the family plan, served from the overlay, carries the latest title.
    const titles = async () => (await familyStops()).map((s) => String(s.title));
    expect(await titles()).toContainEqual(expect.stringMatching(/^Cafe Rosa\b/));
    // It says only a name: the kind the one before it gave stays.
    expect((await familyStops()).find((s) => /^Cafe Rosa\b/.test(String(s.title)))).toMatchObject({ kind: "sight" });
    expect((await h.call("POST", `/api/stops/edits/${two}/revert`, undefined, BLAIR)).status).toBe(200);
    expect((await edits()).filter((e) => e.action === "rename").map((e) => e.id)).toEqual([one]);
    expect(await titles()).toContainEqual(expect.stringMatching(/^Cafe Roseto\b/));
    expect((await h.call("POST", `/api/stops/edits/${one}/revert`, undefined, BLAIR)).status).toBe(200);
    expect(await titles()).toContainEqual(expect.stringMatching(/^Cafe Rose\b/));
    expect(await titles()).not.toContainEqual(expect.stringMatching(/^Cafe Ros(a|eto)\b/));
  });

  it("refuses a stop that was not added in the app, one taken out again, and a rename with no title or with a field it does not take", async () => {
    const add = id();
    await post({ id: add, date: TODAY, action: "add", title: "Tea", time: "16:00" });
    const key = `${TODAY}~${add}`;
    // A stop of the day file, a key that names no edit, and the key of an edit that is not an add.
    expect((await post({ id: id(), date: TODAY, action: "rename", stop_key: `${TODAY}~sh-pony-up`, title: "Drinks 2" })).status).toBe(400);
    expect((await post({ id: id(), date: TODAY, action: "rename", stop_key: `${TODAY}~se-nothere01`, title: "Nope" })).status).toBe(400);
    const drop = id();
    await post({ id: drop, date: TODAY, action: "drop", stop_key: `${TODAY}~n0` });
    expect((await post({ id: id(), date: TODAY, action: "rename", stop_key: `${TODAY}~${drop}`, title: "Nope" })).status).toBe(400);
    // The add's key, but the edit dated on another day: the window is checked on the stop's own day.
    expect((await post({ id: id(), date: TOMORROW, action: "rename", stop_key: key, title: "Nope" })).status).toBe(400);
    // The add's id on another day is not its key.
    expect((await post({ id: id(), date: TOMORROW, action: "rename", stop_key: `${TOMORROW}~${add}`, title: "Nope" })).status).toBe(400);
    // Shape.
    expect((await post({ id: id(), date: TODAY, action: "rename", stop_key: key })).status).toBe(400);
    expect((await post({ id: id(), date: TODAY, action: "rename", stop_key: key, title: "Tea 2", time: "17:00" })).status).toBe(400);
    expect((await post({ id: id(), date: TODAY, action: "drop", stop_key: key, title: "Tea 2" })).status).toBe(400);
    // Taken out again.
    expect((await h.call("POST", `/api/stops/edits/${add}/revert`, undefined, BLAIR)).status).toBe(200);
    expect((await post({ id: id(), date: TODAY, action: "rename", stop_key: key, title: "Tea 2" })).status).toBe(409);
  });
});
