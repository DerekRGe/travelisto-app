/**
 * What the check **Test review** says about a pull request, and when a paid review may run (roadmap V.10).
 * .github/workflows/test-review.yml runs the default branch's copy, never a pull request's:
 *
 *   node app/scripts/test-review-gate.ts decide     set the status; claim a paid review when one is due
 *   node app/scripts/test-review-gate.ts confirm    in the job that holds the key, right before the call: is the claim still good?
 *   node app/scripts/test-review-gate.ts finish     write the answer into the claim's comment and set the status
 *
 * What is believed. Nothing the pull request wrote. The run that woke this names a branch; the pull request is the one open
 * from that branch of that repository into the default branch, and every fact is then asked of GitHub. A request or a waiver
 * is bound only when the run was of the pull request's present head commit.
 *   - A label counts when its newest `labeled` event in the timeline is by an approver (TEST_REVIEW_APPROVERS, the
 *     repository's owner by default), not by who started a run. One event buys at most one review or one waiver. The label
 *     is then taken off, whatever the answer, so that putting it on again is always a new event.
 *   - What was paid for, answered and waived is kept in comments that start with MARKER and were written by github-actions[bot],
 *     which nobody can sign in as. (Someone with write access can edit such a comment, but could as well run a workflow that
 *     sets the status, so they are trusted already.)
 *
 * A review that starts by itself. When TEST_REVIEW_DAILY is above 0, a commit whose newest "Pull request checks" run is green gets a review with no
 * label, on a pull request an approver opened from a branch of this repository (a stranger can do neither, so cannot spend). It is
 * held by TEST_REVIEW_MAX for the pull request and by TEST_REVIEW_DAILY for the repository: every paid review of the UTC day
 * counts, a labelled one too, but a label is never refused for the day's count. Two pull requests can claim the last place at once, so
 * `confirm` counts again, by the order of the claims. Nothing wakes a pull request held by the day's count: re-run its checks.
 *
 * What a crash can cost. The claim is a comment written BEFORE the call and it counts as paid from then on. Only a result
 * file that says no model was called takes it back. So a crash, a cancelled run or a lost result costs one of the
 * TEST_REVIEW_MAX reviews and never buys another; `confirm` refuses a claim made by an earlier attempt of the run.
 *
 * Stale. A review is of what the reviewer read: the changed tests' diff, those tests whole, and the source files they import
 * (test-review-context.ts); for a browser journey, also the app and Worker files the pull request changes, since it imports none of
 * them. Its fingerprint is in the record. A push that leaves the fingerprint alone keeps the result; one that
 * changes it, a merge of `main` that changes one of those files included, makes the review stale. A waiver covers only
 * the commit it was put on: it says "I read this", and nobody has read a later one.
 *
 * Two pull requests from the same commit share one status, as GitHub keeps statuses (and `PR gate`) by commit: what one was reviewed
 * or waived for is the very same tests in the other. Each keeps its own records, and the last run of either sets the status.
 *
 * A label taken off in the seconds between a waiver and its reading starts a new checks run, which looks like a push: the waiver is
 * then refused, and the status says to put it on again.
 *
 * Plain `node` (type stripping) runs this: Node's own modules only.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { gather, type Material } from "./test-review-context.ts";

export const CONTEXT = "Test review";
export const REVIEW_LABEL = "test-review";
export const WAIVER_LABEL = "test-review-waived";
export const BOT = "github-actions[bot]";
export const MARKER = "<!-- test-review:record ";
/** The workflow whose runs show when a commit reached the pull request. */
const CHECKS = "pull-request.yml";

// ---- The records: one comment each.

export type ReviewRecord = {
  kind: "review";
  state: "started" | "passed" | "blocked" | "failed";
  head: string;
  /** The fingerprint of what was reviewed. */
  print: string;
  /** The `labeled` event that asked for it, and who that was. `NO_LABEL` and `ITSELF` when it started by itself. */
  event: number;
  by: string;
  run: number;
  attempt: number;
  paid: boolean;
  findings: number;
  blockers: number;
  family?: string;
  model?: string;
  costUsd?: number | null;
};
const NO_LABEL = 0;
const ITSELF = "the workflow";
export type WaiverRecord = { kind: "waiver"; head: string; event: number; by: string };
export type Stored = { record: ReviewRecord | WaiverRecord; comment: number; url: string };
export type Comment = { id: number; html_url: string; body?: string | null; created_at?: string; user: { login: string; type: string } | null };

export const writeMarker = (record: ReviewRecord | WaiverRecord): string => `${MARKER}${JSON.stringify(record)} -->`;

const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const isId = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

function isRecord(v: unknown): v is ReviewRecord | WaiverRecord {
  const r = v as Partial<Record<string, unknown>> | null;
  if (typeof r !== "object" || r === null || typeof r.head !== "string" || !SHA.test(r.head) || !isId(r.event) || typeof r.by !== "string") return false;
  if (r.kind === "waiver") return true;
  return r.kind === "review" && ["started", "passed", "blocked", "failed"].includes(r.state as string) && typeof r.print === "string" && isId(r.run) && isId(r.attempt) && typeof r.paid === "boolean" && isId(r.findings) && isId(r.blockers);
}

/** This workflow's own records, oldest first. A comment by anyone else is never read, whatever it says. */
export function readRecords(comments: Comment[]): Stored[] {
  return comments
    .filter((c) => c.user?.login === BOT && c.user.type === "Bot" && c.body?.startsWith(MARKER))
    .map((c) => {
      const line = (c.body ?? "").split("\n")[0].trimEnd();
      let record: unknown;
      try {
        record = JSON.parse(line.slice(MARKER.length, line.lastIndexOf(" -->")));
      } catch {
        record = null;
      }
      // Skipping it would forget a paid review.
      if (!isRecord(record)) throw new Error(`comment ${c.id} holds a record that cannot be read; delete the comment if it was edited by hand`);
      return { record, comment: c.id, url: c.html_url };
    })
    .sort((a, b) => a.comment - b.comment);
}

/**
 * The claims' comments of this repository's paid reviews since `since`, in the order they were claimed. A record that cannot be
 * read counts, so a damaged one never makes room; one edited since (`finish` does that) keeps the day it was made.
 */
export function paidSince(comments: Comment[], since: string): number[] {
  return comments
    .filter((c) => (c.created_at ?? since) >= since)
    .filter((c) => {
      try {
        return paidReviews(readRecords([c])) > 0;
      } catch {
        return true;
      }
    })
    .map((c) => c.id)
    .sort((a, b) => a - b);
}

// ---- The decision: facts in, a status and what to do out.

export type Label = { event: number; actor: string; at: string };
export type Facts = {
  provider: string;
  approvers: string[];
  max: number;
  head: string;
  /** The run that woke this was of `head`. */
  current: boolean;
  material: { kind: "not-needed" | "too-large" } | { kind: "ok"; print: string };
  records: Stored[];
  /** The newest `labeled` event of each label that is on now. `event` 0: none was found. */
  review: Label | null;
  waiver: Label | null;
  /** A review may start with no label: an approver opened this from the repository itself. `green`: so are the checks of `head`. `today`: the day's paid reviews, 0 until it is counted. */
  auto: { daily: number; today: number; green: boolean } | null;
  /** When the newest checks run of `head` in this pull request was created. */
  pushedAt: string | null;
};
export type Name = "not-configured" | "misconfigured" | "not-needed" | "too-large" | "waived" | "passed" | "findings" | "waiting" | "stale" | "failed" | "refused" | "reviewing" | "day-full";
export type StatusState = "success" | "pending" | "failure" | "error";
export type Decision = {
  name: Name;
  state: StatusState;
  description: string;
  url?: string;
  removeLabels: string[];
  waive?: Label;
  claim?: Label;
};

const short = (sha: string): string => sha.slice(0, 7);
/** GitHub refuses a status description over 140 characters. */
const clip = (text: string): string => (text.length > 140 ? `${text.slice(0, 137)}...` : text);
const isApprover = (facts: Facts, label: Label): boolean => label.event > 0 && facts.approvers.includes(label.actor.toLowerCase());

export const paidReviews = (records: Stored[]): number => records.filter((r) => r.record.kind === "review" && r.record.paid).length;

export function resultStatus(record: ReviewRecord, used: string): Pick<Decision, "name" | "state" | "description"> {
  if (record.state === "blocked") return { name: "findings", state: "failure", description: clip(`${record.blockers} blocker${record.blockers === 1 ? "" : "s"} at ${short(record.head)}: fix and ask again (${used} used), or an approver waives.`) };
  if (record.state === "passed") return { name: "passed", state: "success", description: clip(`Reviewed at ${short(record.head)}: ${record.findings ? `${record.findings} finding${record.findings === 1 ? "" : "s"}, none a blocker` : "no findings"}.`) };
  return { name: "failed", state: "failure", description: clip(`The review of ${short(record.head)} gave no answer (${used} paid reviews used). Put ${REVIEW_LABEL} on again, or waive.`) };
}

const BY_ITSELF = "A review starts by itself once the checks are green.";
const waivedStatus = (head: string, by: string): Pick<Decision, "name" | "state" | "description"> => ({ name: "waived", state: "success", description: clip(`Waived at ${short(head)} by ${by}.`) });

export function decide(facts: Facts): Decision {
  const { records, head, max, review, waiver } = facts;
  const on = [...(review ? [REVIEW_LABEL] : []), ...(waiver ? [WAIVER_LABEL] : [])];
  const answer = (name: Name, state: StatusState, description: string, more: Partial<Decision> = {}): Decision => ({ name, state, description: clip(description), removeLabels: on, ...more });

  if (facts.provider === "off") return answer("not-configured", "success", "Not configured: this repository has no test review (TEST_REVIEW_PROVIDER).");
  if (facts.provider !== "gemini" && facts.provider !== "copilot") return answer("misconfigured", "failure", "TEST_REVIEW_PROVIDER must be off, copilot or gemini.");
  if (facts.material.kind === "not-needed") return answer("not-needed", "success", "Not needed: no test changed.");

  const consumed = (label: Label) => records.some((r) => r.record.event === label.event);
  const waived = records.find((r) => r.record.kind === "waiver" && r.record.head === head);
  if (waived) return answer("waived", "success", `Waived at ${short(head)} by ${waived.record.by}.`, { url: waived.url });

  // Said in place of a status that is not a pass, so whoever put a label on sees why it did nothing.
  let note = "";
  // A label that waits for this commit's own run stays on.
  let keep: string[] = [];
  const later = (label: string) => `${label} is on: it counts once this commit's own checks have run.`;
  if (waiver && !consumed(waiver)) {
    if (!isApprover(facts, waiver)) note = `${WAIVER_LABEL} counts only when an approver puts it on.`;
    else if (!facts.current) {
      keep = [WAIVER_LABEL];
      note = later(WAIVER_LABEL);
    }
    // Later than the push that brought this commit, or it was put on another one.
    else if (facts.pushedAt === null || Date.parse(waiver.at) <= Date.parse(facts.pushedAt)) note = `The waiver was put on before this commit arrived. Read it, then put ${WAIVER_LABEL} on again.`;
    else return answer("waived", "success", `Waived at ${short(head)} by ${waiver.actor}.`, { waive: waiver });
  }
  const held = (d: Decision): Decision => ({ ...d, description: note && d.state !== "success" ? clip(note) : d.description, removeLabels: d.removeLabels.filter((l) => !keep.includes(l)) });

  if (facts.material.kind !== "ok") return held(answer("too-large", "failure", `Too large to review: review by hand, then an approver puts ${WAIVER_LABEL} on.`));

  const { print } = facts.material;
  const reviews = records.filter((r): r is Stored & { record: ReviewRecord } => r.record.kind === "review");
  const paid = paidReviews(records);
  const used = `${paid} of ${max}`;
  const answered = reviews.filter((r) => r.record.state === "passed" || r.record.state === "blocked");
  const same = answered.filter((r) => r.record.print === print).at(-1);
  if (same) {
    const result = resultStatus(same.record, used);
    return held(answer(result.name, result.state, result.description, { url: same.url }));
  }

  if (review && !consumed(review)) {
    if (!isApprover(facts, review)) note ||= `${REVIEW_LABEL} counts only when an approver puts it on.`;
    else if (paid < max) {
      if (facts.current) return held({ ...answer("reviewing", "pending", `Reviewing ${short(head)} now (paid review ${paid + 1} of ${max}).`), claim: review });
      keep = [...keep, REVIEW_LABEL];
      note ||= later(REVIEW_LABEL);
    }
  }
  const last = reviews.at(-1);
  if (paid >= max) return held(answer("refused", "failure", `${used} paid reviews used, so no more run. Only ${WAIVER_LABEL}, put on by an approver, clears this.`, { url: last?.url }));
  if (facts.auto?.green) {
    const { daily, today } = facts.auto;
    if (today < daily) return { ...answer("reviewing", "pending", `Reviewing ${short(head)} now (paid review ${paid + 1} of ${max}; ${today + 1} of ${daily} today).`), claim: { event: NO_LABEL, actor: ITSELF, at: "" } };
    return held(answer("day-full", "pending", `${today} of ${daily} paid reviews used today. Re-run this commit's checks after 00:00 UTC, or an approver puts ${REVIEW_LABEL} on.`));
  }
  // Runs of one pull request take turns (the workflow's concurrency group), so a claim still open here has no run behind it.
  if (last && last.record.print === print) return held(answer("failed", "failure", resultStatus(last.record, used).description, { url: last.url }));
  if (answered.length) return held(answer("stale", "pending", `Stale: tests, or code they test, changed since ${short(answered[answered.length - 1].record.head)}. ${facts.auto ? BY_ITSELF : `An approver puts ${REVIEW_LABEL} on again.`}`, { url: answered[answered.length - 1].url }));
  if (facts.auto) return held(answer("waiting", "pending", `Waiting: tests changed. ${BY_ITSELF}`));
  return held(answer("waiting", "pending", `Waiting for the maintainer: tests changed. An approver starts the review with ${REVIEW_LABEL}.`));
}

// ---- The settings.

export const readProvider = (env: NodeJS.ProcessEnv): string => env.TEST_REVIEW_PROVIDER?.trim() || "off";
/** Anything but a plain number is the default, never "no limit". */
export const readMax = (env: NodeJS.ProcessEnv): number => (/^\d{1,2}$/.test(env.TEST_REVIEW_MAX?.trim() ?? "") ? Number(env.TEST_REVIEW_MAX) : 2);
/** Reviews a day that may start by themselves. Unset, or anything but a plain number, is none. */
export const readDaily = (env: NodeJS.ProcessEnv): number => (/^\d{1,3}$/.test(env.TEST_REVIEW_DAILY?.trim() ?? "") ? Number(env.TEST_REVIEW_DAILY) : 0);
/** Logins, apart by commas or spaces. An organisation is nobody's login, so a repository of one must name people. */
export function readApprovers(env: NodeJS.ProcessEnv, owner: string): string[] {
  const named = (env.TEST_REVIEW_APPROVERS ?? "").split(/[\s,]+/).map((l) => l.replace(/^@/, "").toLowerCase()).filter(Boolean);
  return named.length ? named : [owner.toLowerCase()];
}

export const fingerprint = (material: Material): Facts["material"] =>
  material.kind === "ok" ? { kind: "ok", print: createHash("sha256").update(JSON.stringify([material.blocks, material.reaches, ...(material.leftOut.length ? [material.leftOut] : [])])).digest("hex").slice(0, 32) } : { kind: material.kind };

// ---- GitHub and git.

export type Api = (method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown) => Promise<unknown>;
export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, what: string) {
    super(`GitHub answered ${status} to ${what}`);
    this.status = status;
  }
}
/** What is asked of the checkout. */
export type Git = { base(): string; fetch(sha: string): void; gather(base: string, head: string): Material; messages(base: string, head: string): string[] };

export type Event = {
  repository: { id: number; full_name: string; default_branch: string; owner: { login: string } };
  workflow_run: { event: string; head_sha: string; head_branch: string | null; head_repository: { id: number; full_name: string; owner: { login: string } } | null };
};
type Pull = { number: number; state: string; user: { login: string } | null; body: string | null; head: { sha: string; ref: string; repo: { id: number } | null }; base: { ref: string }; labels: { name: string }[] };
type TimelineEvent = { event?: string; id?: number; created_at?: string; actor?: { login: string } | null; label?: { name: string } };
type Run = { created_at: string; conclusion: string | null; head_sha: string; head_branch: string | null; head_repository: { id: number } | null };

export type Context = { api: Api; git: Git; env: NodeJS.ProcessEnv; log: (line: string) => void };

/** Every page. A list too long to read to its end is an error: what is missing could be a paid review. */
async function all<T>(api: Api, url: string): Promise<T[]> {
  const out: T[] = [];
  for (let page = 1; page <= 100; page++) {
    const items = (await api("GET", `${url}${url.includes("?") ? "&" : "?"}per_page=100&page=${page}`)) as T[];
    out.push(...items);
    if (items.length < 100) return out;
  }
  throw new Error("a list on this pull request is too long to read");
}

/** The first moment of a time's UTC day. */
const dayStart = (at: string): string => `${at.slice(0, 10)}T00:00:00Z`;
/** `since` is by the last edit, so an older comment edited today comes too: paidSince looks at when each was made. */
const paidOnDayOf = async (api: Api, repo: string, at: string): Promise<number[]> => paidSince(await all<Comment>(api, `repos/${repo}/issues/comments?since=${dayStart(at)}`), dayStart(at));

const setStatus = (api: Api, repo: string, sha: string, d: Pick<Decision, "state" | "description">, url: string) =>
  api("POST", `repos/${repo}/statuses/${sha}`, { state: d.state, context: CONTEXT, description: clip(d.description), target_url: url });

async function newestLabel(events: TimelineEvent[], name: string): Promise<Label> {
  const newest = events.filter((e) => e.event === "labeled" && e.label?.name === name && isId(e.id)).sort((a, b) => Date.parse(a.created_at ?? "") - Date.parse(b.created_at ?? "") || (a.id ?? 0) - (b.id ?? 0)).at(-1);
  return { event: newest?.id ?? 0, actor: newest?.actor?.login ?? "", at: newest?.created_at ?? "" };
}

const runUrl = (env: NodeJS.ProcessEnv, repo: string): string => `${env.GITHUB_SERVER_URL ?? "https://github.com"}/${repo}/actions/runs/${env.GITHUB_RUN_ID}`;

const startedBy = (record: ReviewRecord): string => (record.event === NO_LABEL ? "started by itself after green checks" : `asked for by ${record.by}`);

export type Claimed = { pull: number; claim: number; base: string; head: string };

/** Sets the status. Returns the claim when a paid review is to run. */
export async function decideRun({ api, git, env, log }: Context, event: Event): Promise<Claimed | null> {
  const run = event.workflow_run;
  const repo = event.repository.full_name;
  const from = run.head_repository;
  if (run.event !== "pull_request" || !from || !run.head_branch) {
    log("The run was not of a pull request whose branch still exists: nothing to do.");
    return null;
  }
  // `workflow_run.pull_requests` is empty for a fork. A repository, a branch and a base name at most one open pull request.
  const query = new URLSearchParams({ state: "open", base: event.repository.default_branch, head: `${from.owner.login}:${run.head_branch}` });
  const pull = (await all<Pull>(api, `repos/${repo}/pulls?${query}`)).find((p) => p.head.repo?.id === from.id && p.head.ref === run.head_branch && p.base.ref === event.repository.default_branch);
  if (!pull || !SHA.test(pull.head.sha)) {
    log("No open pull request into the default branch comes from that branch: nothing to do.");
    return null;
  }
  const head = pull.head.sha;
  const issue = `repos/${repo}/issues/${pull.number}`;
  try {
    const provider = readProvider(env);
    const max = readMax(env);
    const isOn = (name: string) => pull.labels.some((l) => l.name === name);
    const facts: Facts = { provider, max, approvers: readApprovers(env, event.repository.owner.login), head, current: run.head_sha === head, material: { kind: "not-needed" }, records: [], review: null, waiver: null, auto: null, pushedAt: null };
    let base = "";
    const events = isOn(REVIEW_LABEL) || isOn(WAIVER_LABEL) ? await all<TimelineEvent>(api, `${issue}/timeline`) : [];
    if (isOn(REVIEW_LABEL)) facts.review = await newestLabel(events, REVIEW_LABEL);
    if (isOn(WAIVER_LABEL)) facts.waiver = await newestLabel(events, WAIVER_LABEL);
    if (provider !== "off") {
      base = git.base();
      git.fetch(head);
      facts.material = fingerprint(git.gather(base, head));
      facts.records = readRecords(await all<Comment>(api, `${issue}/comments`));
      const daily = readDaily(env);
      const checksRuns = async (): Promise<Run[]> => {
        const { workflow_runs: runs } = (await api("GET", `repos/${repo}/actions/workflows/${CHECKS}/runs?event=pull_request&head_sha=${head}&per_page=100`)) as { workflow_runs: Run[] };
        return runs.filter((r) => r.head_sha === head && r.head_branch === run.head_branch && r.head_repository?.id === from.id).sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
      };
      // Asked of GitHub, not of the run that woke this: a waiting run is replaced by a later one (the concurrency group), which may be a label's.
      if (daily > 0 && from.id === event.repository.id && facts.approvers.includes(pull.user?.login.toLowerCase() ?? "")) facts.auto = { daily, green: (await checksRuns()).at(-1)?.conclusion === "success", today: 0 };
      if (facts.waiver) {
        facts.pushedAt = (await checksRuns()).at(-1)?.created_at ?? null;
      }
    }
    let decision = decide(facts);
    // The day is counted only when a review would start by itself, so a failed count holds up nothing else.
    if (facts.auto && decision.claim?.event === NO_LABEL) {
      facts.auto.today = (await paidOnDayOf(api, repo, new Date().toISOString())).length;
      decision = decide(facts);
    }
    let url = decision.url ?? runUrl(env, repo);
    let claimed: Claimed | null = null;
    if (decision.waive) {
      const record: WaiverRecord = { kind: "waiver", head, event: decision.waive.event, by: decision.waive.actor };
      const made = (await api("POST", `${issue}/comments`, { body: `${writeMarker(record)}\n## Test review: waived\n\nWaived by ${record.by} for commit ${short(head)}. A later commit needs a review or a new waiver.` })) as Comment;
      url = made.html_url;
    }
    if (decision.claim && facts.material.kind === "ok") {
      const record: ReviewRecord = { kind: "review", state: "started", head, print: facts.material.print, event: decision.claim.event, by: decision.claim.actor, run: Number(env.GITHUB_RUN_ID), attempt: Number(env.GITHUB_RUN_ATTEMPT), paid: true, findings: 0, blockers: 0 };
      if (!isRecord(record)) throw new Error("GITHUB_RUN_ID and GITHUB_RUN_ATTEMPT must be set");
      const body = `${writeMarker(record)}\n## Test review: reading\n\nCommit ${short(head)}, ${startedBy(record)}: paid review ${paidReviews(facts.records) + 1} of ${max}. The answer replaces this text. If [its run](${runUrl(env, repo)}) has ended and this is still here, it stopped without an answer, and it still counts as paid.`;
      const made = (await api("POST", `${issue}/comments`, { body })) as Comment;
      claimed = { pull: pull.number, claim: made.id, base, head };
      url = made.html_url;
    }
    await setStatus(api, repo, head, decision, url);
    for (const name of decision.removeLabels) {
      // The event is used up either way, so a label that stays on buys nothing.
      await api("DELETE", `${issue}/labels/${name}`).catch((error: Error) => log(`The label ${name} could not be taken off: ${error.message}`));
    }
    log(`Pull request ${pull.number} at ${short(head)}: ${decision.name}. ${decision.description}`);
    return claimed;
  } catch (error) {
    await setStatus(api, repo, head, { state: "error", description: "The test review check could not be worked out. Re-run its job (Actions, Test review)." }, runUrl(env, repo)).catch(() => {});
    throw error;
  }
}

const REPO = /^[\w.-]+\/[\w.-]+$/;
export type Job = { repo: string; pull: number; claim: number; run: number; attempt: number };
export function readJob(env: NodeJS.ProcessEnv): Job {
  const id = (name: string): number => {
    if (!/^\d{1,15}$/.test(env[name] ?? "")) throw new Error(`${name} must be a number`);
    return Number(env[name]);
  };
  if (!REPO.test(env.GITHUB_REPOSITORY ?? "")) throw new Error("GITHUB_REPOSITORY must be set");
  return { repo: env.GITHUB_REPOSITORY as string, pull: id("PULL"), claim: id("CLAIM"), run: id("GITHUB_RUN_ID"), attempt: id("GITHUB_RUN_ATTEMPT") };
}

const claimOf = (records: Stored[], claim: number): Stored & { record: ReviewRecord } => {
  const found = records.find((r) => r.comment === claim);
  if (found?.record.kind !== "review") throw new Error("the claim's comment is gone");
  return found as Stored & { record: ReviewRecord };
};

export type Confirmed = { go: true; author: { body: string; commits: string[] } } | { go: false; /** Nothing was called, and the claim is given back. Without it the claim stays paid. */ unpaid?: string };

/** Reads only. `base` is the commit `decide` compared with. */
export async function confirmClaim({ api, git, env }: Context, base: string): Promise<Confirmed> {
  const job = readJob(env);
  const comments = await all<Comment>(api, `repos/${job.repo}/issues/${job.pull}/comments`);
  const records = readRecords(comments);
  const { record } = claimOf(records, job.claim);
  // A re-run of this job alone: the first attempt may have called the model already.
  if (record.state !== "started" || record.run !== job.run || record.attempt !== job.attempt) return { go: false };
  if (paidReviews(records) > readMax(env) || (record.event !== NO_LABEL && records.some((r) => r.comment !== job.claim && r.record.event === record.event))) return { go: false, unpaid: "another review was claimed at the same time" };
  if (record.event === NO_LABEL) {
    // The day it was claimed on, so two that claim before midnight are still counted together after it.
    const claimedAt = comments.find((c) => c.id === job.claim)?.created_at ?? new Date().toISOString();
    const before = (await paidOnDayOf(api, job.repo, claimedAt)).filter((id) => id < job.claim).length;
    if (before >= readDaily(env)) return { go: false, unpaid: "the day's paid reviews were used by another pull request; re-run this one's checks after 00:00 UTC" };
  }
  const pull = (await api("GET", `repos/${job.repo}/pulls/${job.pull}`)) as Pull;
  if (pull.state !== "open" || pull.head.sha !== record.head) return { go: false, unpaid: "the pull request was closed or pushed to before the review began" };
  git.fetch(record.head);
  const now = fingerprint(git.gather(base, record.head));
  if (now.kind !== "ok" || now.print !== record.print) return { go: false, unpaid: "what there is to review changed before the review began" };
  return { go: true, author: { body: pull.body ?? "", commits: git.messages(base, record.head) } };
}

/** The file test-review.ts writes (`--out`), or `unpaidResult`. */
export type Result = { status: string; message: string; findings: { severity: string }[]; pick?: { family?: string; model?: string }; costUsd?: number | null; comment: string };
export const unpaidResult = (why: string): Result => ({ status: "failed", message: why, findings: [], costUsd: null, comment: `## Test review: no model was called\n\n${why}. It does not count as a paid review.` });

function parseResult(text: string | null): Result | null {
  try {
    const r = JSON.parse(text ?? "") as Partial<Result> | null;
    return r && typeof r.status === "string" && typeof r.message === "string" && typeof r.comment === "string" && Array.isArray(r.findings) ? (r as Result) : null;
  } catch {
    return null;
  }
}

/** The review's own text is already made safe (test-review-core.ts, sanitize); this holds even if that were not so. GitHub takes 65,536 characters. */
export function postable(text: string, max = 60_000): string {
  const safe = text.replace(/</g, "&lt;").replace(/@+(?=[\p{L}\p{N}_-])/gu, "");
  return safe.length <= max ? safe : `${safe.slice(0, safe.lastIndexOf("\n", max))}\n\n(The rest is cut: too long for a comment. The run's log has it.)`;
}

const word = (v: unknown): string => (typeof v === "string" && /^[\w.:-]{1,80}$/.test(v) ? v : "unknown");

/** Writes the answer into the claim. `text` is the result file, or null when there is none: the call may have been made, so it stays paid. */
export async function finishRun({ api, env, log }: Context, text: string | null): Promise<void> {
  const job = readJob(env);
  const records = readRecords(await all<Comment>(api, `repos/${job.repo}/issues/${job.pull}/comments`));
  const claim = claimOf(records, job.claim);
  if (claim.record.run !== job.run) throw new Error("the claim is another run's");
  const max = readMax(env);
  let record = claim.record;
  if (record.state === "started") {
    const result = parseResult(text);
    const blockers = result?.findings.filter((f) => f.severity === "blocker").length ?? 0;
    const state = result?.status === "passed" || result?.status === "findings" ? (blockers ? "blocked" : "passed") : "failed";
    record = {
      ...record,
      state,
      findings: result?.findings.length ?? 0,
      blockers,
      // test-review.ts names a model only when it called one.
      paid: result === null || result.pick !== undefined,
      ...(result?.pick ? { family: word(result.pick.family), model: word(result.pick.model), costUsd: typeof result.costUsd === "number" ? result.costUsd : null } : {}),
    };
    const paid = paidReviews(records.map((r) => (r.comment === job.claim ? { ...r, record } : r)));
    const body = [
      writeMarker(record),
      result ? postable(result.comment) : `## Test review: stopped without an answer\n\nThe model may have been called, so it counts as paid. See [its run](${runUrl(env, job.repo)}).`,
      "",
      `Commit ${record.head}, ${startedBy(record)}. Paid reviews used: ${paid} of ${max}.`,
      ...(state === "blocked" ? [`A \`blocker\` holds the merge. ${paid >= max ? "No paid review is left. Fix it, then" : record.event === NO_LABEL ? "Fix it and push: the next review starts by itself. Or" : `Fix it and ask again with \`${REVIEW_LABEL}\`, or`} an approver puts \`${WAIVER_LABEL}\` on.`] : []),
    ].join("\n");
    await api("PATCH", `repos/${job.repo}/issues/comments/${job.claim}`, { body });
    records.splice(0, records.length, ...records.map((r) => (r.comment === job.claim ? { ...r, record } : r)));
  }
  // A retry of this job may come after a waiver or a later review of the same commit: what holds now is said, not this claim's own end.
  const waived = records.find((r) => r.record.kind === "waiver" && r.record.head === record.head);
  const newest = records.filter((r): r is Stored & { record: ReviewRecord } => r.record.kind === "review" && r.record.head === record.head && r.record.state !== "started").at(-1);
  const status = waived ? waivedStatus(record.head, waived.record.by) : resultStatus(newest?.record ?? record, `${paidReviews(records)} of ${max}`);
  await setStatus(api, job.repo, record.head, status, waived?.url ?? newest?.url ?? claim.url);
  log(`${status.name}: ${status.description}`);
}

// ---- The command line.

export function githubApi(token: string, base = "https://api.github.com", fetcher: typeof fetch = fetch): Api {
  return async (method, url, body) => {
    const response = await fetcher(`${base}/${url}`, {
      method,
      headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "x-github-api-version": "2022-11-28", "user-agent": "test-review-gate" },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new ApiError(response.status, `${method} ${url.split("?")[0]}`);
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  };
}

/** The checkout this script is in: the default branch's. The head is fetched as objects; nothing of it is ever checked out. */
export function gitAt(repo: string): Git {
  const git = (...args: string[]): string => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  return {
    base: () => git("rev-parse", "--verify", "HEAD^{commit}").trim(),
    fetch(sha) {
      if (!SHA.test(sha)) throw new Error("not a full commit id");
      git("fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", "origin", sha);
    },
    gather: (base, head) => gather(repo, base, head),
    messages(base, head) {
      if (!SHA.test(base) || !SHA.test(head)) throw new Error("not a full commit id");
      return git("log", "--format=%B%x00", `${base}..${head}`).split("\0").map((m) => m.trim()).filter(Boolean);
    },
  };
}

/** Lets git read a private repository without the token ever being written to its configuration or an argument. */
export const gitAuth = (token: string, server = "https://github.com"): Record<string, string> => ({
  GIT_TERMINAL_PROMPT: "0",
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: `http.${server}/.extraheader`,
  GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
});

const readOrNull = (file: string): string | null => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

async function main(command: string | undefined, env: NodeJS.ProcessEnv): Promise<void> {
  const need = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`${name} is not set: .github/workflows/test-review.yml runs this`);
    return value;
  };
  if (!["decide", "confirm", "finish"].includes(command ?? "")) throw new Error("usage: test-review-gate decide | confirm | finish");
  const token = need("GH_TOKEN");
  const context: Context = { api: githubApi(token, env.GITHUB_API_URL), git: gitAt(path.join(import.meta.dirname, "..", "..")), env, log: (line) => console.log(line) };
  const output = (values: Record<string, string | number | boolean>) => appendFileSync(need("GITHUB_OUTPUT"), Object.entries(values).map(([k, v]) => `${k}=${v}\n`).join(""));
  // test-review-context.ts runs git with this process's environment.
  if (command !== "finish") Object.assign(process.env, gitAuth(token, env.GITHUB_SERVER_URL));

  if (command === "decide") {
    const claimed = await decideRun(context, JSON.parse(readFileSync(need("GITHUB_EVENT_PATH"), "utf8")) as Event);
    output(claimed ? { review: true, ...claimed } : { review: false });
  } else if (command === "confirm") {
    const confirmed = await confirmClaim(context, need("BASE"));
    if (confirmed.go) {
      writeFileSync(need("AUTHOR"), JSON.stringify(confirmed.author));
      // The call's step deletes this just before it calls.
      writeFileSync(need("RESULT"), JSON.stringify(unpaidResult("the review stopped before the call; its run says why (a missing key, or the Copilot CLI's download)")));
    } else if (confirmed.unpaid) writeFileSync(need("RESULT"), JSON.stringify(unpaidResult(confirmed.unpaid)));
    output({ go: confirmed.go });
    console.log(confirmed.go ? "The claim holds." : `No call: ${confirmed.unpaid ?? "this claim was already used by an earlier attempt"}.`);
  } else await finishRun(context, readOrNull(need("RESULT")));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv[2], process.env).catch((error: Error & { stderr?: string }) => {
    // Our own words, or git's exit; never the pull request's text.
    console.error(`test-review-gate: ${error.message.split("\n")[0].slice(0, 300)}`);
    process.exitCode = 1;
  });
}
