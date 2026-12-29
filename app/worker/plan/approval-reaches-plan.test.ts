/**
 * D.7: what approving a proposal does to the plan. The sentence the app shows on Approvals and on Edit plan (`t.collab.reachesPlan`) is:
 * "Approving records your answer; the plan does not change yet. Once a proposal passes, Robotita adds it to the draft, and everyone sees it
 * when the draft is published." This test pins each clause against the Worker, so the words cannot drift from what happens:
 *
 *   1. every traveler approves: the answers are recorded and the proposal passes (the cron records `passed-by-all`), but the PUBLISHED plan is the
 *      same version with the same content, and the draft has no new change;
 *   2. the assistant applies it to the DRAFT (the item and the change set's `accepted_on`, as triage does): readers still see the old plan;
 *   3. the draft is published: now readers see it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_ROOT } from "../../scripts/content-root";
import { readPlanFolder } from "../../scripts/plan-folder";
import { en } from "../../src/i18n/en";
import type { PlanSource } from "../../src/shared/plan/source";
import { recordProposalOutcomes } from "../proposals";
import { createHarness, type Harness } from "../test-harness";

let h: Harness;
const fixture: PlanSource = readPlanFolder(FIXTURE_ROOT);
const ALEX = { as: "alex@example.com" };
const BLAIR = { as: "blair@example.com" };
const CASEY = { as: "casey@example.com" };
const TRIAGE = { triage: true };
const PUB = "2026-12-05T02:00:00.000Z";
const H = 3_600_000;
const CS_ID = "2026-12-05-01";

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  await h.tripDb.prepare("DELETE FROM approvals").run();
  for (const o of (await h.files.list({ prefix: "trips/" })).objects) await h.files.delete(o.key);
});

const proposal = (over: Record<string, unknown> = {}) => ({
  data: { id: CS_ID, date: "2026-12-05", title: "Rename the first restaurant", proposed_by: "triage", backlog_ids: [], affects: [], published: PUB, ...over },
  body: "Rename it, as asked on the Ideas page.\n",
});
const published = async () => {
  const r = await h.call("GET", "/content/content.json", undefined, BLAIR);
  expect(r.status).toBe(200);
  return { version: Number(r.headers.get("x-plan-version")), content: r.json as { restaurants: { id: string; name_en: string }[]; changesets: { id: string; accepted_on?: string; proposed_by?: string }[] } };
};

describe("approving a proposal", () => {
  it("only records the answer: the published plan and the draft do not change, then the assistant's draft edit reaches readers when the draft is published", async () => {
    const row = structuredClone(fixture.items.restaurants.rows[0]);
    expect((await h.call("PUT", "/api/plan/source", fixture, ALEX)).status).toBe(200);
    expect((await h.call("PUT", `/api/plan/changesets/${CS_ID}`, proposal(), ALEX)).status).toBe(201);
    expect((await h.call("POST", "/api/plan/publish", { summary: "v1" }, ALEX)).json.version).toBe(1);
    const before = await published();
    expect(before.version).toBe(1);
    expect(before.content.restaurants.find((r) => r.id === row.id)?.name_en).toBe(row.name_en);
    // The change set reaches readers with its author, so the card can say who proposed it.
    expect(before.content.changesets.find((c) => c.id === CS_ID)).toMatchObject({ proposed_by: "triage" });

    // 1. Every traveler approves.
    for (const who of [ALEX, BLAIR, CASEY]) expect((await h.call("PUT", `/api/approvals/${CS_ID}`, { decision: "approve" }, who)).status).toBe(200);
    expect((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM approvals WHERE changeset_id=? AND decision='approve'").bind(CS_ID).first<{ n: number }>())!.n).toBe(3);
    const recorded = await h.inTrip(() => recordProposalOutcomes(h.env, Date.parse(PUB) + H));
    expect(recorded).toContain(CS_ID);
    expect((await h.tripDb.prepare("SELECT outcome FROM proposal_outcomes WHERE changeset_id=?").bind(CS_ID).first<{ outcome: string }>())!.outcome).toBe("passed-by-all");

    // The proposal passed, and the plan is exactly as it was: same version, same content, nothing marked accepted, nothing waiting in the draft.
    const afterApproval = await published();
    expect(afterApproval).toEqual(before);
    expect(afterApproval.content.changesets.find((c) => c.id === CS_ID)?.accepted_on).toBeUndefined();
    expect((await h.call("GET", "/api/plan/draft", undefined, ALEX)).json).toMatchObject({ version: 1, unpublished: 0 });
    expect((await h.call("GET", "/api/plan/versions", undefined, ALEX)).json.versions ?? (await h.call("GET", "/api/plan/versions", undefined, ALEX)).json).toHaveLength(1);

    // 2. The assistant applies it to the draft. Readers still see the published plan.
    expect((await h.call("PUT", `/api/triage/plan/items/${row.id}`, { kind: "restaurant", data: { ...row, name_en: "Renamed by the proposal" } }, TRIAGE)).status).toBe(200);
    expect((await h.call("PUT", `/api/triage/plan/changesets/${CS_ID}`, { ...proposal(), data: { ...proposal().data, accepted_on: "2026-12-07" } }, TRIAGE)).status).toBe(200);
    expect((await h.call("GET", "/api/plan/draft", undefined, ALEX)).json.unpublished).toBeGreaterThan(0);
    expect(await published()).toEqual(before);

    // 3. Publishing the draft is what readers see.
    expect((await h.call("POST", "/api/plan/publish", { summary: "Apply the proposal" }, ALEX)).json.version).toBe(2);
    const after = await published();
    expect(after.version).toBe(2);
    expect(after.content.restaurants.find((r) => r.id === row.id)?.name_en).toBe("Renamed by the proposal");
    expect(after.content.changesets.find((c) => c.id === CS_ID)?.accepted_on).toBe("2026-12-07");
  });

  it("the sentence the app shows says exactly this", () => {
    const sentence = en.collab.reachesPlan("Robotita");
    expect(sentence).toContain("the plan does not change yet");
    expect(sentence).toContain("adds it to the draft");
    expect(sentence).toContain("when the draft is published");
  });
});

describe("who proposed it", () => {
  it("names a person by account id, and refuses someone who is not on the trip", async () => {
    expect((await h.call("PUT", "/api/plan/source", fixture, ALEX)).status).toBe(200);
    expect((await h.call("PUT", `/api/plan/changesets/${CS_ID}`, proposal({ proposed_by: h.id("Blair") }), ALEX)).status).toBe(201);
    const stranger = await h.call("PUT", `/api/plan/changesets/${CS_ID}`, proposal({ proposed_by: "not-on-this-trip" }), ALEX);
    expect(stranger.status).toBe(400);
    expect(JSON.stringify(stranger.json)).toContain("not on this trip");
    const badShape = await h.call("PUT", `/api/plan/changesets/${CS_ID}`, proposal({ proposed_by: "Blair Smith" }), ALEX);
    expect(badShape.status).toBe(400);
  });
});
