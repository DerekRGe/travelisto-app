/** Proposal outcomes (migration 0034): first-seen, the cron's recorded outcome, the triage hand-off, closed answers. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isLegacyProposal, proposalStatus, type AnswerLike, type ProposalLike } from "../src/shared/proposals";
import { proposalsAwaitingAnswers, recordProposalOutcomes } from "./proposals";
import { createHarness, type Harness } from "./test-harness";
import { contentRoot } from "../scripts/content-root";

let h: Harness;
const BLAIR = { as: "blair@example.com" };
const CASEY = { as: "casey@example.com" };
const ALEX = { as: "alex@example.com" };
// The harness content has change set 2026-10-01-01 (a plain proposal); here it gets a date and a published time.
const PUB = "2026-12-05T02:00:00.000Z"; // after POST_TRIP_RULE_FROM: the post-trip rule
const H = 3_600_000;
const plain: ProposalLike = { id: "2026-10-01-01", date: "2026-12-05", title: "Add a stop", published: PUB };
const decision: ProposalLike = { id: "2026-10-07-01", date: "2026-12-05", published: PUB, options: [{ id: "fri-27" }, { id: "sat-28" }] };

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
  await h.tripDb.prepare("DELETE FROM approvals").run();
  // Answers are stamped with the clock: an hour after publishing, so the real date passing PUB + 48 h changes nothing.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(Date.parse(PUB) + H));
});
afterEach(() => {
  vi.useRealTimers();
});

const answer = (who: { as: string }, body: Record<string, unknown>) => h.call("PUT", "/api/approvals/2026-10-01-01", body, who);
const record = (t: number, sets = [plain, decision]) => h.inTrip(() => recordProposalOutcomes(h.env, t, sets));
const row = (id = plain.id) => h.tripDb.prepare("SELECT * FROM proposal_outcomes WHERE changeset_id=?").bind(id).first<Record<string, string | null>>();

describe("proposal outcomes cron", () => {
  it("notes first-seen once and records nothing while a proposal is open", async () => {
    expect(await record(Date.parse(PUB) + H)).toEqual([]);
    const first = await row();
    expect(first).toMatchObject({ outcome: null });
    await record(Date.parse(PUB) + 2 * H);
    expect((await row())!.first_seen_at).toBe(first!.first_seen_at);
  });

  it("records a pass at 48 hours with nobody objecting, once, with the answers it closed with", async () => {
    await answer(ALEX, { decision: "approve" });
    expect(await record(Date.parse(PUB) + 48 * H)).toEqual(["2026-10-01-01"]);
    const r = await row();
    expect(r).toMatchObject({ outcome: "passed-by-time", closed_at: "2026-12-07T02:00:00.000Z" });
    expect(JSON.parse(r!.answers!)).toEqual([expect.objectContaining({ user_id: h.id("Alex"), decision: "approve" })]);
    expect(await record(Date.parse(PUB) + 49 * H)).toEqual([]);
  });

  it("a request for changes blocks it: nothing is recorded", async () => {
    await answer(BLAIR, { decision: "changes", note: "Not that day" });
    expect(await record(Date.parse(PUB) + 72 * H)).toEqual([]);
    expect((await row())!.outcome).toBeNull();
  });

  it("an expired proposal about a past day is recorded as expired", async () => {
    await answer(CASEY, { decision: "changes", note: "No" });
    const day = { ...plain, date: "2026-11-18", published: "2026-11-18T12:00:00Z", affects: ["/itinerary/2026-11-19"] };
    expect(await record(Date.parse("2026-11-20T00:00:00Z"), [day])).toEqual([day.id]);
    expect((await row())!.outcome).toBe("expired");
  });

  it("records a group decision's winner by most picks; skips change sets already in the plan", async () => {
    const pick = (who: { as: string }, choice: string) => h.call("PUT", "/api/approvals/2026-10-07-01", { decision: "choose", choice }, who);
    await pick(ALEX, "sat-28");
    await pick(BLAIR, "sat-28");
    await pick(CASEY, "fri-27");
    expect(await record(Date.parse(PUB) + 48 * H, [decision, { ...plain, accepted_on: "2026-12-06" }])).toEqual([decision.id]);
    expect(await row(decision.id)).toMatchObject({ outcome: "passed-by-time", choice: "sat-28" });
    expect((await row())!.outcome).toBeNull();
  });

  it("closes answers once recorded, shows records in /state, and hands off to triage", async () => {
    await answer(ALEX, { decision: "approve" });
    await answer(BLAIR, { decision: "approve" });
    await answer(CASEY, { decision: "approve" });
    await record(Date.parse(PUB) + H);
    expect((await row())!.outcome).toBe("passed-by-all");
    expect((await answer(BLAIR, { decision: "changes", note: "late" })).status).toBe(409);
    expect((await h.call("DELETE", "/api/approvals/2026-10-01-01", undefined, BLAIR)).status).toBe(409);
    const state = (await h.call("GET", "/api/state", undefined, BLAIR)).json;
    expect(state.proposals).toEqual(expect.arrayContaining([expect.objectContaining({ changeset_id: plain.id, outcome: "passed-by-all" })]));

    const pending = await h.call("GET", "/api/triage/proposals", undefined, { triage: true });
    expect(pending.json.proposals).toEqual([expect.objectContaining({ changeset_id: plain.id, outcome: "passed-by-all", answers: expect.any(Array) })]);
    expect((await h.call("GET", "/api/triage/proposals", undefined, BLAIR)).status).toBe(401);
    // An idea still waiting on this proposal is named, so triage closes it and it leaves "Waiting for answers".
    const idea = (await h.call("POST", "/api/backlog", { type: "change", title: "Swap the days" }, BLAIR)).json as { id: string };
    await h.call("POST", "/api/triage/ack", { backlog: [{ id: idea.id, status: "in-changeset", changeset_id: plain.id }] }, { triage: true });
    const ack = await h.call("POST", "/api/triage/proposals/ack", { ids: [plain.id, "2026-10-07-01"] }, { triage: true });
    expect(ack.json).toEqual({ ok: true, unmatched: ["2026-10-07-01"], ideas_still_open: [{ id: idea.id, changeset_id: plain.id }] });
    await h.call("POST", "/api/triage/ack", { backlog: [{ id: idea.id, status: "done", resolution_note: "Swapped." }] }, { triage: true });
    expect((await h.call("POST", "/api/triage/proposals/ack", { ids: [plain.id] }, { triage: true })).json.ideas_still_open).toEqual([]);
    expect((await h.call("GET", "/api/triage/proposals", undefined, { triage: true })).json.proposals).toEqual([]);
    expect((await h.call("GET", "/api/triage/proposals?all=1", undefined, { triage: true })).json.proposals.length).toBe(2);
  });

  it("lists who still hasn't answered, for reminders", async () => {
    await answer(ALEX, { decision: "approve" });
    const list = await h.inTrip(() => proposalsAwaitingAnswers(h.env, Date.parse(PUB) + H, [plain]));
    expect(list).toEqual([{ id: plain.id, title: "Add a stop", waitingOn: ["Blair", "Casey"], closesAt: "2026-12-07T02:00:00.000Z", state: "open", rule: "majority", legacy: false, needsAll: false, ownerDecides: false }]);
  });

  it("majority rule: nobody answered at the close, so nothing is recorded (deferred); the first approval passes it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const close = Date.parse(PUB) + 48 * H;
      expect(await record(close + H)).toEqual([]);
      expect((await row())!.outcome).toBeNull();
      // Still asked for, with no deadline of its own.
      const waiting = await h.inTrip(() => proposalsAwaitingAnswers(h.env, close + H, [plain]));
      expect(waiting).toEqual([expect.objectContaining({ id: plain.id, deferred: true, waitingOn: ["Alex", "Blair", "Casey"] })]);
      vi.setSystemTime(close + 5 * H);
      await answer(CASEY, { decision: "approve" });
      expect(await record(close + 5 * H + 60_000)).toEqual([plain.id]);
      expect(await row()).toMatchObject({ outcome: "passed-by-time", closed_at: new Date(close + 5 * H).toISOString() });
    } finally {
      vi.useRealTimers();
    }
  });

  it("majority rule: one approval and one request for changes stays blocked past the close", async () => {
    await answer(ALEX, { decision: "approve" });
    await answer(BLAIR, { decision: "changes", note: "Not that day" });
    expect(await record(Date.parse(PUB) + 72 * H)).toEqual([]);
    expect((await row())!.outcome).toBeNull();
  });

  it("the cron tick itself runs without content dates (harness content) and without failing", async () => {
    await h.scheduled();
    expect(await row()).toBeNull();
  });

  it("an old unanswered proposal about a coming trip day gets 48 hours from first being seen, then is recorded as expired, not passed", async () => {
    const old: ProposalLike = { id: plain.id, date: "2026-11-03", title: "A different Thursday dinner", affects: ["tw-mow", "/itinerary/2027-02-11"] };
    const deploy = Date.parse("2026-11-27T01:00:00Z");
    expect(await record(deploy, [old])).toEqual([]);
    expect(await record(deploy + 48 * H, [old])).toEqual([old.id]);
    expect(await row()).toMatchObject({ outcome: "expired" });
    expect((await h.call("GET", "/api/triage/proposals", undefined, { triage: true })).json.proposals).toEqual([expect.objectContaining({ changeset_id: old.id, outcome: "expired" })]);
  });

  it("a dated proposal first seen after its day is over expires", async () => {
    const late: ProposalLike = { id: plain.id, date: "2026-12-03", affects: ["/itinerary/2026-12-04"] };
    expect(await record(Date.parse("2026-12-06T00:00:00Z"), [late])).toEqual([late.id]);
    expect((await row())!.outcome).toBe("expired");
  });
});

describe("the owner's decision (decider: owner, roadmap 5.8)", () => {
  // The harness content marks change set 2026-10-09-01 `decider: owner`. Alex is the trip's owner; Blair and Casey travel.
  const own: ProposalLike = { id: "2026-10-09-01", date: "2026-12-05", title: "Two nights in the second town", published: PUB, decider: "owner" };
  const ownAnswer = (who: { as: string }, body: Record<string, unknown>) => h.call("PUT", `/api/approvals/${own.id}`, body, who);

  it("only a trip owner may answer it: a traveler is refused and nothing is stored", async () => {
    const res = await ownAnswer(BLAIR, { decision: "approve" });
    expect(res.status).toBe(403);
    expect(res.json).toMatchObject({ code: "owner_decides" });
    expect((await ownAnswer(CASEY, { decision: "changes", note: "No" })).status).toBe(403);
    expect(await h.tripDb.prepare("SELECT COUNT(*) AS n FROM approvals WHERE changeset_id=?").bind(own.id).first<{ n: number }>()).toEqual({ n: 0 });
    // A plain proposal is still the group's.
    expect((await answer(BLAIR, { decision: "approve" })).status).toBe(200);
  });

  it("is not passed by time: the cron records nothing until the owner decides, and it waits on the owner only", async () => {
    expect(await record(Date.parse(PUB) + 200 * H, [own])).toEqual([]);
    const waiting = await h.inTrip(() => proposalsAwaitingAnswers(h.env, Date.parse(PUB) + H, [own]));
    expect(waiting).toEqual([expect.objectContaining({ id: own.id, waitingOn: ["Alex"], ownerDecides: true })]);
  });

  it("the owner's approval is recorded as passed and handed to triage to apply", async () => {
    expect((await ownAnswer(ALEX, { decision: "approve" })).status).toBe(200);
    expect(await record(Date.parse(PUB) + H, [own])).toEqual([own.id]);
    expect(await row(own.id)).toMatchObject({ outcome: "passed-by-all" });
    const pending = (await h.call("GET", "/api/triage/proposals", undefined, { triage: true })).json.proposals;
    expect(pending).toEqual([expect.objectContaining({ changeset_id: own.id, outcome: "passed-by-all", answers: [expect.objectContaining({ user: "Alex", decision: "approve" })] })]);
  });

  it("the owner's decline (ask for changes, a note optional) is recorded as expired, for triage to archive", async () => {
    expect((await ownAnswer(ALEX, { decision: "changes" })).status).toBe(200);
    expect(await record(Date.parse(PUB) + H, [own])).toEqual([own.id]);
    expect(await row(own.id)).toMatchObject({ outcome: "expired" });
    expect((await ownAnswer(ALEX, { decision: "approve" })).status).toBe(409);
  });
});

describe("the owner's pick (decider: owner with options: the kickoff's route sketches, roadmap 5.7)", () => {
  const pick: ProposalLike = { id: "2026-10-10-01", date: "2026-12-05", title: "Which route", published: PUB, decider: "owner", options: [{ id: "north" }, { id: "south" }] };
  const choose = (who: { as: string }, choice: string) => h.call("PUT", `/api/approvals/${pick.id}`, { decision: "choose", choice }, who);

  it("a traveler cannot pick; the owner's pick is recorded as passed with that option, for triage to apply", async () => {
    expect((await choose(BLAIR, "north")).json).toMatchObject({ code: "owner_decides" });
    expect((await h.call("PUT", `/api/approvals/${pick.id}`, { decision: "approve" }, ALEX)).status).toBe(400); // it takes a choice
    expect(await record(Date.parse(PUB) + 200 * H, [pick])).toEqual([]); // no deadline: it waits for the owner
    expect((await choose(ALEX, "south")).status).toBe(200);
    expect(await record(Date.parse(PUB) + H, [pick])).toEqual([pick.id]);
    expect(await row(pick.id)).toMatchObject({ outcome: "passed-by-all", choice: "south" });
  });
});

describe("correcting a recorded outcome (triage-client.ts proposal-outcome)", () => {
  const correct = (body: Record<string, unknown>, opts: { triage?: boolean; as?: string } = { triage: true }) => h.call("POST", `/api/triage/proposals/${plain.id}/outcome`, body, opts);

  it("needs the triage token, and a record to correct", async () => {
    expect((await correct({ outcome: null }, BLAIR)).status).toBe(401);
    expect((await correct({ outcome: null })).status).toBe(404);
  });

  it("re-records or clears one outcome and keeps the old row in change_events", async () => {
    await answer(ALEX, { decision: "approve" });
    await record(Date.parse(PUB) + 48 * H);
    expect((await row())!.outcome).toBe("passed-by-time");
    const res = await correct({ outcome: "expired", note: "recorded under the wrong rule" });
    expect(res.status).toBe(200);
    expect(res.json.after).toMatchObject({ outcome: "expired", applied_at: null });
    const audit = await h.tripDb.prepare("SELECT user_id, entity, entity_id, action, before FROM change_events WHERE entity='proposal'").first<Record<string, string>>();
    expect(audit).toMatchObject({ user_id: "triage", entity_id: plain.id, action: "change" });
    expect(JSON.parse(audit!.before)).toMatchObject({ outcome: "passed-by-time", corrected_to: "expired" });
    // Cleared: open again, and the next cron judges it by the rules (here: still passed by time).
    expect((await correct({ outcome: null })).json.after).toMatchObject({ outcome: null });
    expect(await record(Date.parse(PUB) + 49 * H)).toEqual([plain.id]);
  });

  it("won't re-record one triage already applied (fix the repo first), but may clear it", async () => {
    await answer(ALEX, { decision: "approve" });
    await record(Date.parse(PUB) + 48 * H);
    await h.call("POST", "/api/triage/proposals/ack", { ids: [plain.id] }, { triage: true });
    expect((await correct({ outcome: "expired" })).status).toBe(409);
    expect((await correct({ outcome: null })).status).toBe(200);
  });
});

describe("the real change sets published under the old rule (data/changesets)", () => {
  const T = ["Alex", "Blair", "Casey"];
  const old = { travelers: T };
  const at = (s: string) => Date.parse(s);
  const a = (user: string, decision: AnswerLike["decision"], when: string): AnswerLike => ({ user, decision, created_at: when });
  const frontMatter = (id: string): ProposalLike => {
    const text = readFileSync(join(contentRoot(), "data", "changesets", `${id}.md`), "utf8");
    const fm = text.split("---")[1];
    const field = (k: string) => fm.match(new RegExp(`^${k}:\\s*(.*)$`, "m"))?.[1]?.replace(/^"|"$/g, "").trim();
    const affects = field("affects")?.replace(/^\[|\]$/g, "").split(",").map((x: string) => x.trim()).filter(Boolean);
    return { id: field("id")!, date: field("date")!, title: field("title"), affects, accepted_on: field("accepted_on"), published: field("published") };
  };

  // Every change set in data/changesets is older than POST_TRIP_RULE_FROM. One not yet marked accepted_on that the
  // worker first sees at deploy is judged by the old rule: passed only if all three approved in time, else expired.
  const ids = readdirSync(join(contentRoot(), "data", "changesets")).filter((f) => /^\d{4}-\d{2}-\d{2}-\d{2}\.md$/.test(f)).map((f) => f.slice(0, -3));
  it("there are some", () => expect(ids.length).toBeGreaterThan(0));
  for (const id of ids) {
    it(`${id} keeps the old rule: all three approving in time passes it, anything less expires on the first cron after deploy`, () => {
      const cs = frontMatter(id);
      expect(isLegacyProposal(cs)).toBe(true);
      if (cs.accepted_on) return;
      // The worker first sees it at deploy time. A proposal about a trip day still to come gets 48 hours from then;
      // one whose day is over (or with no day) closed long ago.
      const deploy = at("2026-11-27T01:00:00Z");
      const seen = { ...old, seenAt: new Date(deploy).toISOString() };
      const st = proposalStatus(cs, [], deploy + 48 * H, seen);
      expect(st).toMatchObject({ state: "expired", why: "not-approved", passed: false, closed: true, legacy: true });
      const next = new Date(Date.parse(`${cs.date}T12:00:00Z`)).toISOString(); // the day after it was written, in Portugal
      // Two approvals aren't enough under the old rule.
      expect(proposalStatus(cs, [a("Alex", "approve", next), a("Blair", "approve", next)], deploy + 48 * H, seen).state).toBe("expired");
      // All three, in time: passed.
      expect(proposalStatus(cs, T.map((u) => a(u, "approve", next)), deploy, seen).state).toBe("passed-by-all");
    });
  }

});

describe("an objection made in time but sent late (R5)", () => {
  const objectAt = (when: string) => h.call("PUT", "/api/approvals/2026-10-01-01", { decision: "changes", note: "Not that day" }, { ...BLAIR, headers: { "x-action-at": when } });
  const passAt = Date.parse(PUB) + 48 * H;

  it("re-opens a proposal recorded as passed by time, if triage hasn't applied it; the pass is kept in change_events", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await answer(ALEX, { decision: "approve" }); // the majority rule needs an approval to pass by time
      await record(passAt);
      expect((await row())!.outcome).toBe("passed-by-time");
      vi.setSystemTime(passAt + 20 * 60_000); // arrives 20 minutes after it passed
      const res = await objectAt(new Date(passAt - 30 * 60_000).toISOString()); // tapped 30 minutes before
      expect(res.status).toBe(200);
      expect((await row())!.outcome).toBeNull();
      expect(await record(passAt + 25 * 60_000)).toEqual([]); // blocked now
      const audit = await h.tripDb.prepare("SELECT before FROM change_events WHERE entity='proposal'").first<{ before: string }>();
      expect(JSON.parse(audit!.before)).toMatchObject({ outcome: "passed-by-time" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("is refused once triage applied it, when it was tapped after the close, or with a forged old time", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await answer(ALEX, { decision: "approve" });
      await record(passAt);
      vi.setSystemTime(passAt + 20 * 60_000);
      const after = await objectAt(new Date(passAt + 5 * 60_000).toISOString());
      expect(after.status).toBe(409);
      expect(after.json.code).toBe("proposal_closed");
      // Older than 48 hours: judged as made now, so too late.
      expect((await objectAt(new Date(passAt - 49 * H).toISOString())).status).toBe(409);
      // No action time at all: too late.
      expect((await answer(BLAIR, { decision: "changes", note: "x" })).status).toBe(409);
      await h.call("POST", "/api/triage/proposals/ack", { ids: [plain.id] }, { triage: true });
      expect((await objectAt(new Date(passAt - 30 * 60_000).toISOString())).status).toBe(409);
      expect((await row())!.outcome).toBe("passed-by-time");
    } finally {
      vi.useRealTimers();
    }
  });
});
