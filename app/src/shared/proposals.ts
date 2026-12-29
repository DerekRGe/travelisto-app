/**
 * The group's proposal rules (post-trip review C2), one pure function shared by the app and the worker.
 *
 *  - It passes at once when every traveler approves.
 *  - At its close (48 hours after it is published) it is judged by the group's rule (`ctx.rule`: the stored setting,
 *    src/shared/group-rules.ts; the trip settings' proposal rule until the trip owner changes it):
 *     "no-objection": it PASSES unless a traveler has asked for changes.
 *     "majority": it PASSES when at least one traveler approved and approvals outnumber requests for changes.
 *       With no answer at all it is DEFERRED: it neither passes nor expires, stays open, and passes as soon as
 *       approvals outnumber requests for changes.
 *     "everyone": it passes only when every traveler approved; otherwise it EXPIRES at its close (the OLD RULE below,
 *       chosen as a setting). A pick-one group decision still closes by most picks.
 *    A changed rule applies to proposals not yet closed; a recorded outcome stays final.
 *  - "Ask for changes" blocks it (in "majority": while requests for changes are at least as many as approvals)
 *    until that traveler approves or takes the answer back.
 *  - A proposal about a dated trip day closes at the end of that day (trip time, TRIP_TZ): if it hasn't passed by
 *    then, it EXPIRES. Answers given after the day ended don't count.
 *  - A pick-one group decision (`options`) closes at its deadline with the option that has the most picks;
 *    a tie stays open (and says so) until a pick breaks it. All travelers picking the same option decides it at once.
 *
 * Content can override the timing per proposal: `published` (the instant it went live), `closes` (the deadline
 * instead of published + 48 h) and `about_date` (the trip day it is about; otherwise the earliest
 * `/itinerary/<date>` route in `affects`). Without `published`, the worker's first-seen time (D1
 * `proposal_outcomes.first_seen_at`) stands in, else the start of `date` on the trip's clock.
 *
 * A change set marked `decider: owner` (roadmap 5.8: a big change, in the owner's review queue) is not put to the group:
 * only a trip owner's answer counts (`ctx.owners`; the worker accepts no one else's). Approve passes it at once
 * ("passed-by-all", why "owner-approved"); ask for changes declines it ("expired", why "owner-declined") and triage
 * archives it. It has no 48-hour window: it waits for an owner, unless the trip day it is about ends first. With `options` it is
 * the owner's pick (the kickoff's route sketches): the option an owner chooses is the outcome, at once.
 *
 * Once the worker has recorded an outcome (cron, `worker/proposals.ts`) that outcome is final: later
 * changes to answers can't flip it (only the trip owner can correct one: `triage-client.ts proposal-outcome`). A change set
 * the repo already marks `accepted_on` / `chosen` is applied.
 *
 * OLD RULE for proposals published before POST_TRIP_RULE_FROM (made when all travelers had to approve and silence
 * meant "not approved"): such a proposal passes only when every traveler approved; otherwise it EXPIRES at its
 * close (48 hours, or the end of its day) — never passes by time. Its "published" instant for this test is
 * content's `published`, else the start of its `date` on the trip's clock (never the worker's first-seen time,
 * which for an old proposal is the day the new rule was deployed).
 *
 * A dated proposal the worker first sees after its day has ended expires (nobody could have answered in time).
 *
 * Day boundaries come from the trip's IANA zone (TRIP_TZ), so they follow daylight saving: never a fixed offset.
 */

export const PROPOSAL_WINDOW_HOURS = 48;
/**
 * The day the current pass rule (the trip's `groupRules.proposalPassRule`) took effect is the trip's
 * `groupRules.postTripRuleFrom` (src/shared/trip-settings.ts). Proposals published before it keep the old rule
 * (all travelers must approve; otherwise they expire).
 */
import { tripSettings } from "./trip-settings";
import type { ProposalPassRule } from "./group-rules";
export type { ProposalPassRule };
import { tripDayEnd, tripDayStart } from "./deadline";
export { tripDayEnd, tripDayStart };
const HOUR = 3_600_000;

export type ProposalState = "open" | "passed-by-all" | "passed-by-time" | "blocked" | "expired";
/** States that end a proposal: recorded once, never changed. */
export const FINAL_STATES: readonly ProposalState[] = ["passed-by-all", "passed-by-time", "expired"];
export const isFinal = (s: ProposalState | null | undefined): s is "passed-by-all" | "passed-by-time" | "expired" => !!s && FINAL_STATES.includes(s);

/** The parts of a change set the rules read (`Changeset` from shared/schema fits). */
export interface ProposalLike {
  id: string;
  /** YYYY-MM-DD it was written */
  date: string;
  title?: string;
  affects?: string[];
  options?: { id: string }[];
  chosen?: string;
  accepted_on?: string;
  /** ISO instant it was published (optional front matter) */
  published?: string;
  /** Deadline override: an ISO instant, or a date (= the end of that day, trip time) */
  closes?: string;
  /** The trip day it is about (YYYY-MM-DD) */
  about_date?: string;
  /** `owner`: only a trip owner decides it (roadmap 5.8); otherwise the group answers it by its rules. */
  decider?: "group" | "owner";
}

export interface AnswerLike {
  user: string;
  user_id?: string;
  decision: "approve" | "changes" | "choose";
  choice?: string | null;
  created_at: string;
}

/** What the worker keeps per proposal (migration 0034). */
export interface ProposalRecord {
  changeset_id: string;
  first_seen_at: string;
  outcome?: ProposalState | null;
  choice?: string | null;
  closed_at?: string | null;
  recorded_at?: string | null;
  /** Set when triage has applied (passed) or archived (expired) it in the repo. */
  applied_at?: string | null;
}

export interface ProposalContext {
  travelers: readonly string[];
  /** The worker's first-seen instant, when content has no `published`. */
  seenAt?: string | null;
  /** The worker's recorded outcome: final once set. */
  recorded?: Pick<ProposalRecord, "outcome" | "choice" | "closed_at"> | null;
  /** When the post-trip rule starts (epoch ms). Defaults to POST_TRIP_RULE_FROM; tests override it. */
  ruleFrom?: number;
  /** How it passes at its close: the group's stored rule (src/shared/group-rules.ts). Defaults to PROPOSAL_PASS_RULE. */
  rule?: ProposalPassRule;
  /**
   * The trip's owners (the same names as `travelers`), for a proposal only an owner decides: only their answers count and
   * they are the ones it waits on. Without it (the app, which does not list owners) every answer counts, since the worker
   * accepts answers on such a proposal from an owner only, and it waits on nobody by name.
   */
  owners?: readonly string[];
}

/**
 * Why it closed. `no-objection`: passed at its close with nobody asking for changes (rule "no-objection").
 * `majority`: passed at (or, deferred, after) its close with more approvals than requests for changes (rule
 * "majority"). `not-approved`: an old-rule proposal that closed without every traveler's approval.
 */
export type ProposalWhy = "all" | "no-objection" | "majority" | "day-passed" | "most-picks" | "in-plan" | "not-approved" | "owner-approved" | "owner-declined";

export interface ProposalStatus {
  state: ProposalState;
  /** passed-by-all, passed-by-time or expired */
  closed: boolean;
  passed: boolean;
  /** When it will close by itself (open: pass time; blocked: expiry, if it is about a day). */
  closesAt?: string;
  /** When it closed. */
  closedAt?: string;
  why?: ProposalWhy;
  /** Group decision: the option it closed with (or the agreed one). */
  choice?: string;
  /** Group decision past its deadline with a tie: the option ids tied on top. */
  tie?: string[];
  /** The repo already has it in the plan (`accepted_on` or `chosen`). */
  applied: boolean;
  /** From the worker's record: frozen, answers can't change it. */
  recorded: boolean;
  publishedAt: string;
  aboutDate?: string;
  /** Plain proposals: who approved / asked for changes. Group decisions: who picked. */
  approved: string[];
  objections: string[];
  /** Travelers with no answer yet. */
  waitingOn: string[];
  /** Published before POST_TRIP_RULE_FROM: it needs every traveler's approval (silence doesn't pass it). */
  legacy: boolean;
  /** A plain proposal that needs every traveler's approval: `legacy`, or the rule "everyone". */
  needsAll: boolean;
  /** The pass rule it is judged by (ignored by `legacy` proposals, group decisions and the owner's decisions). */
  rule: ProposalPassRule;
  /** Only a trip owner decides it (`decider: owner`): no time rule, no group answers. */
  ownerDecides: boolean;
  /**
   * Rule "majority" only: its 48 hours are up and nobody has answered, so it neither passed nor expired. It stays
   * `open` and passes as soon as approvals outnumber requests for changes (`closesAt`: the end of its day, if dated).
   */
  deferred?: boolean;
}

const ms = (iso: string) => Date.parse(iso);
const iso = (t: number) => new Date(t).toISOString();
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The trip day a proposal is about: `about_date`, else the earliest `/itinerary/<date>` it touches. */
export function aboutDateOf(cs: ProposalLike): string | undefined {
  if (cs.about_date && DATE.test(cs.about_date)) return cs.about_date;
  const days = (cs.affects ?? []).map((a) => a.match(/^\/itinerary\/(?:days\/)?(\d{4}-\d{2}-\d{2})$/)?.[1]).filter((d): d is string => !!d);
  return days.sort()[0];
}

/** The published instant: content's `published`, else first seen by the worker, never before the start of `date` on the trip's clock. */
export function publishedAtOf(cs: ProposalLike, seenAt?: string | null): number {
  const floor = tripDayStart(cs.date);
  const p = cs.published && !Number.isNaN(ms(cs.published)) ? ms(cs.published) : seenAt && !Number.isNaN(ms(seenAt)) ? ms(seenAt) : floor;
  return Math.max(p, floor);
}

/** Published under the old rule? Judged by content's `published`, else the start of `date` on the trip's clock (never first-seen). */
export function isLegacyProposal(cs: ProposalLike, ruleFrom = ms(tripSettings().groupRules.postTripRuleFrom)): boolean {
  const own = cs.published && !Number.isNaN(ms(cs.published)) ? ms(cs.published) : tripDayStart(cs.date);
  return !(own >= ruleFrom);
}

/** The deadline before any day rule: `closes` (a date means the end of that trip day), else published + 48 h. */
function deadlineOf(cs: ProposalLike, published: number): number {
  if (cs.closes) {
    if (DATE.test(cs.closes)) return tripDayEnd(cs.closes);
    if (!Number.isNaN(ms(cs.closes))) return ms(cs.closes);
  }
  return published + PROPOSAL_WINDOW_HOURS * HOUR;
}

/**
 * Where a proposal stands at `now`. Pure: same inputs, same answer.
 *   proposalStatus(cs, approvalsForThisChangeset, Date.now(), { travelers, seenAt, recorded })
 */
export function proposalStatus(cs: ProposalLike, approvals: readonly AnswerLike[], now: number | Date, ctx: ProposalContext): ProposalStatus {
  const t = typeof now === "number" ? now : now.getTime();
  const travelers = [...ctx.travelers];
  const published = publishedAtOf(cs, ctx.seenAt);
  const aboutDate = aboutDateOf(cs);
  const dayEnd = aboutDate ? tripDayEnd(aboutDate) : Infinity;
  const deadline = deadlineOf(cs, published);
  const closeAt = Math.min(deadline, dayEnd);
  const optionIds = cs.options?.length ? new Set(cs.options.map((o) => o.id)) : undefined;
  const mine = (u: string) => travelers.includes(u);
  const rows = approvals.filter((a) => mine(a.user) && (optionIds ? a.decision === "choose" && !!a.choice && optionIds.has(a.choice) : a.decision !== "choose"));
  const approved = rows.filter((a) => a.decision === "approve" || a.decision === "choose").map((a) => a.user);
  const objections = optionIds ? [] : rows.filter((a) => a.decision === "changes").map((a) => a.user);
  const answered = new Set(rows.map((a) => a.user));
  const waitingOn = travelers.filter((u) => !answered.has(u));
  const legacy = isLegacyProposal(cs, ctx.ruleFrom);
  const rule: ProposalPassRule = ctx.rule ?? tripSettings().groupRules.proposalPassRule;
  // The old rule, by date or chosen as the group's rule: silence never passes a plain proposal.
  const ownerDecides = cs.decider === "owner";
  const needsAll = !optionIds && !ownerDecides && (legacy || rule === "everyone");
  const base = { publishedAt: iso(published), aboutDate, approved, objections, waitingOn, applied: false, recorded: false, legacy, needsAll, rule, ownerDecides };
  const done = (state: ProposalState, why: ProposalWhy, closedAt: number | string | undefined, extra: Partial<ProposalStatus> = {}): ProposalStatus => ({
    ...base,
    state,
    closed: isFinal(state),
    passed: state === "passed-by-all" || state === "passed-by-time",
    why,
    closedAt: closedAt === undefined ? undefined : typeof closedAt === "string" ? closedAt : iso(closedAt),
    waitingOn: isFinal(state) ? [] : waitingOn,
    ...extra,
  });
  const latest = (rs: readonly AnswerLike[]) => Math.max(...rs.map((a) => ms(a.created_at)).filter((x) => !Number.isNaN(x)), published);
  const allSame = optionIds && travelers.length > 0 && answered.size === travelers.length && new Set(rows.map((a) => a.choice)).size === 1 ? rows[0].choice! : undefined;

  // 1. The repo already has it in the plan.
  if (cs.accepted_on || cs.chosen) {
    const choice = cs.chosen ?? allSame;
    const everyone = optionIds ? !!allSame && allSame === choice : travelers.every((u) => approved.includes(u));
    return done(everyone ? "passed-by-all" : "passed-by-time", "in-plan", cs.accepted_on ? iso(tripDayStart(cs.accepted_on)) : undefined, { applied: true, choice });
  }
  // 2. The worker recorded how it closed: final.
  if (ctx.recorded && isFinal(ctx.recorded.outcome)) {
    const why: ProposalWhy = ownerDecides
      ? ctx.recorded.outcome === "expired" ? "owner-declined" : "owner-approved"
      : ctx.recorded.outcome === "passed-by-all" ? "all" : ctx.recorded.outcome === "expired" ? (needsAll ? "not-approved" : "day-passed") : optionIds ? "most-picks" : rule === "everyone" ? "all" : rule;
    return done(ctx.recorded.outcome, why, ctx.recorded.closed_at ?? undefined, { recorded: true, choice: ctx.recorded.choice ?? undefined });
  }

  // 3. The owner's decision: the latest owner answer settles it at once (approve: it passes; ask for changes: it is
  // declined, and triage archives it). No time rule: it waits for an owner, unless its trip day ends first.
  if (ownerDecides) {
    const owners = ctx.owners;
    // With options it is the owner's pick: the latest valid choice of an owner settles it with that option. Nobody else's pick counts.
    const theirs = approvals.filter((a) => (optionIds ? a.decision === "choose" && !!a.choice && optionIds.has(a.choice) : a.decision !== "choose") && (owners ? owners.includes(a.user) : true));
    const last = [...theirs].sort((x, y) => ms(x.created_at) - ms(y.created_at)).at(-1);
    const own = {
      approved: theirs.filter((a) => a.decision === "approve" || a.decision === "choose").map((a) => a.user),
      objections: theirs.filter((a) => a.decision === "changes").map((a) => a.user),
      waitingOn: owners ? owners.filter((u) => !theirs.some((a) => a.user === u)) : [],
    };
    if (last && !(ms(last.created_at) > dayEnd)) {
      const approve = last.decision === "approve" || last.decision === "choose";
      return { ...done(approve ? "passed-by-all" : "expired", approve ? "owner-approved" : "owner-declined", ms(last.created_at), optionIds ? { choice: last.choice ?? undefined } : {}), ...own, waitingOn: [] };
    }
    if (t >= dayEnd) return { ...done("expired", "day-passed", dayEnd), ...own, waitingOn: [] };
    return { ...base, ...own, state: "open", closed: false, passed: false, closesAt: Number.isFinite(dayEnd) ? iso(dayEnd) : undefined };
  }

  // 4. A pick-one group decision.
  if (optionIds) {
    if (allSame) return done("passed-by-all", "all", latest(rows), { choice: allSame });
    // The old rule: only everyone picking the same option decides it; otherwise it expires at its close.
    if (legacy && t >= closeAt) return done("expired", "not-approved", closeAt);
    if (t >= closeAt) {
      const counts = new Map([...optionIds].map((id) => [id, rows.filter((a) => a.choice === id).length]));
      const top = Math.max(...counts.values());
      const leaders = [...counts].filter(([, n]) => n === top).map(([id]) => id);
      if (top > 0 && leaders.length === 1) return done("passed-by-time", "most-picks", closeAt, { choice: leaders[0] });
      return { ...base, state: "open", closed: false, passed: false, closesAt: iso(closeAt), tie: leaders };
    }
    return { ...base, state: "open", closed: false, passed: false, closesAt: iso(closeAt) };
  }

  // 5. A plain proposal. Answers given after its day ended don't count.
  if (travelers.length > 0 && travelers.every((u) => approved.includes(u))) {
    const last = latest(rows);
    if (last <= dayEnd) return done("passed-by-all", "all", last);
  }
  // The old rule (or the rule "everyone"): silence never passes it. Open (or on hold) until it closes, then expired.
  if (needsAll) {
    if (t >= closeAt) return done("expired", "not-approved", closeAt);
    if (objections.length > 0) return { ...base, state: "blocked", closed: false, passed: false, closesAt: iso(closeAt) };
    return { ...base, state: "open", closed: false, passed: false, closesAt: iso(closeAt) };
  }
  // First seen (or published) after its day ended: nobody had a chance to answer, so it can't pass by time.
  if (published >= dayEnd) return done("expired", "day-passed", dayEnd);
  const blockedTill = Number.isFinite(dayEnd) ? iso(dayEnd) : undefined;

  if (rule === "majority") {
    // Answers given after its day ended don't count. Approvals must outnumber requests for changes.
    const inTime = rows.filter((a) => !(ms(a.created_at) > dayEnd));
    const yes = inTime.filter((a) => a.decision === "approve").length;
    const no = inTime.filter((a) => a.decision === "changes").length;
    const ahead = yes > 0 && yes > no;
    if (ahead && t >= closeAt) return done("passed-by-time", "majority", Math.max(closeAt, latest(inTime)));
    if (t >= dayEnd) return done("expired", "day-passed", dayEnd);
    if (no > 0 && !ahead) return { ...base, state: "blocked", closed: false, passed: false, closesAt: blockedTill };
    // Its 48 hours are up with no answer at all: deferred, open until approvals lead (or its day ends).
    if (t >= closeAt) return { ...base, state: "open", closed: false, passed: false, closesAt: blockedTill, deferred: true };
    return { ...base, state: "open", closed: false, passed: false, closesAt: iso(closeAt) };
  }

  if (objections.length === 0 && t >= closeAt) return done("passed-by-time", "no-objection", closeAt);
  if (objections.length > 0 && t >= dayEnd) return done("expired", "day-passed", dayEnd);
  if (objections.length > 0) return { ...base, state: "blocked", closed: false, passed: false, closesAt: blockedTill };
  return { ...base, state: "open", closed: false, passed: false, closesAt: iso(closeAt) };
}

/**
 * For reminders (wave 3): who still hasn't answered proposal X, and when it closes. Null once it has closed or
 * when everyone has answered. A blocked proposal lists nobody (it waits on a change, not on answers).
 */
export function whoHasNotAnswered(
  cs: ProposalLike,
  approvals: readonly AnswerLike[],
  now: number | Date,
  ctx: ProposalContext,
): { id: string; title?: string; waitingOn: string[]; closesAt?: string; state: ProposalState; deferred?: boolean; rule: ProposalPassRule; legacy: boolean; needsAll: boolean; ownerDecides: boolean } | null {
  const st = proposalStatus(cs, approvals, now, ctx);
  if (st.closed || st.state === "blocked" || st.waitingOn.length === 0) return null;
  return { id: cs.id, title: cs.title, waitingOn: st.waitingOn, closesAt: st.closesAt, state: st.state, ...(st.deferred ? { deferred: true } : {}), rule: st.rule, legacy: st.legacy, needsAll: st.needsAll, ownerDecides: st.ownerDecides };
}
