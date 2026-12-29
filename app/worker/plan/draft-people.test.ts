/**
 * A draft that still names people by display name (roadmap 3.16): POST /api/plan/draft/people converts it by the trip's roster, never guesses
 * (a name two members share, or nobody has, is left as written and listed), is idempotent and is the owner's.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_ROOT } from "../../scripts/content-root";
import { readPlanFolder } from "../../scripts/plan-folder";
import type { PlanSource } from "../../src/shared/plan/source";
import { createHarness, type Harness } from "../test-harness";

let h: Harness;
const fixture: PlanSource = readPlanFolder(FIXTURE_ROOT);
const ALEX = { as: "alex@example.com" };
const BLAIR = { as: "blair@example.com" };

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  for (const o of (await h.files.list({ prefix: "trips/" })).objects) await h.files.delete(o.key);
  expect((await h.call("PUT", "/api/plan/source", fixture, ALEX)).status).toBe(200);
});

const restaurant = () => fixture.items.restaurants.rows[0].id;
const leg = () => fixture.items.transport.rows[0].id;
/** What a draft stored before 3.11 looked like: person fields written as display names, straight into the draft tables (the write routes refuse them now). */
async function oldDraft(fields: { suggested_by?: string; travelers?: string; who?: string }) {
  if (fields.suggested_by !== undefined) await h.tripDb.prepare("UPDATE plan_items SET data=json_set(data,'$.suggested_by',?) WHERE id=?").bind(fields.suggested_by, restaurant()).run();
  if (fields.travelers !== undefined) await h.tripDb.prepare("UPDATE plan_items SET data=json_set(data,'$.travelers',?) WHERE id=?").bind(fields.travelers, leg()).run();
  if (fields.who !== undefined) await h.tripDb.prepare("UPDATE plan_prep_tasks SET data=json_set(data,'$.who',?) WHERE id='prep-licence'").bind(fields.who).run();
}
const stored = async () => ({
  suggested_by: JSON.parse((await h.tripDb.prepare("SELECT data FROM plan_items WHERE id=?").bind(restaurant()).first<{ data: string }>())!.data).suggested_by,
  travelers: JSON.parse((await h.tripDb.prepare("SELECT data FROM plan_items WHERE id=?").bind(leg()).first<{ data: string }>())!.data).travelers,
  who: JSON.parse((await h.tripDb.prepare("SELECT data FROM plan_prep_tasks WHERE id='prep-licence'").first<{ data: string }>())!.data).who,
});
const convert = (body: object, who = ALEX) => h.call("POST", "/api/plan/draft/people", body, who);

describe("converting a draft that holds names", () => {
  it("a report first: what would change, and nothing changed", async () => {
    await oldDraft({ suggested_by: "Alex", travelers: "Alex, Blair", who: "casey" });
    const before = await stored();
    const r = await convert({});
    expect(r.status, r.text).toBe(200);
    expect(r.json).toMatchObject({ applied: false, converted: 3, ambiguous: [], unmatched: [] });
    expect(await stored()).toEqual(before);
  });

  it("applies: every name becomes its member's id, the changes wait to be published, and a second run finds nothing", async () => {
    await oldDraft({ suggested_by: "Alex", travelers: "Alex, Blair", who: "casey" });
    const r = await convert({ apply: true });
    expect(r.status, r.text).toBe(200);
    expect(r.json).toMatchObject({ applied: true, converted: 3, by_field: { suggested_by: 1, travelers: 1, who: 1 } });
    expect(await stored()).toEqual({ suggested_by: h.id("Alex"), travelers: `${h.id("Alex")}+${h.id("Blair")}`, who: h.id("Casey") });
    const again = await convert({ apply: true });
    expect(again.json).toMatchObject({ applied: false, converted: 0 });
    // The draft now passes the people check the names used to fail.
    const check = await h.call("POST", "/api/plan/check", {}, ALEX);
    expect(JSON.stringify(check.json.errors)).not.toMatch(/not on this trip|display name/i);
    expect((await h.call("GET", "/api/plan/draft", undefined, ALEX)).json.unpublished).toBeGreaterThan(0);
  });

  it("generation is optional with apply: true (the draft is fenced either way), and the generation the owner read is accepted", async () => {
    await oldDraft({ suggested_by: "Alex" });
    const { generation } = (await h.call("GET", "/api/plan/draft", undefined, ALEX)).json;
    const r = await convert({ apply: true, generation });
    expect(r.status, r.text).toBe(200);
    expect(r.json).toMatchObject({ applied: true, converted: 1 });
    expect((await stored()).suggested_by).toBe(h.id("Alex"));
  });

  it("never guesses: with two members called Blair (case and spacing aside) the name is reported and left as written", async () => {
    await h.db.prepare("UPDATE trip_members SET display_name='blair ' WHERE user_id=? AND display_name='Casey'").bind(h.id("Casey")).run();
    await oldDraft({ suggested_by: "Blair", travelers: "Alex, Blair", who: "Zed" });
    const r = await convert({ apply: true });
    expect(r.status, r.text).toBe(200);
    expect(r.json.ambiguous).toEqual([
      { where: `items/restaurants: ${restaurant()}`, field: "suggested_by", name: "Blair" },
      { where: `items/transport: ${leg()}`, field: "travelers", name: "Blair" },
    ]);
    expect(r.json.unmatched).toEqual([{ where: "prep-tasks: prep-licence", field: "who", name: "Zed" }]);
    expect(r.json.applied).toBe(false);
    // Nothing was written, so a list with a name still undecided is not half rewritten.
    expect(await stored()).toEqual({ suggested_by: "Blair", travelers: "Alex, Blair", who: "Zed" });
  });

  it("converts what is decided and leaves the undecided field alone", async () => {
    await h.db.prepare("UPDATE trip_members SET display_name='blair ' WHERE user_id=? AND display_name='Casey'").bind(h.id("Casey")).run();
    await oldDraft({ suggested_by: "Blair", travelers: "Alex", who: "alex" });
    const r = await convert({ apply: true });
    expect(r.json).toMatchObject({ applied: true, converted: 2 });
    expect(await stored()).toEqual({ suggested_by: "Blair", travelers: h.id("Alex"), who: h.id("Alex") });
  });

  it("is the owner's: a traveler and the triage token are refused", async () => {
    expect((await convert({ apply: true }, BLAIR)).status).toBe(403);
    expect((await h.call("POST", "/api/triage/plan/draft/people", {}, { triage: true })).status).toBe(403);
  });

  it("refuses to write over a draft that changed since the owner read it", async () => {
    await oldDraft({ suggested_by: "Alex" });
    const r = await convert({ apply: true, generation: "0.0" });
    expect(r.status).toBe(409);
    expect((await stored()).suggested_by).toBe("Alex");
  });
});
