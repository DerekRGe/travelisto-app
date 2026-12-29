/**
 * The timer's first fixed-rule job (roadmap O.10a, docs/development/architecture.md section 9, row 5): close a proposal that changes nothing in the plan.
 * It does what `.claude/skills/trip-triage/references/proposals.md` ("Closed proposals") says for the cases with no judgment in them:
 *
 *  - An owner's decline with no words (`decider: owner`, asked for changes): the plan does not change, so each idea the proposal carried is declined
 *    with a fixed sentence, then the proposal is acked (`ackProposalOutcomes`, the route's own function).
 *  - A proposal that expired with no idea waiting on it: acked.
 *  - A look or an icon the owner approved (and nothing else): the owner's own Save already set it, so its ideas are done and it is acked.
 *
 * What stays with the routine, because it takes judgment: a proposal that passed and has to be written into the plan; one that expired
 * by time while an idea waits on it ("unless it happened anyway": whether it did is for the agent to read); one the owner declined
 * with words of their own (they say what to propose instead; for an icon, `trip-look` makes the next try from them).
 */
import { backlogAckStatement } from "./triage";
import { all, now } from "./db";
import type { Env } from "./env";
import { notifyAckedIdeas } from "./notify-triggers";
import { log } from "./log";
import { fenced, isFenceRefusal } from "./plan/store";
import { ackOutcomeStatement } from "./proposals";
import { timerWord } from "./timer-words";
import { tripData } from "./trip-context";

export interface ProposalClose {
  id: string;
  /** The status the ideas it carried get: declined (the owner asked for changes) or done (the owner's approval already set it up). */
  status: "declined" | "done";
  /** The ideas waiting on it when it was read, by id. */
  ideas: string[];
  /** The outcome and answers the close was judged on: it is made only while they are still so. */
  outcome: Outcome["outcome"];
  answers: string | null;
}

export interface Outcome {
  changeset_id: string;
  outcome: "passed-by-all" | "passed-by-time" | "expired";
  answers: string | null;
}

const marks = (data: Record<string, unknown>, key: string) => data[key] !== undefined && data[key] !== null && data[key] !== "";

/** Whether any answer on a closed proposal carries words of the owner's own. */
function hasWords(answers: string | null): boolean {
  try {
    return (JSON.parse(answers ?? "[]") as { note?: unknown }[]).some((a) => typeof a.note === "string" && a.note.trim() !== "");
  } catch {
    return true; // unreadable: not for the timer to judge
  }
}

/** Whether the answer that settled an owner's proposal, the latest one, carries words: an earlier answer's note is not about the decline. */
function lastHasWords(answers: string | null): boolean {
  try {
    const last = (JSON.parse(answers ?? "[]") as { note?: unknown; created_at?: string }[]).sort((a, b) => Date.parse(a.created_at ?? "") - Date.parse(b.created_at ?? "")).at(-1);
    return typeof last?.note === "string" && last.note.trim() !== "";
  } catch {
    return true; // unreadable: not for the timer to judge
  }
}

/** Whether an answer on a closed proposal asked for changes: the owner's explicit decline, not a proposal that simply ran out. */
function askedForChanges(answers: string | null): boolean {
  try {
    return (JSON.parse(answers ?? "[]") as { decision?: unknown }[]).some((a) => a.decision === "changes");
  } catch {
    return false;
  }
}

/** The closed proposals the trip has not applied or archived yet, oldest first, a bounded number: the timer's one read of them (worker/timer.ts `readWork`). */
export const OUTCOMES_SQL = "SELECT changeset_id, outcome, answers FROM proposal_outcomes WHERE outcome IS NOT NULL AND applied_at IS NULL ORDER BY changeset_id ASC LIMIT 20";

/** Which of those closed proposals the timer may close. */
export async function proposalCloses(db: D1Database, outcomes: readonly Outcome[]): Promise<ProposalClose[]> {
  if (!outcomes.length) return [];
  const ids = outcomes.map((o) => o.changeset_id);
  const marks_ = ids.map(() => "?").join(",");
  const [sets, ideas] = await Promise.all([
    all<{ id: string; data: string }>(db, `SELECT id, data FROM plan_changesets WHERE id IN (${marks_})`, ...ids),
    all<{ id: string; changeset_id: string }>(db, `SELECT id, changeset_id FROM backlog WHERE status='in-changeset' AND changeset_id IN (${marks_}) ORDER BY id`, ...ids),
  ]);
  const dataOf = new Map<string, Record<string, unknown>>();
  for (const s of sets) {
    try {
      dataOf.set(s.id, JSON.parse(s.data) as Record<string, unknown>);
    } catch {
      /* unreadable: left to the routine */
    }
  }
  const out: ProposalClose[] = [];
  for (const o of outcomes) {
    const data = dataOf.get(o.changeset_id);
    if (!data) continue; // not in the draft any more: the routine looks
    const carried = ideas.filter((i) => i.changeset_id === o.changeset_id).map((i) => i.id);
    const byOwner = data.decider === "owner";
    const judged = { id: o.changeset_id, outcome: o.outcome, answers: o.answers };
    if (o.outcome === "expired") {
      // The owner's words on a decline say what they want instead: the brief for the next proposal, or the next icon (trip-look).
      if (marks(data, "icon") ? hasWords(o.answers) : byOwner && askedForChanges(o.answers) && lastHasWords(o.answers)) continue;
      if (carried.length === 0) out.push({ ...judged, status: "declined", ideas: [] });
      else if (byOwner && askedForChanges(o.answers)) out.push({ ...judged, status: "declined", ideas: carried });
      continue;
    }
    // Passed: only a look or an icon alone, which the owner's own approval has already set.
    const changes = Array.isArray(data.changes) ? data.changes.length : 0;
    if (byOwner && (marks(data, "look") || marks(data, "icon")) && !changes && !marks(data, "options")) out.push({ ...judged, status: "done", ideas: carried });
  }
  return out;
}

/**
 * The fence condition (SQL; binds: id, outcome, answers, id, the ideas' ids as JSON in id order) that a closed proposal is still as the
 * close was judged: not applied yet, the same outcome and answers, and exactly the same ideas waiting on it.
 */
const STILL_SO = `EXISTS (SELECT 1 FROM proposal_outcomes WHERE changeset_id=? AND applied_at IS NULL AND outcome=? AND answers IS ?)
  AND (SELECT json_group_array(id) FROM (SELECT id FROM backlog WHERE status='in-changeset' AND changeset_id=? ORDER BY id)) = ?`;

/**
 * Close each, its ideas and the proposal in ONE batch (so none is left waiting on a closed proposal), fenced on what the close was judged
 * on: an owner who corrects the outcome, or an idea joined or taken off it, after the read stores nothing, and the next tick judges it again.
 * Returns how many were closed.
 */
export async function closeProposals(env: Env, closes: readonly ProposalClose[]): Promise<number> {
  const db = tripData();
  const at = now();
  let closed = 0;
  for (const c of closes) {
    const note = timerWord(c.status === "declined" ? "ownerDeclined" : "ownerApproved");
    const statements = [...c.ideas.map((id) => backlogAckStatement(db, { id, status: c.status, resolution_note: note }, at, null)), ackOutcomeStatement(db, c.id, at)];
    try {
      await db.batch(fenced(db, STILL_SO, [c.id, c.outcome, c.answers, c.id, JSON.stringify(c.ideas)], statements));
    } catch (e) {
      if (!isFenceRefusal(e)) throw e;
      log.info("timer.skipped", { reason: "changed" });
      continue;
    }
    if (c.ideas.length) await notifyAckedIdeas(env, c.ideas);
    closed++;
  }
  return closed;
}
