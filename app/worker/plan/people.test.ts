/**
 * People in the plan (roadmap 3.11): a plan field that names a person holds the account's id. The write routes and the check and publish
 * refuse an id that is not on THIS trip, with one sentence naming the field; a former member's id and a placeholder are accepted; the published
 * files carry ids, and names come from the roster where they are shown, so a rename needs no republish (followers are served names by the Worker).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_ROOT } from "../../scripts/content-root";
import { readPlanFolder } from "../../scripts/plan-folder";
import { notOnTripMessage } from "../../src/shared/plan/people";
import type { PlanSource } from "../../src/shared/plan/source";
import { SEED_PEOPLE } from "../../src/test/seed-people";
import { createHarness, type Harness } from "../test-harness";

let h: Harness;
const fixture: PlanSource = readPlanFolder(FIXTURE_ROOT);
const ALEX = { as: "alex@example.com" };
const BLAIR = { as: "blair@example.com" };
const MUM = { as: "mum@example.com" };
/** An account that exists but is on no trip here (seeded without a membership), and one made a member of ANOTHER trip below. */
const OUTSIDER = "seed-someone";

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  for (const o of (await h.files.list({ prefix: "trips/" })).objects) await h.files.delete(o.key);
  expect((await h.call("PUT", "/api/plan/source", fixture, ALEX)).status).toBe(200);
});

const row = (coll: "restaurants" | "transport") => structuredClone(fixture.items[coll].rows[0]);
const task = () => structuredClone(fixture.prepTasks.rows.find((r) => r.id === "prep-licence")!);
const tip = () => structuredClone(fixture.prepTips.rows.find((r) => r.id === "tip-fuel")!);
const day = () => structuredClone(fixture.days.find((d) => d.name.startsWith("2027-02-10"))!);

const putItem = (r: Record<string, string>, kind: string, opts = BLAIR) => h.call("PUT", `/api/plan/items/${r.id}`, { kind, data: r }, opts);
const putTask = (r: Record<string, string>) => h.call("PUT", `/api/plan/prep-tasks/${r.id}`, { data: r }, BLAIR);
const putTip = (r: Record<string, string>) => h.call("PUT", `/api/plan/prep-tips/${r.id}`, { data: r }, BLAIR);
const putDay = (d: ReturnType<typeof day>, group: string) => h.call("PUT", `/api/plan/days/${d.data.date}`, { data: { ...d.data, stops: (d.data.stops as object[]).map((s, i) => (i === 0 ? { ...s, group } : s)) }, body: d.body }, BLAIR);

describe("a write names only people on this trip", () => {
  it("refuses an id that is not on the trip, in each of the five fields, with the same sentence", async () => {
    const cases: [string, Awaited<ReturnType<typeof h.call>>, string, string][] = [
      ["suggested_by", await putItem({ ...row("restaurants"), suggested_by: OUTSIDER }, "restaurant"), "suggested_by", OUTSIDER],
      ["travelers", await putItem({ ...row("transport"), travelers: `${h.id("Blair")}+${OUTSIDER}` }, "transport"), "travelers", OUTSIDER],
      ["who", await putTask({ ...task(), who: OUTSIDER }), "who", OUTSIDER],
      ["added_by", await putTip({ ...tip(), added_by: OUTSIDER }), "added_by", OUTSIDER],
      ["group", await putDay(day(), `${h.id("Casey")}+${OUTSIDER}`), "group", OUTSIDER],
    ];
    for (const [name, r, field, who] of cases) {
      expect(r.status, name).toBe(400);
      expect(r.json.error, name).toContain(notOnTripMessage(field as "group", who));
    }
  });

  it("refuses a display name where an id belongs, naming the field", async () => {
    const r = await putTask({ ...task(), who: "Alex" });
    expect(r.status).toBe(400);
    expect(r.json.error).toContain(notOnTripMessage("who", "Alex"));
    expect(r.json.error).toContain("not a name");
    // The whole-plan write says the same, with the row.
    const names = structuredClone(fixture);
    names.prepTasks.rows = names.prepTasks.rows.map((x) => (x.id === "prep-licence" ? { ...x, who: "alex" } : x));
    const whole = await h.call("PUT", "/api/plan/source", names, ALEX);
    expect(whole.status).toBe(400);
    expect(whole.json.error).toContain("data/prep-tasks.csv");
    expect(whole.json.error).toContain(notOnTripMessage("who", "alex"));
  });

  it("accepts members, the reserved words, a placeholder, and someone who has left", async () => {
    const [blair, casey] = [h.id("Blair"), h.id("Casey")];
    expect((await putItem({ ...row("restaurants"), suggested_by: "triage" }, "restaurant")).status).toBe(200);
    expect((await putItem({ ...row("restaurants"), suggested_by: blair }, "restaurant")).status).toBe(200);
    expect((await putItem({ ...row("transport"), travelers: `${blair}+${casey}` }, "transport")).status).toBe(200);
    expect((await putItem({ ...row("transport"), travelers: "all" }, "transport")).status).toBe(200);
    expect((await putTask({ ...task(), who: "group" })).status).toBe(200);
    expect((await putTask({ ...task(), who: `${blair}+ghost:Dana` })).status).toBe(200);
    expect((await putTip({ ...tip(), added_by: "triage" })).status).toBe(200);
    expect((await putDay(day(), `${blair}+${casey}`)).status).toBe(200);
    // Casey leaves the trip: the history keeps their id, and the plan may still name them.
    await h.db.prepare("UPDATE trip_members SET left_at=? WHERE trip_id='fixture' AND user_id=?").bind("2026-11-24T00:00:00.000Z", casey).run();
    expect((await putTask({ ...task(), who: casey })).status).toBe(200);
  });

  it("is refused by the shape before anyone asks the roster: a reserved word does not mix with people, a one-person field takes one", async () => {
    expect((await putTask({ ...task(), who: `all+${h.id("Blair")}` })).status).toBe(400);
    expect((await putItem({ ...row("restaurants"), suggested_by: `${h.id("Blair")}+${h.id("Casey")}` }, "restaurant")).status).toBe(400);
    expect((await putItem({ ...row("transport"), travelers: "" }, "transport")).status).toBe(400);
  });

  it("an id of ANOTHER trip is refused here (isolation), and is fine there", async () => {
    await h.addTrip("trip-b", "b.trip.test", { ...(await import("../../scripts/content-root")).readTripSettings() }, undefined, { members: false });
    await h.db.prepare("INSERT INTO trip_members (trip_id,user_id,role,display_name,created_at,added_by) VALUES ('trip-b',?,'owner','Someone B','2026-01-01T00:00:00.000Z',NULL)").bind(OUTSIDER).run();
    const here = await putTask({ ...task(), who: OUTSIDER });
    expect(here.status).toBe(400);
    expect(here.json.error).toContain(notOnTripMessage("who", OUTSIDER));
    // Trip B's owner may name themselves there, and may not name this trip's people (the roster is each trip's own).
    const b = { as: "someone@example.com", host: "b.trip.test" };
    const foreign = await h.call("PUT", "/api/plan/source", fixture, b);
    expect(foreign.status).toBe(400);
    expect(foreign.json.error).toContain(notOnTripMessage("who", h.id("Alex")));
    const own = structuredClone(fixture);
    own.prepTasks.rows = own.prepTasks.rows.map((x) => (x.who === h.id("Alex") ? { ...x, who: OUTSIDER } : x));
    own.prepTips.rows = own.prepTips.rows.map((x) => (x.added_by ? { ...x, added_by: OUTSIDER } : x));
    expect((await h.call("PUT", "/api/plan/source", own, b)).status).toBe(200);
  });
});

describe("check and publish name the same problems", () => {
  /** A draft that still holds a name (written before ids, or by a path that skips the door): the tables take it, the check does not. */
  const legacy = async () => {
    const t = task();
    await h.tripDb.prepare("UPDATE plan_prep_tasks SET data=? WHERE id=?").bind(JSON.stringify({ ...t, who: "alex" }), t.id).run();
  };

  it("a draft that holds a name fails the check and the publish with the field and the sentence", async () => {
    await legacy();
    const check = await h.call("POST", "/api/plan/check", {}, BLAIR);
    expect(check.json.ok).toBe(false);
    expect(check.json.errors.join("\n")).toContain(`data/prep-tasks.csv:`);
    expect(check.json.errors.join("\n")).toContain(notOnTripMessage("who", "alex"));
    const publish = await h.call("POST", "/api/plan/publish", {}, BLAIR);
    expect(publish.status).toBe(422);
    expect(publish.json.errors.join("\n")).toContain(notOnTripMessage("who", "alex"));
  });

  it("an owner fixes it from the editor: the row is written with the id and the plan publishes", async () => {
    await legacy();
    expect((await putTask({ ...task(), who: h.id("Alex") })).status).toBe(200);
    expect((await h.call("POST", "/api/plan/check", {}, BLAIR)).json.ok).toBe(true);
    expect((await h.call("POST", "/api/plan/publish", {}, BLAIR)).status).toBe(200);
  });
});

describe("the published files carry ids, and names are resolved where they are shown", () => {
  const get = (path: string, opts: Record<string, unknown>) => h.call("GET", path, undefined, opts);
  /** A leg for two people and a stop for two, published. */
  async function publishWithPeople() {
    const [blair, casey] = [h.id("Blair"), h.id("Casey")];
    expect((await putItem({ ...row("transport"), travelers: `${blair}+${casey}` }, "transport")).status).toBe(200);
    expect((await putDay(day(), `${blair}+${casey}`)).status).toBe(200);
    expect((await h.call("POST", "/api/plan/publish", {}, ALEX)).status).toBe(200);
  }

  it("a traveler's file holds the ids, never a name; the followers' file is served with the names of this request, and no ids", async () => {
    await publishWithPeople();
    const [blair, casey] = [h.id("Blair"), h.id("Casey")];
    const traveler = await get("/content/content.json", BLAIR);
    expect(traveler.json.transport[0].travelers).toBe(`${blair}+${casey}`);
    expect(JSON.stringify(traveler.json)).not.toMatch(/"(suggested_by|travelers|group|who|added_by)":"(Alex|Blair|Casey)\b/);
    const family = await get("/content/content.json", MUM);
    expect(family.json.transport[0].travelers).toBe("Blair, Casey");
    expect(family.json.days.find((d: { date: string }) => d.date === "2027-02-10").stops[0].group).toBe("Blair, Casey");
    for (const p of SEED_PEOPLE) expect(family.text, p.id).not.toContain(p.id);
  });

  it("a rename shows at once, with no republish: the next answer has the new name, the stored file is untouched", async () => {
    await publishWithPeople();
    const before = (await get("/content/content.json", MUM)).headers.get("x-plan-version");
    await h.db.prepare("UPDATE trip_members SET display_name='Bea' WHERE trip_id='fixture' AND user_id=?").bind(h.id("Blair")).run();
    const family = await get("/content/content.json", MUM);
    expect(family.json.transport[0].travelers).toBe("Bea, Casey");
    expect(family.headers.get("x-plan-version")).toBe(before);
    expect((await get("/api/state", BLAIR)).json.people[h.id("Blair")].name).toBe("Bea");
  });

  it("someone who has left keeps showing by the name they had, and an id nobody knows shows as a neutral word, never the id", async () => {
    await publishWithPeople();
    await h.db.prepare("UPDATE trip_members SET left_at=? WHERE trip_id='fixture' AND user_id=?").bind("2026-11-24T00:00:00.000Z", h.id("Casey")).run();
    expect((await get("/content/content.json", MUM)).json.transport[0].travelers).toBe("Blair, Casey");
    await h.db.prepare("DELETE FROM trip_members WHERE trip_id='fixture' AND user_id=?").bind(h.id("Casey")).run();
    const gone = await get("/content/content.json", MUM);
    expect(gone.json.transport[0].travelers).toBe("Blair, someone");
    expect(gone.text).not.toContain(h.id("Casey"));
    // The Spanish copy says it in Spanish.
    expect((await get("/content/es-MX/content.json", MUM)).json.transport[0].travelers).toBe("Blair, alguien");
  });

  it("the change log shows names, not ids", async () => {
    const [blair, casey] = [h.id("Blair"), h.id("Casey")];
    await putTask({ ...task(), who: blair });
    await putTask({ ...task(), who: `${blair}+${casey}` });
    const log = await get("/api/plan/changes?tbl=plan_prep_tasks", BLAIR);
    const diff = log.json.changes.find((c: { diff: { fields: { field: string }[] } }) => c.diff.fields.some((f) => f.field === "who")).diff.fields.find((f: { field: string }) => f.field === "who");
    expect(diff).toMatchObject({ from: "Blair", to: "Blair, Casey" });
    expect(JSON.stringify(log.json.changes.map((c: { diff: unknown }) => c.diff))).not.toContain(blair);
  });
});
