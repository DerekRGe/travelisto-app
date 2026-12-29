/** Prepare tasks changed in the app: "Not needed" / "No deadline" overrides and tasks added by a traveler. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const BLAIR = { as: "blair@example.com" };
const CASEY = { as: "casey@example.com" };

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
});

describe("prep overrides", () => {
  it("sets, replaces and clears one group row per task, shared with everyone", async () => {
    const put = await h.call("PUT", "/api/prep/override", { task_id: "prep-cash", scope: "group", state: "skip" }, BLAIR);
    expect(put.status).toBe(200);
    expect(put.json).toMatchObject({ task_id: "prep-cash", scope: "group", user: "", state: "skip", set_by: "Blair" });
    // Casey changes the same group row (no vote).
    await h.call("PUT", "/api/prep/override", { task_id: "prep-cash", scope: "group", state: "undated" }, CASEY);
    const state = (await h.call("GET", "/api/state", undefined, BLAIR)).json;
    expect(state.prep_overrides).toHaveLength(1);
    expect(state.prep_overrides[0]).toMatchObject({ state: "undated", set_by: "Casey" });
    expect((await h.call("PUT", "/api/prep/override", { task_id: "prep-cash", scope: "group", state: null }, BLAIR)).json).toEqual({ ok: true });
    expect((await h.call("GET", "/api/state", undefined, BLAIR)).json.prep_overrides).toEqual([]);
  });

  it("keeps one 'me' row per traveler, alongside the group's", async () => {
    await h.call("PUT", "/api/prep/override", { task_id: "prep-cash", scope: "me", state: "skip" }, BLAIR);
    await h.call("PUT", "/api/prep/override", { task_id: "prep-cash", scope: "me", state: "undated" }, CASEY);
    await h.call("PUT", "/api/prep/override", { task_id: "prep-cash", scope: "group", state: "undated" }, CASEY);
    const rows = (await h.call("GET", "/api/state", undefined, BLAIR)).json.prep_overrides as { scope: string; user: string; state: string }[];
    expect(rows.map((r) => `${r.scope}:${r.user}:${r.state}`).sort()).toEqual(["group::undated", "me:Blair:skip", "me:Casey:undated"]);
    // Clearing mine leaves Casey's.
    await h.call("PUT", "/api/prep/override", { task_id: "prep-cash", scope: "me", state: null }, BLAIR);
    expect((await h.call("GET", "/api/state", undefined, BLAIR)).json.prep_overrides).toHaveLength(2);
  });

  it("rejects unknown tasks and bad values, and keeps family out", async () => {
    expect((await h.call("PUT", "/api/prep/override", { task_id: "no-such-task", scope: "group", state: "skip" }, BLAIR)).status).toBe(400);
    expect((await h.call("PUT", "/api/prep/override", { task_id: "prep-cash", scope: "everyone", state: "skip" }, BLAIR)).status).toBe(400);
    expect((await h.call("PUT", "/api/prep/override", { task_id: "prep-cash", scope: "group", state: "later" }, BLAIR)).status).toBe(400);
    expect((await h.call("PUT", "/api/prep/override", { task_id: "prep-cash", scope: "group", state: "skip" }, { as: "mum@example.com" })).status).toBe(403);
  });
});

describe("tasks added in the app", () => {
  it("adds a group task that everyone sees, ticks and overrides like a plan task", async () => {
    const add = await h.call("POST", "/api/prep/custom", { topic: "money", title: "  Get small notes  ", who: "group", due: "2026-11-07" }, CASEY);
    expect(add.status).toBe(201);
    expect(add.json).toMatchObject({ topic: "money", title: "Get small notes", who: "group", due: "2026-11-07", created_by: "Casey", status: "active" });
    const id = add.json.id as string;
    expect(id).toMatch(/^pc-[a-z0-9]+$/);
    expect((await h.call("GET", "/api/state", undefined, BLAIR)).json.prep_custom.map((x: { id: string }) => x.id)).toEqual([id]);
    expect((await h.call("PUT", "/api/checklist", { item_id: id, done: true }, BLAIR)).status).toBe(200);
    expect((await h.call("PUT", "/api/prep/override", { task_id: id, scope: "me", state: "undated" }, BLAIR)).status).toBe(200);
    // Triage reads the group's ones to copy into data/prep-tasks.csv.
    const triage = await h.call("GET", "/api/triage/prep", undefined, { triage: true });
    expect(triage.status).toBe(200);
    expect(triage.json.custom.map((x: { id: string }) => x.id)).toEqual([id]);
    expect(triage.json.overrides).toHaveLength(1);
  });

  it("shows 'me' tasks only to whoever added them", async () => {
    const add = await h.call("POST", "/api/prep/custom", { topic: "apps", title: "Install Taxi", who: "me" }, BLAIR);
    expect(add.status).toBe(201);
    expect(add.json.due).toBeNull();
    expect((await h.call("GET", "/api/state", undefined, BLAIR)).json.prep_custom).toHaveLength(1);
    expect((await h.call("GET", "/api/state", undefined, CASEY)).json.prep_custom).toHaveLength(0);
    expect((await h.call("GET", "/api/triage/prep", undefined, { triage: true })).json.custom).toHaveLength(0);
  });

  it("validates the title, topic, date and who", async () => {
    const bad = [
      { topic: "money", title: "", who: "group" },
      { topic: "money", title: "x".repeat(81), who: "group" },
      { topic: "food", title: "Eat", who: "group" },
      { topic: "money", title: "Cash", who: "all" },
      { topic: "money", title: "Cash", who: "group", due: "2026-11-31" },
      { topic: "money", title: "Cash", who: "group", extra: 1 },
    ];
    for (const body of bad) expect((await h.call("POST", "/api/prep/custom", body, BLAIR)).status).toBe(400);
    expect((await h.call("POST", "/api/prep/custom", { topic: "money", title: "x".repeat(80), who: "group" }, BLAIR)).status).toBe(201);
  });

  it("lets only the creator or Alex remove one, and then it can't be ticked", async () => {
    const id = (await h.call("POST", "/api/prep/custom", { topic: "money", title: "Cash", who: "group" }, CASEY)).json.id as string;
    expect((await h.call("DELETE", `/api/prep/custom/${id}`, undefined, BLAIR)).status).toBe(403);
    expect((await h.call("DELETE", `/api/prep/custom/${id}`, undefined, { as: "alex@example.com" })).status).toBe(200);
    expect((await h.call("DELETE", `/api/prep/custom/${id}`, undefined, CASEY)).status).toBe(404);
    expect((await h.call("GET", "/api/state", undefined, CASEY)).json.prep_custom).toHaveLength(0);
    expect((await h.call("PUT", "/api/checklist", { item_id: id, done: true }, CASEY)).status).toBe(400);
    const own = (await h.call("POST", "/api/prep/custom", { topic: "money", title: "Cash", who: "me" }, CASEY)).json.id as string;
    expect((await h.call("DELETE", `/api/prep/custom/${own}`, undefined, CASEY)).status).toBe(200);
  });

  it("keeps family out", async () => {
    expect((await h.call("POST", "/api/prep/custom", { topic: "money", title: "Cash", who: "group" }, { as: "mum@example.com" })).status).toBe(403);
  });
});

describe("who a task added in the app is for", () => {
  const ALEX = { as: "alex@example.com" };
  const MUM = { as: "mum@example.com" };
  const custom = async (as: { as: string }) => (await h.call("GET", "/api/state", undefined, as)).json.prep_custom as { id: string; who: string; audience_ids: string[] | null }[];
  const audience = (id: string, ids: unknown, as: { as: string }) => h.call("PUT", `/api/prep/custom/${id}/audience`, { audience_ids: ids }, as);

  it("adds a task for named travelers by account id: everyone on the trip still gets the row, and triage reads who it is for", async () => {
    const add = await h.call("POST", "/api/prep/custom", { topic: "entry", title: "Apply for the permit", who: "group", audience_ids: [h.id("Casey")] }, BLAIR);
    expect(add.status).toBe(201);
    expect(add.json).toMatchObject({ who: "group", audience_ids: [h.id("Casey")], created_by: "Blair" });
    for (const as of [ALEX, BLAIR, CASEY]) expect(await custom(as)).toMatchObject([{ id: add.json.id, audience_ids: [h.id("Casey")] }]);
    expect((await h.call("GET", "/api/triage/prep", undefined, { triage: true })).json.custom).toMatchObject([{ id: add.json.id, audience_ids: [h.id("Casey")] }]);
    // Nobody named is everyone: the row says null, as every task from before this did.
    const plain = await h.call("POST", "/api/prep/custom", { topic: "money", title: "Cash", who: "group" }, BLAIR);
    expect(plain.json.audience_ids).toBeNull();
    expect((await custom(CASEY)).find((x) => x.id === plain.json.id)?.audience_ids).toBeNull();
  });

  it("refuses a list that is empty, repeats someone, names a follower or someone not on the trip, or sits on a task for just me", async () => {
    const bad: unknown[] = [[], [h.id("Casey"), h.id("Casey")], [h.id("Mum")], ["seed-stranger"], ["Casey"], "all", [""], [h.id("Casey"), 7]];
    for (const ids of bad) expect((await h.call("POST", "/api/prep/custom", { topic: "money", title: "Cash", who: "group", audience_ids: ids }, BLAIR)).status, JSON.stringify(ids)).toBe(400);
    expect((await h.call("POST", "/api/prep/custom", { topic: "money", title: "Cash", who: "me", audience_ids: [h.id("Casey")] }, BLAIR)).status).toBe(400);
    expect(await custom(BLAIR)).toEqual([]);
  });

  it("is changed by whoever added it or an owner, and by nobody else", async () => {
    const id = (await h.call("POST", "/api/prep/custom", { topic: "money", title: "Cash", who: "group" }, CASEY)).json.id as string;
    expect((await audience(id, [h.id("Blair")], BLAIR)).status).toBe(403);
    expect((await audience(id, [h.id("Blair")], MUM)).status).toBe(403);
    expect((await custom(CASEY))[0].audience_ids).toBeNull();
    const mine = await audience(id, [h.id("Blair"), h.id("Casey")], CASEY);
    expect(mine.status).toBe(200);
    expect(mine.json).toMatchObject({ id, who: "group", audience_ids: [h.id("Blair"), h.id("Casey")], created_by: "Casey" });
    // An owner corrects it, and back to everyone.
    expect((await audience(id, [h.id("Alex")], ALEX)).json.audience_ids).toEqual([h.id("Alex")]);
    expect((await custom(BLAIR))[0].audience_ids).toEqual([h.id("Alex")]);
    expect((await audience(id, null, ALEX)).json.audience_ids).toBeNull();
    expect((await custom(BLAIR))[0].audience_ids).toBeNull();
  });

  it("refuses a bad list, a task for just one person, and a task that is gone", async () => {
    const id = (await h.call("POST", "/api/prep/custom", { topic: "money", title: "Cash", who: "group" }, BLAIR)).json.id as string;
    for (const ids of [[], [h.id("Mum")], ["seed-stranger"], [h.id("Casey"), h.id("Casey")], "all"]) expect((await audience(id, ids, BLAIR)).status, JSON.stringify(ids)).toBe(400);
    expect((await h.call("PUT", `/api/prep/custom/${id}/audience`, {}, BLAIR)).status).toBe(400);
    expect((await h.call("PUT", `/api/prep/custom/${id}/audience`, { audience_ids: null, who: "me" }, BLAIR)).status).toBe(400);
    expect((await custom(BLAIR))[0].audience_ids).toBeNull();
    const own = (await h.call("POST", "/api/prep/custom", { topic: "money", title: "Mine", who: "me" }, BLAIR)).json.id as string;
    expect((await audience(own, [h.id("Casey")], BLAIR)).status).toBe(400);
    expect((await audience("pc-nothing", null, BLAIR)).status).toBe(404);
    await h.call("DELETE", `/api/prep/custom/${id}`, undefined, BLAIR);
    expect((await audience(id, null, BLAIR)).status).toBe(404);
  });

  it("someone who leaves the trip breaks nothing: the task stays, and the people still on it can be changed around them", async () => {
    const id = (await h.call("POST", "/api/prep/custom", { topic: "money", title: "Cash", who: "group", audience_ids: [h.id("Casey"), h.id("Blair")] }, BLAIR)).json.id as string;
    expect((await h.call("DELETE", `/api/trip/members/${h.id("Casey")}`, undefined, ALEX)).status).toBe(200);
    expect(await custom(BLAIR)).toMatchObject([{ id, audience_ids: [h.id("Casey"), h.id("Blair")] }]);
    expect((await h.call("PUT", "/api/checklist", { item_id: id, done: true }, BLAIR)).status).toBe(200);
    // Kept as they are while Alex is added; but nobody who has left can be newly named.
    expect((await audience(id, [h.id("Casey"), h.id("Blair"), h.id("Alex")], BLAIR)).status).toBe(200);
    expect((await audience(id, [h.id("Blair")], BLAIR)).status).toBe(200);
    expect((await audience(id, [h.id("Casey"), h.id("Blair")], BLAIR)).status).toBe(400);
  });

  it("answers a write sent twice with the same key once", async () => {
    const id = (await h.call("POST", "/api/prep/custom", { topic: "money", title: "Cash", who: "group" }, BLAIR)).json.id as string;
    const key = { ...BLAIR, headers: { "x-idempotency-key": "w-audience-0001" } };
    const first = await h.call("PUT", `/api/prep/custom/${id}/audience`, { audience_ids: [h.id("Casey")] }, key);
    await audience(id, null, BLAIR);
    const again = await h.call("PUT", `/api/prep/custom/${id}/audience`, { audience_ids: [h.id("Casey")] }, key);
    expect(again.status).toBe(200);
    expect(again.json).toEqual(first.json);
    // The replay changed nothing: the later write still stands.
    expect((await custom(BLAIR))[0].audience_ids).toBeNull();
  });

  /** Send a change of who it is for, hold it just before its UPDATE (after it was checked), run `meanwhile`, and let it go. */
  const raced = async (id: string, ids: string[] | null, meanwhile: () => Promise<unknown>) => {
    const held = h.hold(/UPDATE prep_custom SET audience_ids/);
    const pending = h.call("PUT", `/api/prep/custom/${id}/audience`, { audience_ids: ids }, { ...BLAIR, headers: { "x-idempotency-key": `w-raced-${id}` } });
    await held.reached;
    await meanwhile();
    held.release();
    return pending;
  };

  it("a task removed after the change was checked stays removed, and the change answers 409", async () => {
    const id = (await h.call("POST", "/api/prep/custom", { topic: "money", title: "Cash", who: "group" }, BLAIR)).json.id as string;
    const r = await raced(id, [h.id("Casey")], () => h.tripDb.prepare("UPDATE prep_custom SET status='removed' WHERE id=?").bind(id).run());
    expect([r.status, r.json?.code]).toEqual([409, "changed_meanwhile"]);
    expect(await h.tripDb.prepare("SELECT status, audience_ids FROM prep_custom WHERE id=?").bind(id).first()).toEqual({ status: "removed", audience_ids: null });
  });

  it("people changed after the change was checked are not overwritten, and the change answers 409", async () => {
    const id = (await h.call("POST", "/api/prep/custom", { topic: "money", title: "Cash", who: "group" }, BLAIR)).json.id as string;
    const r = await raced(id, [h.id("Casey")], () => h.tripDb.prepare("UPDATE prep_custom SET audience_ids=? WHERE id=?").bind(JSON.stringify([h.id("Alex")]), id).run());
    expect([r.status, r.json?.code]).toEqual([409, "changed_meanwhile"]);
    expect((await custom(BLAIR))[0].audience_ids).toEqual([h.id("Alex")]);
    // Nothing was stored under its key: sent again, it is checked afresh against the row as it is now.
    const again = await h.call("PUT", `/api/prep/custom/${id}/audience`, { audience_ids: [h.id("Casey")] }, { ...BLAIR, headers: { "x-idempotency-key": `w-raced-${id}` } });
    expect(again.status).toBe(200);
    expect((await custom(BLAIR))[0].audience_ids).toEqual([h.id("Casey")]);
  });
});
