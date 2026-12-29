/** The group rules (worker/group-rules.ts): who may change them, where they are served, the audit row, and the cron reading them. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { defaultGroupRules } from "../src/shared/group-rules";
import type { ProposalLike } from "../src/shared/proposals";
import { readGroupRules } from "./group-rules";
import { proposalsAwaitingAnswers, recordProposalOutcomes } from "./proposals";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const ALEX = { as: "alex@example.com" };
const BLAIR = { as: "blair@example.com" };
const MUM = { as: "mum@example.com" };
const H = 3_600_000;
const PUB = "2026-12-05T02:00:00.000Z"; // after POST_TRIP_RULE_FROM
const plain: ProposalLike = { id: "2026-10-01-01", date: "2026-12-05", title: "Add a stop", published: PUB };

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
  await h.tripDb.prepare("DELETE FROM approvals").run();
  await h.tripDb.prepare("DELETE FROM change_events").run();
});

const put = (body: Record<string, unknown>, who = ALEX) => h.call("PUT", "/api/group-rules", body, who);

describe("group rules", () => {
  it("are the trip settings' defaults until Alex sets them, in /api/me, /api/state and /api/group-rules", async () => {
    expect(await readGroupRules(h.tripDb)).toEqual(defaultGroupRules());
    expect((await h.call("GET", "/api/group-rules", undefined, BLAIR)).json).toEqual(defaultGroupRules());
    expect((await h.call("GET", "/api/me", undefined, BLAIR)).json.group_rules).toEqual(defaultGroupRules());
    expect((await h.call("GET", "/api/state", undefined, BLAIR)).json.group_rules).toEqual(defaultGroupRules());
  });

  it("only the trip administrator can change them; everyone else is refused and nothing changes", async () => {
    const refused = await put({ proposal_rule: "everyone" }, BLAIR);
    expect(refused.status).toBe(403);
    expect((await put({ proposal_rule: "everyone" }, MUM)).status).toBe(403);
    expect(await readGroupRules(h.tripDb)).toEqual(defaultGroupRules());
    const ok = await put({ proposal_rule: "everyone", stop_edits: "near" });
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ proposal_rule: "everyone", stop_edits: "near", updated_by: "Alex" });
    // Served to everyone, family included (read-only in their Settings).
    expect((await h.call("GET", "/api/me", undefined, MUM)).json.group_rules).toMatchObject({ proposal_rule: "everyone", stop_edits: "near" });
    expect((await h.call("GET", "/api/state", undefined, BLAIR)).json.group_rules).toMatchObject({ proposal_rule: "everyone" });
  });

  it("checks the values", async () => {
    expect((await put({ proposal_rule: "unanimous" })).status).toBe(400);
    expect((await put({ stop_edits: "week" })).status).toBe(400);
    expect((await put({})).status).toBe(400);
    expect((await put({ proposal_rule: "majority", extra: 1 })).status).toBe(400);
  });

  it("records who changed them and what they were before; an unchanged save records nothing", async () => {
    await put({ proposal_rule: "no-objection" });
    await put({ proposal_rule: "no-objection" });
    await put({ stop_edits: "near" });
    const rows = (await h.tripDb.prepare("SELECT * FROM change_events WHERE entity='group_rules' ORDER BY id").all<Record<string, string>>()).results;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ user_id: h.id("Alex"), entity_id: "group_rules", action: "change" });
    expect(JSON.parse(rows[0].before)).toMatchObject({ proposal_rule: defaultGroupRules().proposal_rule, changed_to: { proposal_rule: "no-objection" } });
    expect(JSON.parse(rows[1].before)).toMatchObject({ proposal_rule: "no-objection", changed_to: { stop_edits: "near" } });
  });

  it("a stored value that can't be read falls back to the defaults", async () => {
    await h.tripDb.prepare("INSERT INTO meta (key,value,updated_at) VALUES ('group_rules','not json','x')").run();
    expect(await readGroupRules(h.tripDb)).toEqual(defaultGroupRules());
    await h.tripDb.prepare("UPDATE meta SET value=? WHERE key='group_rules'").bind(JSON.stringify({ proposal_rule: "nope", stop_edits: "near" })).run();
    expect(await readGroupRules(h.tripDb)).toMatchObject({ proposal_rule: defaultGroupRules().proposal_rule, stop_edits: "near" });
  });
});

describe("the proposal cron judges by the stored rule", () => {
  const answer = (who: { as: string }, decision: string) => h.call("PUT", `/api/approvals/${plain.id}`, { decision }, who);
  const outcome = async () => (await h.tripDb.prepare("SELECT outcome FROM proposal_outcomes WHERE changeset_id=?").bind(plain.id).first<{ outcome: string | null }>())?.outcome;
  const t = Date.parse(PUB) + 48 * H;

  it('"majority": two approvals pass it at its close', async () => {
    await put({ proposal_rule: "majority" });
    await answer(ALEX, "approve");
    await answer(BLAIR, "approve");
    expect(await h.inTrip(() => recordProposalOutcomes(h.env, t, [plain]))).toEqual([plain.id]);
    expect(await outcome()).toBe("passed-by-time");
  });

  it('"no-objection": silence passes it', async () => {
    await put({ proposal_rule: "no-objection" });
    expect(await h.inTrip(() => recordProposalOutcomes(h.env, t, [plain]))).toEqual([plain.id]);
    expect(await outcome()).toBe("passed-by-time");
  });

  it('"majority" with no answers waits; switched to "no-objection" before it closed, it passes', async () => {
    await put({ proposal_rule: "majority" });
    expect(await h.inTrip(() => recordProposalOutcomes(h.env, t, [plain]))).toEqual([]);
    await put({ proposal_rule: "no-objection" });
    expect(await h.inTrip(() => recordProposalOutcomes(h.env, t + H, [plain]))).toEqual([plain.id]);
  });

  it('"everyone": two of three approving expires it, and the reminder says it needs everyone', async () => {
    await put({ proposal_rule: "everyone" });
    await answer(ALEX, "approve");
    expect(await h.inTrip(() => proposalsAwaitingAnswers(h.env, Date.parse(PUB) + H, [plain]))).toEqual([expect.objectContaining({ rule: "everyone", needsAll: true, waitingOn: ["Blair", "Casey"] })]);
    await answer(BLAIR, "approve");
    expect(await h.inTrip(() => recordProposalOutcomes(h.env, t, [plain]))).toEqual([plain.id]);
    expect(await outcome()).toBe("expired");
  });

  it("a recorded outcome stays final when the rule changes afterwards", async () => {
    await put({ proposal_rule: "no-objection" });
    await h.inTrip(() => recordProposalOutcomes(h.env, t, [plain]));
    await put({ proposal_rule: "everyone" });
    expect(await h.inTrip(() => recordProposalOutcomes(h.env, t + H, [plain]))).toEqual([]);
    expect(await outcome()).toBe("passed-by-time");
  });
});
