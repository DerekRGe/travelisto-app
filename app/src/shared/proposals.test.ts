import { describe, expect, it } from "vitest";
import { aboutDateOf, isLegacyProposal, proposalStatus, publishedAtOf, tripDayEnd, tripDayStart, whoHasNotAnswered, type AnswerLike, type ProposalLike } from "./proposals";
import { tripSettings } from "./trip-settings";
import { fixtureSettings, installFixtureSettings, inFarEastZone } from "../test/trip-settings";

inFarEastZone();

const T = ["Alex", "Blair", "Casey"];
// These describe the post-trip rules, so they apply from the start of time here; "the old rule" below uses the real start.
// `ctx` is the "no-objection" rule (silence passes it); `maj` is "majority" (this trip's setting, tested further down).
const ctx = { travelers: T, ruleFrom: 0, rule: "no-objection" as const };
const maj = { travelers: T, ruleFrom: 0, rule: "majority" as const };
const at = (s: string) => Date.parse(s);
const H = 3_600_000;
// Published 10:00 trip time (UTC+13) on 28 Nov 2026 (21:00 UTC the day before).
const PUB = "2026-11-27T21:00:00.000Z";
const CLOSE = "2026-11-29T21:00:00.000Z"; // 48 hours later
const plain: ProposalLike = { id: "2026-11-28-01", date: "2026-11-28", title: "Add a stop", affects: ["x-1"], published: PUB };
const a = (user: string, decision: AnswerLike["decision"], when = "2026-11-27T22:00:00Z", choice?: string): AnswerLike => ({ user, decision, created_at: when, choice });

describe("proposalStatus: plain proposals", () => {
  it("is open for 48 hours and says when it passes", () => {
    const st = proposalStatus(plain, [], at(PUB) + H, ctx);
    expect(st.state).toBe("open");
    expect(st.closesAt).toBe(CLOSE);
    expect(st.waitingOn).toEqual(T);
    expect(st.closed).toBe(false);
  });

  it("passes at once when all three approve", () => {
    const st = proposalStatus(plain, [a("Alex", "approve"), a("Blair", "approve"), a("Casey", "approve", "2026-11-28T00:00:00Z")], at(PUB) + 4 * H, ctx);
    expect(st).toMatchObject({ state: "passed-by-all", why: "all", passed: true, closed: true, closedAt: "2026-11-28T00:00:00.000Z", waitingOn: [] });
  });

  it("passes by time at 48 hours when nobody objected, even with no answers", () => {
    expect(proposalStatus(plain, [], at(PUB) + 48 * H - 1, ctx).state).toBe("open");
    const st = proposalStatus(plain, [a("Alex", "approve")], at(PUB) + 48 * H, ctx);
    expect(st).toMatchObject({ state: "passed-by-time", why: "no-objection", closedAt: CLOSE, passed: true });
  });

  it("is blocked by a request for changes, past the deadline too", () => {
    const rows = [a("Alex", "approve"), a("Blair", "changes")];
    expect(proposalStatus(plain, rows, at(PUB) + H, ctx)).toMatchObject({ state: "blocked", objections: ["Blair"], waitingOn: ["Casey"], closesAt: undefined });
    expect(proposalStatus(plain, rows, at(PUB) + 30 * 24 * H, ctx).state).toBe("blocked");
  });

  it("unblocks when the objection is withdrawn (row deleted) or turned into an approval", () => {
    const later = at(PUB) + 50 * H;
    expect(proposalStatus(plain, [a("Alex", "approve")], later, ctx).state).toBe("passed-by-time");
    expect(proposalStatus(plain, [a("Blair", "approve", "2026-11-28T06:00:00Z")], at(PUB) + 10 * H, ctx).state).toBe("open");
  });

  it("ignores answers from people who aren't travelers and the choose decision", () => {
    const st = proposalStatus(plain, [a("Mum", "changes"), a("Alex", "choose", undefined, "x")], at(PUB) + H, ctx);
    expect(st.state).toBe("open");
    expect(st.waitingOn).toEqual(T);
  });

  it("a withdrawn approval puts the person back on the waiting list", () => {
    const st = proposalStatus(plain, [a("Alex", "approve"), a("Blair", "approve")], at(PUB) + H, ctx);
    expect(st.waitingOn).toEqual(["Casey"]);
  });

  it("honours a closes override (instant or date = end of that day, trip time)", () => {
    expect(proposalStatus({ ...plain, closes: "2026-11-28T12:00:00Z" }, [], at("2026-11-28T12:00:00Z"), ctx).state).toBe("passed-by-time");
    const byDate = proposalStatus({ ...plain, closes: "2026-11-30" }, [], at(PUB), ctx);
    expect(byDate.closesAt).toBe("2026-11-30T11:00:00.000Z"); // 24:00 on the 7th, NZDT
  });
});

describe("proposalStatus: about a dated day", () => {
  // Published at 20:00 trip time on Mon 8 Feb 2027, about Tue 9 Feb.
  const day: ProposalLike = { id: "2027-02-08-02", date: "2027-02-08", affects: ["sintra-church", "/itinerary/2027-02-09"], published: "2027-02-08T07:00:00Z" };
  const end = "2027-02-09T11:00:00.000Z"; // 24:00 on the 16th, NZDT

  it("derives the day from the affected itinerary routes and closes at its end, trip time", () => {
    expect(aboutDateOf(day)).toBe("2027-02-09");
    expect(aboutDateOf({ ...day, affects: ["/itinerary/days/2027-02-10", "/itinerary/2027-02-09"] })).toBe("2027-02-09");
    expect(aboutDateOf({ ...day, about_date: "2027-02-10" })).toBe("2027-02-10");
    const st = proposalStatus(day, [], at("2027-02-09T00:00:00Z"), ctx);
    expect(st.closesAt).toBe(end); // before the 48 hours
  });

  it("passes at the end of the day when nobody objected", () => {
    expect(proposalStatus(day, [a("Alex", "approve", "2027-02-08T08:00:00Z")], at(end) - 1, ctx).state).toBe("open");
    expect(proposalStatus(day, [a("Alex", "approve", "2027-02-08T08:00:00Z")], at(end), ctx)).toMatchObject({ state: "passed-by-time", closedAt: end });
  });

  it("expires at the end of the day when someone objected", () => {
    const rows = [a("Alex", "approve", "2027-02-08T08:00:00Z"), a("Casey", "changes", "2027-02-08T09:00:00Z")];
    expect(proposalStatus(day, rows, at(end) - 1, ctx)).toMatchObject({ state: "blocked", closesAt: end });
    expect(proposalStatus(day, rows, at(end), ctx)).toMatchObject({ state: "expired", why: "day-passed", closed: true, passed: false, closedAt: end });
  });

  it("doesn't count approvals given after the day ended as everyone approving", () => {
    const rows = [a("Alex", "approve", "2027-02-08T08:00:00Z"), a("Blair", "approve", "2027-02-08T08:00:00Z"), a("Casey", "approve", "2027-02-11T00:00:00Z")];
    expect(proposalStatus(day, rows, at("2027-02-11T01:00:00Z"), ctx)).toMatchObject({ state: "passed-by-time" });
  });

  it("uses the trip's time zone, not UTC, for the day boundary", () => {
    expect(new Date(tripDayEnd("2027-02-09")).toISOString()).toBe(end);
    // 23:30 on the 16th on the trip's clock is still the 16th, though UTC already says 10:30.
    expect(proposalStatus(day, [a("Blair", "changes", "2027-02-08T08:00:00Z")], at("2027-02-09T10:30:00Z"), ctx).state).toBe("blocked");
  });

  it("follows daylight saving: days are 23 or 25 hours when the clocks change", () => {
    installFixtureSettings(); // the fixture trip's own zone (Europe/Lisbon), which has daylight saving
    // Summer time starts at 01:00 on Sun 28 Mar 2027: that day starts at +00:00 and ends at +01:00, a 23-hour day.
    expect(new Date(tripDayStart("2027-03-28")).toISOString()).toBe("2027-03-28T00:00:00.000Z");
    expect(new Date(tripDayEnd("2027-03-28")).toISOString()).toBe("2027-03-28T23:00:00.000Z");
    // It ends at 02:00 on Sun 25 Oct 2026: a 25-hour day.
    expect(tripDayEnd("2026-10-25") - tripDayStart("2026-10-25")).toBe(25 * H);
  });

  it("the 48 hours still wins when it comes before the day", () => {
    const early = { ...day, date: "2027-01-25", published: "2027-01-25T02:00:00Z" };
    expect(proposalStatus(early, [], at("2027-01-27T02:00:00Z"), ctx).state).toBe("passed-by-time");
  });
});

describe("proposalStatus: group decisions", () => {
  const dec: ProposalLike = { id: "2026-11-28-02", date: "2026-11-28", published: PUB, options: [{ id: "a" }, { id: "b" }, { id: "c" }] };
  const pick = (user: string, choice: string, when = "2026-11-27T22:00:00Z") => a(user, "choose", when, choice);

  it("decides at once when everyone picks the same option", () => {
    expect(proposalStatus(dec, [pick("Alex", "b"), pick("Blair", "b"), pick("Casey", "b")], at(PUB) + H, ctx)).toMatchObject({ state: "passed-by-all", choice: "b" });
  });

  it("stays open before the deadline even with a clear leader", () => {
    expect(proposalStatus(dec, [pick("Alex", "b"), pick("Blair", "b")], at(PUB) + H, ctx)).toMatchObject({ state: "open", waitingOn: ["Casey"] });
  });

  it("closes at its deadline with the most picks", () => {
    const st = proposalStatus(dec, [pick("Alex", "b"), pick("Blair", "b"), pick("Casey", "a")], at(PUB) + 48 * H, ctx);
    expect(st).toMatchObject({ state: "passed-by-time", why: "most-picks", choice: "b", closedAt: CLOSE });
  });

  it("a tie stays open and names the tied options; a later pick breaks it", () => {
    const tied = proposalStatus(dec, [pick("Alex", "a"), pick("Blair", "b")], at(PUB) + 60 * H, ctx);
    expect(tied).toMatchObject({ state: "open", tie: ["a", "b"], closed: false });
    const broken = proposalStatus(dec, [pick("Alex", "a"), pick("Blair", "b"), pick("Casey", "b", "2026-11-30T10:00:00Z")], at(PUB) + 60 * H, ctx);
    expect(broken).toMatchObject({ state: "passed-by-time", choice: "b" });
  });

  it("no picks at all is a tie between every option, never a silent pass", () => {
    expect(proposalStatus(dec, [], at(PUB) + 49 * H, ctx).tie).toEqual(["a", "b", "c"]);
  });

  it("ignores picks of options that no longer exist and plain approvals", () => {
    const st = proposalStatus(dec, [pick("Alex", "zz"), a("Blair", "approve")], at(PUB) + H, ctx);
    expect(st.waitingOn).toEqual(T);
  });
});

describe("proposalStatus: applied and recorded", () => {
  it("a change set already in the plan is passed and applied", () => {
    expect(proposalStatus({ ...plain, accepted_on: "2026-11-29" }, [a("Alex", "approve")], at(PUB), ctx)).toMatchObject({ state: "passed-by-time", applied: true, why: "in-plan" });
    const all = [a("Alex", "approve"), a("Blair", "approve"), a("Casey", "approve")];
    expect(proposalStatus({ ...plain, accepted_on: "2026-11-29" }, all, at(PUB), ctx).state).toBe("passed-by-all");
    expect(proposalStatus({ id: "d", date: "2026-10-07", options: [{ id: "x" }, { id: "y" }], chosen: "y", accepted_on: "2026-10-09" }, [], at(PUB), ctx)).toMatchObject({ applied: true, choice: "y" });
  });

  it("a recorded outcome is final whatever the answers say now", () => {
    const st = proposalStatus(plain, [a("Blair", "changes")], at(PUB) + H, { ...ctx, recorded: { outcome: "passed-by-time", closed_at: CLOSE } });
    expect(st).toMatchObject({ state: "passed-by-time", why: "no-objection", recorded: true, closedAt: CLOSE });
    expect(proposalStatus(plain, [], at(PUB) + H, { ...maj, recorded: { outcome: "passed-by-time", closed_at: CLOSE } }).why).toBe("majority");
    // A non-final record (none is written, but be safe) doesn't freeze anything.
    expect(proposalStatus(plain, [], at(PUB), { ...ctx, recorded: { outcome: "blocked" } }).state).toBe("open");
  });
});

describe("published instant", () => {
  it("prefers content's timestamp, then first-seen, never before the start of its date, trip time", () => {
    const noPub = { id: "x", date: "2026-11-28" };
    expect(new Date(publishedAtOf(plain, "2026-11-28T09:00:00Z")).toISOString()).toBe(PUB);
    expect(new Date(publishedAtOf(noPub, "2026-11-28T09:00:00Z")).toISOString()).toBe("2026-11-28T09:00:00.000Z");
    expect(new Date(publishedAtOf(noPub)).toISOString()).toBe("2026-11-27T11:00:00.000Z");
    expect(new Date(publishedAtOf(noPub, "2026-11-01T00:00:00Z")).toISOString()).toBe("2026-11-27T11:00:00.000Z");
  });
});

describe("whoHasNotAnswered", () => {
  it("lists who still has to answer and when it closes", () => {
    expect(whoHasNotAnswered(plain, [a("Alex", "approve")], at(PUB) + H, ctx)).toEqual({ id: plain.id, title: "Add a stop", waitingOn: ["Blair", "Casey"], closesAt: CLOSE, state: "open", rule: "no-objection", legacy: false, needsAll: false, ownerDecides: false });
  });
  it("is null once closed, when blocked, or when everyone answered", () => {
    expect(whoHasNotAnswered(plain, [], at(PUB) + 49 * H, ctx)).toBeNull();
    expect(whoHasNotAnswered(plain, [a("Blair", "changes")], at(PUB) + H, ctx)).toBeNull();
    const dec = { ...plain, options: [{ id: "a" }, { id: "b" }] };
    expect(whoHasNotAnswered(dec, [a("Alex", "choose", undefined, "a"), a("Blair", "choose", undefined, "b"), a("Casey", "choose", undefined, "b")], at(PUB) + H, ctx)).toBeNull();
  });
});

describe("the old rule (published before POST_TRIP_RULE_FROM)", () => {
  const old = { travelers: T }; // the real start instant
  it("starts with 27 Nov 2026, trip time", () => {
    installFixtureSettings(); // the fixture trip's zone: its rule-start instant is midnight on 27 Nov there
    expect(tripSettings().groupRules.postTripRuleFrom).toBe(fixtureSettings().groupRules.postTripRuleFrom);
    expect(isLegacyProposal({ id: "a", date: "2026-11-27" })).toBe(false);
    expect(isLegacyProposal({ id: "a", date: "2026-11-26" })).toBe(true);
    expect(isLegacyProposal({ id: "a", date: "2026-11-18" })).toBe(true);
    expect(isLegacyProposal({ id: "a", date: "2026-12-03" })).toBe(false);
    expect(isLegacyProposal({ id: "a", date: "2026-12-03", published: "2026-11-24T00:00:00Z" })).toBe(true);
  });

  it("an old proposal with no day stays open until its 48 hours, then expires (silence is not approval)", () => {
    const cs: ProposalLike = { id: "x", date: "2026-11-24", published: "2026-11-24T02:00:00Z" };
    expect(proposalStatus(cs, [a("Alex", "approve", "2026-11-24T03:00:00Z")], at("2026-11-25T01:00:00Z"), old)).toMatchObject({ state: "open", legacy: true });
    expect(proposalStatus(cs, [a("Alex", "approve")], at("2026-11-26T02:00:00Z"), old)).toMatchObject({ state: "expired", why: "not-approved" });
    expect(proposalStatus(cs, [a("Alex", "changes", "2026-11-24T03:00:00Z")], at("2026-11-25T01:00:00Z"), old).state).toBe("blocked");
  });

  it("an old group decision is decided only when everyone picks the same option", () => {
    const dec: ProposalLike = { id: "d", date: "2026-11-13", published: "2026-11-13T02:00:00Z", options: [{ id: "a" }, { id: "b" }] };
    const picks = [a("Alex", "choose", "2026-11-13T03:00:00Z", "a"), a("Blair", "choose", "2026-11-13T03:00:00Z", "a")];
    expect(proposalStatus(dec, picks, at("2026-11-26T02:00:00Z"), old)).toMatchObject({ state: "expired", why: "not-approved" });
  });

  it("a recorded expiry of an old proposal reads as not approved", () => {
    const cs: ProposalLike = { id: "x", date: "2026-11-18" };
    expect(proposalStatus(cs, [], at("2026-11-27T00:00:00Z"), { ...old, recorded: { outcome: "expired", closed_at: "2026-11-26T00:05:00Z" } }).why).toBe("not-approved");
  });
});

describe("a dated proposal first seen after its day ended", () => {
  it("expires instead of passing by time", () => {
    const cs: ProposalLike = { id: "y", date: "2026-12-03", affects: ["/itinerary/2026-12-04"] };
    const st = proposalStatus(cs, [], at("2026-12-06T00:00:00Z"), { travelers: T, rule: "no-objection", seenAt: "2026-12-05T00:00:00Z" });
    expect(st).toMatchObject({ state: "expired", why: "day-passed", passed: false });
    // Seen in time, it passes at the end of the day.
    expect(proposalStatus(cs, [], at("2026-12-06T00:00:00Z"), { travelers: T, rule: "no-objection", seenAt: "2026-12-03T05:00:00Z" }).state).toBe("passed-by-time");
  });
});

describe("proposalStatus: the majority rule", () => {
  const close = at(CLOSE);

  it("is this trip's setting", () => {
    expect(tripSettings().groupRules.proposalPassRule).toBe("majority");
    expect(proposalStatus(plain, [], at(PUB), { travelers: T, ruleFrom: 0 }).rule).toBe("majority");
  });

  it("passes at once when all three approve", () => {
    const st = proposalStatus(plain, [a("Alex", "approve"), a("Blair", "approve"), a("Casey", "approve", "2026-11-28T00:00:00Z")], at(PUB) + 4 * H, maj);
    expect(st).toMatchObject({ state: "passed-by-all", why: "all", closedAt: "2026-11-28T00:00:00.000Z" });
  });

  it("2 approve and 1 silent: open until the close, then passes", () => {
    const rows = [a("Alex", "approve"), a("Blair", "approve")];
    expect(proposalStatus(plain, rows, close - 1, maj)).toMatchObject({ state: "open", closesAt: CLOSE, waitingOn: ["Casey"] });
    expect(proposalStatus(plain, rows, close, maj)).toMatchObject({ state: "passed-by-time", why: "majority", passed: true, closedAt: CLOSE });
  });

  it("1 approves and 2 are silent: passes at the close", () => {
    expect(proposalStatus(plain, [a("Casey", "approve")], close, maj)).toMatchObject({ state: "passed-by-time", why: "majority", closedAt: CLOSE });
  });

  it("nobody answered by the close: deferred (neither passed nor expired), then passes when one approves", () => {
    const st = proposalStatus(plain, [], close + 30 * 24 * H, maj);
    expect(st).toMatchObject({ state: "open", deferred: true, closed: false, passed: false, closesAt: undefined, waitingOn: T });
    expect(proposalStatus(plain, [], close - 1, maj).deferred).toBeUndefined();
    // Reminders keep going to everyone.
    expect(whoHasNotAnswered(plain, [], close + H, maj)).toMatchObject({ waitingOn: T, state: "open" });
    const late = "2026-12-01T03:00:00.000Z";
    expect(proposalStatus(plain, [a("Blair", "approve", late)], at(late) + H, maj)).toMatchObject({ state: "passed-by-time", why: "majority", closedAt: late });
  });

  it("1 approve and 1 ask for changes is blocked, before and after the close", () => {
    const rows = [a("Alex", "approve"), a("Blair", "changes")];
    expect(proposalStatus(plain, rows, at(PUB) + H, maj)).toMatchObject({ state: "blocked", objections: ["Blair"], closesAt: undefined });
    expect(proposalStatus(plain, rows, close + 30 * 24 * H, maj).state).toBe("blocked");
    // A third approval puts approvals ahead: it passes (at the close, or at once after it).
    const three = [...rows, a("Casey", "approve", "2026-12-01T00:00:00Z")];
    expect(proposalStatus(plain, three, at("2026-12-01T01:00:00Z"), maj)).toMatchObject({ state: "passed-by-time", why: "majority", closedAt: "2026-12-01T00:00:00.000Z" });
  });

  it("only a request for changes, no approval: blocked", () => {
    expect(proposalStatus(plain, [a("Casey", "changes")], close + H, maj).state).toBe("blocked");
  });

  it("2 approve and 1 asks for changes: open before the close (approvals lead), passes at it", () => {
    const rows = [a("Alex", "approve"), a("Blair", "approve"), a("Casey", "changes")];
    expect(proposalStatus(plain, rows, at(PUB) + H, maj)).toMatchObject({ state: "open", closesAt: CLOSE });
    expect(proposalStatus(plain, rows, close, maj)).toMatchObject({ state: "passed-by-time", why: "majority" });
  });

  describe("about a dated day", () => {
    // Published 10:00 NZDT on Mon 8 Feb 2027 about Thu 11 Feb: its 48 hours end before the day does.
    const day: ProposalLike = { id: "2027-02-08-03", date: "2027-02-08", affects: ["/itinerary/2027-02-11"], published: "2027-02-07T21:00:00Z" };
    const dayEnd = "2027-02-11T11:00:00.000Z"; // 24:00 on the 18th, NZDT

    it("never approved: deferred after its 48 hours, expires at the end of its day", () => {
      expect(proposalStatus(day, [], at("2027-02-09T21:00:00Z"), maj)).toMatchObject({ state: "open", deferred: true, closesAt: dayEnd });
      expect(proposalStatus(day, [], at(dayEnd), maj)).toMatchObject({ state: "expired", why: "day-passed", closedAt: dayEnd, passed: false });
    });

    it("blocked until its day ends, then expires", () => {
      const rows = [a("Alex", "approve", "2027-02-08T00:00:00Z"), a("Blair", "changes", "2027-02-08T00:00:00Z")];
      expect(proposalStatus(day, rows, at(dayEnd) - 1, maj)).toMatchObject({ state: "blocked", closesAt: dayEnd });
      expect(proposalStatus(day, rows, at(dayEnd), maj)).toMatchObject({ state: "expired", why: "day-passed" });
    });

    it("an approval after its day ended doesn't count", () => {
      expect(proposalStatus(day, [a("Casey", "approve", "2027-02-12T00:00:00Z")], at("2027-02-12T01:00:00Z"), maj)).toMatchObject({ state: "expired" });
    });
  });

  it("doesn't touch old-rule proposals or group decisions", () => {
    const old: ProposalLike = { id: "x", date: "2026-11-24", published: "2026-11-24T02:00:00Z" };
    expect(proposalStatus(old, [a("Alex", "approve", "2026-11-24T03:00:00Z")], at("2026-11-26T02:00:00Z"), { travelers: T, rule: "majority" })).toMatchObject({ state: "expired", why: "not-approved" });
    const dec: ProposalLike = { ...plain, options: [{ id: "a" }, { id: "b" }] };
    expect(proposalStatus(dec, [a("Alex", "choose", undefined, "a")], close, maj)).toMatchObject({ state: "passed-by-time", why: "most-picks", choice: "a" });
  });
});

describe('proposalStatus: the rule "everyone" (a group rule in Settings)', () => {
  const all = { travelers: T, ruleFrom: 0, rule: "everyone" as const };
  it("passes only when every traveler approves", () => {
    const rows = [a("Alex", "approve"), a("Blair", "approve"), a("Casey", "approve", "2026-11-28T00:00:00Z")];
    expect(proposalStatus(plain, rows, at(PUB) + 4 * H, all)).toMatchObject({ state: "passed-by-all", why: "all", needsAll: true, legacy: false, rule: "everyone" });
  });
  it("silence or a majority does not pass it: it expires at its close", () => {
    expect(proposalStatus(plain, [a("Alex", "approve"), a("Blair", "approve")], at(PUB) + 47 * H, all)).toMatchObject({ state: "open", closesAt: CLOSE });
    expect(proposalStatus(plain, [a("Alex", "approve"), a("Blair", "approve")], at(PUB) + 48 * H, all)).toMatchObject({ state: "expired", why: "not-approved", closedAt: CLOSE });
    expect(proposalStatus(plain, [], at(PUB) + 48 * H, all).state).toBe("expired");
    expect(proposalStatus(plain, [a("Blair", "changes")], at(PUB) + H, all).state).toBe("blocked");
  });
  it("the same answers pass under the other rules: the rule decides", () => {
    const rows = [a("Alex", "approve"), a("Blair", "approve")];
    const t = at(PUB) + 48 * H;
    expect(proposalStatus(plain, rows, t, maj)).toMatchObject({ state: "passed-by-time", why: "majority" });
    expect(proposalStatus(plain, rows, t, ctx)).toMatchObject({ state: "passed-by-time", why: "no-objection" });
    expect(proposalStatus(plain, rows, t, all).state).toBe("expired");
  });
  it("a recorded outcome stays final when the rule changes", () => {
    const recorded = { outcome: "passed-by-time" as const, closed_at: CLOSE };
    expect(proposalStatus(plain, [a("Alex", "approve")], at(PUB) + 60 * H, { ...all, recorded })).toMatchObject({ state: "passed-by-time", recorded: true, passed: true });
    expect(proposalStatus(plain, [], at(PUB) + 60 * H, { ...maj, recorded: { outcome: "expired" as const, closed_at: CLOSE } })).toMatchObject({ state: "expired", why: "day-passed" });
  });
  it("a group decision still closes by most picks", () => {
    const cs: ProposalLike = { ...plain, options: [{ id: "x" }, { id: "y" }] };
    const st = proposalStatus(cs, [a("Alex", "choose", undefined, "x"), a("Blair", "choose", undefined, "x"), a("Casey", "choose", undefined, "y")], at(PUB) + 48 * H, all);
    expect(st).toMatchObject({ state: "passed-by-time", why: "most-picks", choice: "x", needsAll: false });
  });
  it("whoHasNotAnswered says it needs everyone", () => {
    expect(whoHasNotAnswered(plain, [], at(PUB) + H, all)).toMatchObject({ rule: "everyone", needsAll: true, legacy: false });
  });
  it("an old-rule proposal still needs everyone under the rule \"majority\"", () => {
    const old = { ...plain, published: "2026-11-01T00:00:00Z" };
    expect(proposalStatus(old, [], at("2026-11-01T01:00:00Z"), { travelers: T, rule: "majority" })).toMatchObject({ legacy: true, needsAll: true });
  });
});

describe("proposalStatus: the owner's decision (decider: owner, roadmap 5.8)", () => {
  const own: ProposalLike = { ...plain, decider: "owner" };
  const owners = { ...maj, owners: ["Alex"] };
  it("is not put to the group: no 48-hour pass, waits on the owners only, travelers' answers don't count", () => {
    const st = proposalStatus(own, [a("Blair", "approve"), a("Casey", "approve")], at(PUB) + 100 * H, owners);
    expect(st).toMatchObject({ state: "open", closed: false, ownerDecides: true, needsAll: false, waitingOn: ["Alex"], approved: [], closesAt: undefined });
    expect(whoHasNotAnswered(own, [], at(PUB) + H, owners)).toMatchObject({ waitingOn: ["Alex"], ownerDecides: true });
  });
  it("an owner's approval passes it at once; asking for changes declines it", () => {
    expect(proposalStatus(own, [a("Alex", "approve")], at(PUB) + H, owners)).toMatchObject({ state: "passed-by-all", why: "owner-approved", passed: true, closedAt: "2026-11-27T22:00:00.000Z" });
    expect(proposalStatus(own, [a("Alex", "changes")], at(PUB) + H, owners)).toMatchObject({ state: "expired", why: "owner-declined", passed: false, closed: true });
    // Two owners: the latest answer settles it.
    const two = { ...owners, owners: ["Alex", "Blair"] };
    expect(proposalStatus(own, [a("Alex", "approve", "2026-11-27T22:00:00Z"), a("Blair", "changes", "2026-11-27T23:00:00Z")], at(PUB) + H, two)).toMatchObject({ why: "owner-declined" });
  });
  it("without an owner list (the app) every answer counts, and it waits on nobody by name", () => {
    expect(proposalStatus(own, [], at(PUB) + H, maj)).toMatchObject({ state: "open", waitingOn: [] });
    expect(proposalStatus(own, [a("Blair", "approve")], at(PUB) + H, maj)).toMatchObject({ state: "passed-by-all", why: "owner-approved" });
  });
  it("one about a dated day closes when the day ends with nobody deciding; a recorded outcome keeps its owner reason", () => {
    const day = { ...own, affects: ["/itinerary/2026-11-29"] };
    expect(proposalStatus(day, [], at(PUB) + H, owners)).toMatchObject({ state: "open", closesAt: new Date(tripDayEnd("2026-11-29")).toISOString() });
    expect(proposalStatus(day, [], tripDayEnd("2026-11-29"), owners)).toMatchObject({ state: "expired", why: "day-passed" });
    expect(proposalStatus(own, [], at(PUB) + H, { ...owners, recorded: { outcome: "expired", closed_at: CLOSE } })).toMatchObject({ state: "expired", why: "owner-declined", recorded: true });
    expect(proposalStatus(own, [], at(PUB) + H, { ...owners, recorded: { outcome: "passed-by-all", closed_at: CLOSE } })).toMatchObject({ why: "owner-approved" });
  });
  it("with options it is the owner's pick: an owner's choice settles it with that option, and nobody else's pick counts", () => {
    const pick = { ...own, options: [{ id: "x" }, { id: "y" }] };
    const choose = (user: string, choice: string, at_: string): AnswerLike => ({ user, decision: "choose", choice, created_at: at_ });
    const [owner] = owners.owners!;
    const other = owners.travelers.find((u) => u !== owner)!;
    // Open, waiting on the owner alone, with no deadline of its own: every traveler picking the same option does not close it.
    const open = proposalStatus(pick, owners.travelers.filter((u) => u !== owner).map((u) => choose(u, "x", PUB)), at(PUB) + 200 * H, owners);
    expect(open).toMatchObject({ ownerDecides: true, state: "open", closed: false, waitingOn: [owner] });
    // The owner's pick closes it at once with their option; a later pick of theirs before it is recorded replaces it.
    expect(proposalStatus(pick, [choose(other, "x", PUB), choose(owner, "y", PUB)], at(PUB) + H, owners)).toMatchObject({ state: "passed-by-all", why: "owner-approved", choice: "y", passed: true });
    // An option that is not one of its options, and an approve, are not a pick.
    expect(proposalStatus(pick, [choose(owner, "z", PUB), { user: owner, decision: "approve", created_at: PUB }], at(PUB) + H, owners)).toMatchObject({ state: "open" });
  });
});
