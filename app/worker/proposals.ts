/**
 * Proposal outcomes (migration 0034, rules in src/shared/proposals.ts).
 *
 * The cron records when each deployed change set was first seen (its published instant when content has none) and,
 * once the rules close a proposal, its outcome, once. Triage reads closed outcomes from /triage/proposals, applies a
 * passed proposal or archives an expired one in the repo, and acks it.
 */
import { type Read, readOne } from "./reads";
import { z } from "zod";
import type { Approval } from "../src/shared/api";
import { isFinal, proposalStatus, whoHasNotAnswered, type ProposalLike, type ProposalRecord } from "../src/shared/proposals";
import { planFile, publishedVersion } from "./plan/published";
import { parseUsers } from "./auth";
import { rosterNow } from "./accounts";
import { all, markDirty, now, type Row } from "./db";
import type { App, Env } from "./env";
import { err, parse, targetId } from "./http";
import { readGroupRules } from "./group-rules";
import { named, namedRows, resolvePerson } from "./people";
import { tripData } from "./trip-context";

const asProposal = (r: Row): ProposalLike | null =>
  typeof r.id === "string" && typeof r.date === "string" ? (r as unknown as ProposalLike) : null;

/** The deployed change sets (content.json). */
export async function deployedProposals(env: Env): Promise<ProposalLike[]> {
  const res = await planFile(env, "http://localhost", "content");
  if (!res.ok) throw new Error(`content.json ${res.status}`);
  const content = (await res.json()) as Row;
  return (Array.isArray(content.changesets) ? (content.changesets as Row[]) : []).map(asProposal).filter((p): p is ProposalLike => !!p);
}

/** The trip's owners by name (the names `parseUsers` gives travelers): only they decide a `decider: owner` proposal. */
export const ownerNames = (): string[] => rosterNow().members.filter((m) => m.role === "owner").map((m) => m.name);

/** The recorded answers of a closed proposal, as the app reads them: each answer's `user_id` shown as the person's name under `user`. */
const answersOut = (json: string | null): string | null => {
  if (!json) return json;
  try {
    const list = JSON.parse(json) as Record<string, unknown>[];
    return JSON.stringify(list.map((a) => named(a, { user_id: "user" })));
  } catch {
    return json;
  }
};
export const proposalRecordsRead = (db: D1Database): Read<ProposalRecord[]> => ({
  stmts: [db.prepare("SELECT * FROM proposal_outcomes")],
  out: ([rows]) => rows.map((r) => ("answers" in r ? { ...r, answers: answersOut((r.answers as string | null) ?? null) } : r)) as unknown as ProposalRecord[],
});
export const proposalRecords = (db: D1Database) => readOne(db, proposalRecordsRead(db));
/** Every answer on every proposal, with the person's name under `user` (the stored column is an account id). */
export const approvalRows = async (db: D1Database, order = ""): Promise<Approval[]> => namedRows(await all<Record<string, unknown>>(db, "SELECT * FROM approvals" + order), { user_id: "user" }) as unknown as Approval[];

/**
 * Cron step: note first-seen times, then record the outcome of every proposal that has closed and isn't in the plan
 * yet. Returns the ids it recorded. `changesets` is for tests; the cron reads the deployed content.
 */
export async function recordProposalOutcomes(env: Env, t = Date.now(), changesets?: ProposalLike[]): Promise<string[]> {
  const db = tripData();
  // A trip that has never published reads the deployment's sample plan: its proposals are nobody's here, and an imported trip may hold one with the same id.
  const sets = changesets ?? ((await publishedVersion()) === null ? [] : await deployedProposals(env));
  if (!sets.length) return [];
  const travelers = Object.values(parseUsers(env));
  const owners = ownerNames();
  const [approvals, { proposal_rule: rule }] = await Promise.all([approvalRows(db), readGroupRules(db)]);
  const at = new Date(t).toISOString();
  // First seen: now, or the first answer if someone answered before this worker knew it (proposals older than 0034).
  const firstSeen = (id: string) => {
    const first = approvals.filter((a) => a.changeset_id === id).map((a) => a.created_at).sort()[0];
    return first && first < at ? first : at;
  };
  const insert = sets.map((cs) => db.prepare("INSERT OR IGNORE INTO proposal_outcomes (changeset_id, first_seen_at) VALUES (?,?)").bind(cs.id, firstSeen(cs.id)));
  for (let i = 0; i < insert.length; i += 50) await db.batch(insert.slice(i, i + 50));

  const records = new Map((await proposalRecords(db)).map((r) => [r.changeset_id, r]));
  const writes: D1PreparedStatement[] = [];
  const recorded: string[] = [];
  for (const cs of sets) {
    const rec = records.get(cs.id);
    if (cs.accepted_on || cs.chosen || isFinal(rec?.outcome)) continue;
    const answers = approvals.filter((a) => a.changeset_id === cs.id);
    // The group's rule as it stands now: a changed rule judges every proposal that hasn't closed yet.
    const st = proposalStatus(cs, answers, t, { travelers, seenAt: rec?.first_seen_at, rule, owners });
    if (!st.closed) continue;
    recorded.push(cs.id);
    writes.push(
      db
        .prepare("UPDATE proposal_outcomes SET outcome=?, choice=?, closed_at=?, recorded_at=?, answers=? WHERE changeset_id=? AND outcome IS NULL")
        .bind(st.state, st.choice ?? null, st.closedAt ?? at, at, JSON.stringify(answers.map(({ user, decision, choice, note, created_at }) => ({ user_id: resolvePerson(user) ?? user, decision, choice, note, created_at }))), cs.id),
    );
  }
  if (writes.length) {
    await db.batch(writes);
    // Triage applies (or archives) what just closed.
    await markDirty(db);
  }
  return recorded;
}

/** True when the proposal has a recorded outcome: answers can't change any more. */
export async function proposalClosed(db: D1Database, id: string): Promise<boolean> {
  try {
    const row = await db.prepare("SELECT outcome FROM proposal_outcomes WHERE changeset_id=?").bind(id).first<{ outcome: string | null }>();
    return isFinal(row?.outcome as ProposalRecord["outcome"]);
  } catch {
    return false; // a preview ahead of migration 0034
  }
}

/** The proposal's record when it has a final outcome, else null. */
export async function closedRecord(db: D1Database, id: string): Promise<ProposalRecord | null> {
  try {
    const row = await db.prepare("SELECT * FROM proposal_outcomes WHERE changeset_id=?").bind(id).first<ProposalRecord>();
    return row && isFinal(row.outcome) ? row : null;
  } catch {
    return null; // a preview ahead of migration 0034
  }
}

/**
 * For reminders (wave 3): every open proposal with who still hasn't answered it and when it closes.
 *   const list = await proposalsAwaitingAnswers(env);  // [{ id, title, waitingOn: ["Blair"], closesAt, state }]
 */
export async function proposalsAwaitingAnswers(env: Env, t = Date.now(), changesets?: ProposalLike[]) {
  const sets = changesets ?? (await deployedProposals(env));
  const travelers = Object.values(parseUsers(env));
  const [approvals, records, { proposal_rule: rule }] = await Promise.all([approvalRows(tripData()), proposalRecords(tripData()), readGroupRules(tripData())]);
  const byId = new Map(records.map((r) => [r.changeset_id, r]));
  return sets.flatMap((cs) => {
    const rec = byId.get(cs.id);
    const w = whoHasNotAnswered(cs, approvals.filter((a) => a.changeset_id === cs.id), t, { travelers, seenAt: rec?.first_seen_at, recorded: rec, rule, owners: ownerNames() });
    return w ? [w] : [];
  });
}

const ackBody = z.object({ ids: z.array(targetId).min(1).max(200) }).strict();
/** the trip owner's correction of a wrongly recorded outcome: `null` clears it (the next cron judges it again by the rules). */
const outcomeBody = z
  .object({
    outcome: z.enum(["passed-by-all", "passed-by-time", "expired"]).nullable(),
    choice: targetId.nullish(),
    note: z.string().trim().max(300).optional(),
  })
  .strict();

/** The statement that marks one closed proposal applied or archived (a proposal with no outcome is left as it is). */
export const ackOutcomeStatement = (db: D1Database, id: string, at: string): D1PreparedStatement =>
  db.prepare("UPDATE proposal_outcomes SET applied_at=COALESCE(applied_at, ?) WHERE changeset_id=? AND outcome IS NOT NULL").bind(at, id);

/**
 * Mark closed proposals as applied or archived (what `POST /triage/proposals/ack` does; the timer, worker/timer-proposals.ts, uses its statement).
 * `unmatched`: ids with no closed outcome. `ideas_still_open`: ideas still marked as waiting on one of them. An idea marked as waiting
 * on a proposal that is now closed sits in "Waiting for answers" for good (three did after the trip): the ack goes through, and the
 * answer names them so the caller closes them too.
 */
export async function ackProposalOutcomes(db: D1Database, ids: string[], at = now()) {
  const results = await db.batch(ids.map((id) => ackOutcomeStatement(db, id, at)));
  const unmatched = ids.filter((_, i) => !results[i]?.meta.changes);
  const open = await db.prepare(`SELECT id, changeset_id FROM backlog WHERE status='in-changeset' AND changeset_id IN (${ids.map(() => "?").join(",")}) ORDER BY id`)
    .bind(...ids)
    .all<{ id: string; changeset_id: string }>();
  return { unmatched, ideas_still_open: open.results };
}

export function registerProposalRoutes(app: App) {
  // Closed proposals triage hasn't applied or archived yet (?all=1: every record, for the history).
  app.get("/triage/proposals", async (c) => {
    const rows = await all<ProposalRecord & { answers: string | null }>(
      tripData(),
      `SELECT * FROM proposal_outcomes ${c.req.query("all") === "1" ? "" : "WHERE outcome IS NOT NULL AND applied_at IS NULL "}ORDER BY changeset_id ASC`,
    );
    const proposals = rows.map((r) => ({ ...r, answers: r.answers ? (JSON.parse(answersOut(r.answers) as string) as unknown[]) : [] }));
    return c.json({ proposals });
  });

  // Correct one proposal's recorded outcome (the trip owner, through triage-client.ts proposal-outcome). The row as it was
  // goes to change_events first, so the correction itself is on the record. A new outcome is unacked again, so
  // triage applies or archives it; a cleared one is judged again by the next cron.
  app.post("/triage/proposals/:id/outcome", async (c) => {
    const id = targetId.safeParse(c.req.param("id"));
    if (!id.success) return err(c, 400, "Invalid changeset id");
    const [d, bad] = await parse(c, outcomeBody);
    if (bad) return bad;
    const db = tripData();
    const before = await db.prepare("SELECT * FROM proposal_outcomes WHERE changeset_id=?").bind(id.data).first<Row>();
    if (!before) return err(c, 404, "No record for that proposal yet");
    if (before.applied_at && d.outcome !== null) return err(c, 409, "Triage already applied or archived it: fix the repo first, then clear the outcome");
    const at = now();
    await db.batch([
      db.prepare("INSERT INTO change_events (at,user_id,entity,entity_id,action,before) VALUES (?,?,?,?,?,?)").bind(at, "triage", "proposal", id.data, "change", JSON.stringify({ ...before, corrected_to: d.outcome, note: d.note ?? null }).slice(0, 2000)),
      d.outcome === null
        ? db.prepare("UPDATE proposal_outcomes SET outcome=NULL, choice=NULL, closed_at=NULL, recorded_at=NULL, answers=NULL, applied_at=NULL WHERE changeset_id=?").bind(id.data)
        : db.prepare("UPDATE proposal_outcomes SET outcome=?, choice=?, closed_at=COALESCE(closed_at, ?), recorded_at=?, applied_at=NULL WHERE changeset_id=?").bind(d.outcome, d.choice ?? null, at, at, id.data),
    ]);
    await markDirty(db);
    const row = await db.prepare("SELECT * FROM proposal_outcomes WHERE changeset_id=?").bind(id.data).first<Row>();
    return c.json({ ok: true, before, after: row });
  });

  // Triage applied a passed proposal (accepted_on set) or archived an expired one.
  app.post("/triage/proposals/ack", async (c) => {
    const [d, bad] = await parse(c, ackBody);
    if (bad) return bad;
    return c.json({ ok: true, ...(await ackProposalOutcomes(tripData(), d.ids)) });
  });
}
