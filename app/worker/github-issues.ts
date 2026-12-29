/**
 * Kept reports become GitHub issues: the app's feedback (roadmap U.7, `feedback`, worker/feedback.ts) and the routine's reports about
 * the engine (`routine_reports`, worker/agent.ts). Each is stored FIRST in the shared database, then made into an issue (its shape:
 * worker/feedback-issue.ts) with a fine-grained token limited to Issues on one repository (`GITHUB_ISSUES_TOKEN`, `GITHUB_ISSUES_REPO`,
 * docs/hosting/self-hosting.md → "Feedback as GitHub issues"). With no token, or when GitHub fails or is slow, the report stays and the 5-minute tick tries again
 * (`retryIssues`): nothing is lost.
 *
 * One report, one issue (roadmap Q.7, docs/evidence/Q.7/README.md). Delivery is a small state machine kept in the report's row, the
 * same columns in both tables:
 *
 *   waiting    issue_number NULL, no claim: the request's own try, or a tick, may take it (a failed try sets `issue_next_at`).
 *   claimed    `claim_owner` + `claim_until`: ONE conditional UPDATE took it, so the immediate send and a retry, or two retries, cannot both
 *              hold it. Every later write of this attempt is `WHERE id=? AND claim_owner=?`. A claim is a minute and an attempt lasts at
 *              most about half of that (a look of up to three pages and one create, 8 s each), so a live attempt never loses its claim.
 *   uncertain  `attempt_at` set and no number: a create was begun and ended without a clear answer (timeout, 5xx, a Worker that stopped,
 *              a 201 with no number). The issue may exist. Before another create, GitHub's issues are LISTED for the report's marker (the
 *              hidden line `<!-- trip-engine-<source>:<id> -->` in the body); one found is adopted. A new issue is made only when the
 *              listing succeeded in full and found none, and the last attempt is at least RECREATE_AFTER_MS old.
 *   delivered  `issue_number` set (by the attempt that created it, or by adoption). Nothing touches the row again.
 *
 * A refusal GitHub answered in the 4xx range means nothing was made, and the report goes back to waiting (the earlier uncertainty, if
 * any, is kept). The look uses the issues LIST filtered by the source's label (`from-app`, `from-routine`) and the report's time, not the
 * search API (eventually consistent, tightly rate limited). Residual window, which no design on this API closes: GitHub's list lagging
 * behind a create by more than RECREATE_AFTER_MS, or someone removing the label or the marker from the issue, would let a second issue be made.
 *
 * The log line (`feedback.delivery`) carries the source and the outcome only: never the text, the report's id or a person. All of
 * GitHub's calls go through `log.outbound`, with a timeout.
 */
import { FeedbackContextSchema, type FeedbackKind } from "../src/shared/feedback";
import type { LogFields } from "../src/shared/log-events";
import type { RoutineReportKind } from "../src/shared/routine-report";
import type { Env } from "./env";
import { RELEASE_VERSION } from "../src/shared/release";
import { upstreamRepo } from "./upstream";
import { type Issue, issueFor, type IssueSource, type UpstreamLink, markerFor, routineIssueFor } from "./feedback-issue";
import { log } from "./log";

const GITHUB_HOST = "api.github.com";
const GITHUB_TIMEOUT_MS = 8_000;
/** How many waiting reports one tick tries, of both sources together (the tick's D1 queries are counted: worker/d1-budget.ts). */
const RETRIES_PER_TICK = 3;
/** A claim: longer than the longest attempt (LIST_PAGES looks and one create, each GITHUB_TIMEOUT_MS), so a live attempt never loses it. */
const CLAIM_MS = 60_000;
/** An uncertain attempt must be this old before a new issue is made, whatever the claim says: GitHub has long finished a request it was sent. */
const RECREATE_AFTER_MS = 120_000;
const LIST_PAGES = 3;
const LIST_PER_PAGE = 100;

/** The delivery columns both tables have. */
type Delivery = { id: string; created_at: string; issue_tries: number; attempt_at: string | null };
type FeedbackRow = Delivery & { account_id: string; kind: FeedbackKind; text: string; expected: string | null; context: string };
type RoutineRow = Delivery & { run_id: string; trip_id: string; kind: RoutineReportKind; title: string; body: string };

/**
 * Each source: its table (a constant, never input), the label its issues carry (the look filters on it) and how a row becomes its issue
 * (null: the row cannot be made into one, which counts as a refusal).
 */
const SOURCES = {
  feedback: {
    table: "feedback",
    columns: "id, account_id, kind, text, expected, context, created_at, issue_tries, attempt_at",
    label: "from-app",
    issue: (row: FeedbackRow, upstream?: UpstreamLink): Issue | null => {
      const parsed = FeedbackContextSchema.safeParse(JSON.parse(row.context));
      return parsed.success ? issueFor({ id: row.id, accountId: row.account_id, kind: row.kind, text: row.text, expected: row.expected, context: parsed.data }, upstream) : null;
    },
  },
  routine: {
    table: "routine_reports",
    columns: "id, run_id, trip_id, kind, title, body, created_at, issue_tries, attempt_at",
    label: "from-routine",
    issue: (row: RoutineRow): Issue | null => routineIssueFor({ id: row.id, runId: row.run_id, tripId: row.trip_id, kind: row.kind, title: row.title, body: row.body }),
  },
} as const;

/** Where the issues go and the token that may create them; null while either is not set (the reports then wait). */
export function github(env: Pick<Env, "GITHUB_ISSUES_TOKEN" | "GITHUB_ISSUES_REPO">): { token: string; repo: string } | null {
  const token = env.GITHUB_ISSUES_TOKEN?.trim();
  const repo = env.GITHUB_ISSUES_REPO?.trim();
  return token && repo && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) ? { token, repo } : null;
}

type Gh = NonNullable<ReturnType<typeof github>>;
const headers = (gh: Gh) => ({ authorization: `Bearer ${gh.token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "travelisto-feedback" });
const iso = (ms: number) => new Date(ms).toISOString();

/**
 * Look for the issue an earlier attempt of this report made: the repository's issues with the source's label since the report was kept,
 * matched on the report's marker. A number: found. null: the whole listing was read and there is none. "unknown": the listing failed or
 * was longer than we read, so nothing may be concluded and no new issue may be made.
 */
async function findIssue(gh: Gh, source: IssueSource, row: Delivery): Promise<number | null | "unknown"> {
  const marker = markerFor(row.id, source);
  try {
    for (let page = 1; page <= LIST_PAGES; page++) {
      const since = encodeURIComponent(iso(Date.parse(row.created_at) - 60_000));
      const res = await log.outbound(
        GITHUB_HOST,
        () =>
          fetch(`https://${GITHUB_HOST}/repos/${gh.repo}/issues?labels=${SOURCES[source].label}&state=all&since=${since}&sort=created&direction=asc&per_page=${LIST_PER_PAGE}&page=${page}`, {
            method: "GET",
            headers: headers(gh),
            signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
          }),
        { target: "github" },
      );
      if (res.status !== 200) return "unknown";
      const list = (await res.json().catch(() => null)) as { number?: unknown; body?: unknown; pull_request?: unknown }[] | null;
      if (!Array.isArray(list)) return "unknown";
      const hit = list.find((i) => !i.pull_request && typeof i.body === "string" && i.body.includes(marker) && typeof i.number === "number" && Number.isInteger(i.number));
      if (hit) return hit.number as number;
      if (list.length < LIST_PER_PAGE) return null;
    }
    return "unknown";
  } catch {
    return "unknown"; // logged by log.outbound
  }
}

/** The create request: its number; "refused" when GitHub said no (nothing made); "uncertain" when there is no clear answer (the issue may exist). */
async function createRemote(gh: Gh, issue: Issue | null): Promise<number | "refused" | "uncertain"> {
  if (!issue) return "refused";
  try {
    const res = await log.outbound(
      GITHUB_HOST,
      () =>
        fetch(`https://${GITHUB_HOST}/repos/${gh.repo}/issues`, {
          method: "POST",
          headers: { ...headers(gh), "content-type": "application/json" },
          body: JSON.stringify(issue),
          signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
        }),
      { target: "github" },
    );
    if (res.status === 201) {
      const made = (await res.json().catch(() => null)) as { number?: unknown } | null;
      return typeof made?.number === "number" && Number.isInteger(made.number) ? made.number : "uncertain";
    }
    return res.status >= 400 && res.status < 500 && res.status !== 408 ? "refused" : "uncertain";
  } catch {
    return "uncertain"; // logged by log.outbound; the issue may exist
  }
}

/** The issue a row becomes, by its source. */
function issueOf(source: IssueSource, row: Delivery, upstream?: UpstreamLink): Issue | null {
  try {
    return source === "feedback" ? SOURCES.feedback.issue(row as FeedbackRow, upstream) : SOURCES.routine.issue(row as RoutineRow);
  } catch {
    return null; // a row that cannot be read (its context is not JSON) is never sent
  }
}

/**
 * Give one waiting report its issue: claim it, look for an earlier attempt's issue when one may exist, make the issue only when none can,
 * and record the number. Returns the issue's number, or null when it was not delivered now (not set up, taken by another worker, waiting).
 */
export async function deliverIssue(env: Env, source: IssueSource, id: string, now = Date.now()): Promise<number | null> {
  const gh = github(env);
  if (!gh) return null;
  const { table, columns } = SOURCES[source];
  const outcome = (o: LogFields<"feedback.delivery">["outcome"], reconciled: boolean) => log.info("feedback.delivery", { source, outcome: o, reconciled });
  const owner = crypto.randomUUID();
  const at = iso(now);
  // The claim: one statement, so of any number of workers asking at once exactly one has `claim_owner` = its own.
  const claimed = await env.DB.prepare(
    `UPDATE ${table} SET claim_owner=?1, claim_until=?2 WHERE id=?3 AND issue_number IS NULL AND (claim_until IS NULL OR claim_until<=?4) AND (issue_next_at IS NULL OR issue_next_at<=?4)`,
  )
    .bind(owner, iso(now + CLAIM_MS), id, at)
    .run();
  if (!claimed.meta.changes) return null;
  const row = await env.DB.prepare(`SELECT ${columns} FROM ${table} WHERE id=? AND claim_owner=?`).bind(id, owner).first<Delivery>();
  if (!row) return null;

  /** Let go of the claim; `wait` a number of ms before the next try, `tries` counting it as a failed try, `attempt` the value `attempt_at` keeps. */
  const release = async (wait: number, countTry: boolean, attempt: string | null) => {
    const next = Math.min(6 * 3_600_000, wait);
    await env.DB.prepare(`UPDATE ${table} SET claim_owner=NULL, claim_until=NULL, issue_tries=issue_tries+?1, issue_next_at=?2, attempt_at=?3 WHERE id=?4 AND claim_owner=?5 AND issue_number IS NULL`)
      .bind(countTry ? 1 : 0, iso(now + next), attempt, id, owner)
      .run();
  };
  // 5 minutes, doubling per failed try, up to 6 hours.
  const backoff = 300_000 * 2 ** Math.min(row.issue_tries, 10);
  const finish = async (number: number, how: "created" | "adopted", reconciled: boolean) => {
    const r = await env.DB.prepare(`UPDATE ${table} SET issue_number=?1, issue_next_at=NULL, claim_owner=NULL, claim_until=NULL WHERE id=?2 AND claim_owner=?3 AND issue_number IS NULL`).bind(number, id, owner).run();
    outcome(r.meta.changes ? how : "claim_lost", reconciled);
    return r.meta.changes ? number : null;
  };

  let reconciled = false;
  if (row.attempt_at) {
    // An earlier attempt may have made the issue without our learning of it: look for it before anything is made.
    reconciled = true;
    const found = await findIssue(gh, source, row);
    if (found === "unknown") {
      outcome("look_failed", true);
      await release(backoff, true, row.attempt_at);
      return null;
    }
    if (found !== null) return finish(found, "adopted", true);
    const age = now - Date.parse(row.attempt_at);
    if (age < RECREATE_AFTER_MS) {
      outcome("too_soon", true);
      await release(RECREATE_AFTER_MS - age, false, row.attempt_at); // not a failed try
      return null;
    }
  }
  // From here a create may reach GitHub: record that BEFORE it goes, so a Worker that stops mid-request leaves the trace that makes the next attempt look first.
  const marked = await env.DB.prepare(`UPDATE ${table} SET attempt_at=?1 WHERE id=?2 AND claim_owner=?3 AND issue_number IS NULL`).bind(at, id, owner).run();
  if (!marked.meta.changes) return null;
  const made = await createRemote(gh, issueOf(source, row, { issuesRepo: gh.repo, upstream: upstreamRepo(env), version: RELEASE_VERSION }));
  if (typeof made === "number") return finish(made, "created", reconciled);
  if (made === "refused") {
    outcome("refused", reconciled);
    await release(backoff, true, row.attempt_at); // nothing was made by THIS attempt: the earlier uncertainty, if any, stands
    return null;
  }
  outcome("uncertain", reconciled);
  await release(backoff, true, at);
  return null;
}

/**
 * The tick's step: try again the reports of both sources that have no issue yet and are due, oldest first. One query finds them (the
 * tick's D1 budget), and nothing at all is read while GitHub is not set up.
 */
export async function retryIssues(env: Env, now = Date.now()): Promise<number> {
  if (!github(env)) return 0;
  const due = (table: string) => `FROM ${table} WHERE issue_number IS NULL AND (issue_next_at IS NULL OR issue_next_at<=?1) AND (claim_until IS NULL OR claim_until<=?1)`;
  const { results } = await env.DB.prepare(`SELECT 'feedback' AS source, id, created_at ${due("feedback")} UNION ALL SELECT 'routine' AS source, id, created_at ${due("routine_reports")} ORDER BY created_at LIMIT ?2`)
    .bind(iso(now), RETRIES_PER_TICK)
    .all<{ source: IssueSource; id: string }>();
  let made = 0;
  for (const row of results) if ((await deliverIssue(env, row.source, row.id, now)) !== null) made++;
  return made;
}
