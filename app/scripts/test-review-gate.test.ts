/**
 * The test review's states and spending rules (roadmap V.10), against a stand-in GitHub and real throwaway git
 * repositories. No model and no network: `call` below stands for the job that holds the key, and counts what it spends.
 */
// @vitest-environment node
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type Api, BOT, type Claimed, type Comment, confirmClaim, type Context, CONTEXT, decideRun, type Event, finishRun, gitAt, githubApi, MARKER, postable, readApprovers, readMax, readRecords, type Result, REVIEW_LABEL, unpaidResult, WAIVER_LABEL, writeMarker,
} from "./test-review-gate";

// Each test makes real git commits, several of them: about 4 s on a busy machine, against the 5 s a test gets.
vi.setConfig({ testTimeout: 30_000 });

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const REPO = "owner/app";
const FORK = { id: 2, full_name: "stranger/app", owner: { login: "stranger" } };
const OWN = { id: 1, full_name: REPO, owner: { login: "owner" } };
const SUM = "app/src/lib/sum.ts";
const TEST = "app/src/lib/sum.test.ts";

/** A repository with a `main` and one pull request branch, and a GitHub that knows only what GitHub would. */
class Hub {
  repo = mkdtempSync(path.join(tmpdir(), "test-review-gate-"));
  clock = Date.parse("2027-01-01T00:00:00Z");
  nextId = 100;
  source = OWN;
  opener = "owner";
  /** How the checks of each push end. */
  conclusion: string | null = "success";
  branch = "topic";
  labels: string[] = [];
  open = true;
  body = "";
  comments: Comment[] = [];
  /** Comments on other pull requests of the repository. */
  elsewhere: Comment[] = [];
  timeline: { event: string; id: number; created_at: string; actor: { login: string }; label: { name: string } }[] = [];
  checks: { created_at: string; conclusion: string | null; head_sha: string; head_branch: string; head_repository: { id: number } }[] = [];
  statuses: { sha: string; state: string; context: string; description: string; target_url: string }[] = [];
  paidCalls: string[] = [];
  /** Paths that answer 500. */
  broken: RegExp | null = null;
  env: NodeJS.ProcessEnv = { TEST_REVIEW_PROVIDER: "gemini", GITHUB_REPOSITORY: REPO, GITHUB_RUN_ID: "1", GITHUB_RUN_ATTEMPT: "1" };

  constructor() {
    made.push(this.repo);
    this.git("init", "-q", "-b", "main");
    this.commit({ [SUM]: "export const add = (a: number, b: number) => a + b;\n", "docs/a.md": "a\n" });
    this.git("checkout", "-q", "-b", "topic");
  }
  git(...args: string[]): string {
    return execFileSync("git", ["-C", this.repo, "-c", "user.name=t", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8" }).trim();
  }
  commit(files: Record<string, string>): void {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(this.repo, file)), { recursive: true });
      writeFileSync(path.join(this.repo, file), text);
    }
    this.git("add", "-A");
    this.git("commit", "-q", "--allow-empty", "-m", "a change\n\nCo-Authored-By: Claude <noreply@anthropic.com>");
  }
  get head(): string {
    return this.git("rev-parse", "topic");
  }
  now(): string {
    this.clock += 60_000;
    return new Date(this.clock).toISOString();
  }

  api: Api = async (method, url, body) => {
    const [route, query = ""] = url.split("?");
    if (this.broken?.test(`${method} ${route}`)) throw new Error("GitHub answered 500");
    const issue = `repos/${REPO}/issues/7`;
    const at = Number(new URLSearchParams(query).get("page") ?? 1);
    const page = <T>(items: T[]): T[] => items.slice((at - 1) * 100, at * 100);
    const pull = { number: 7, state: this.open ? "open" : "closed", user: { login: this.opener }, body: this.body, head: { sha: this.head, ref: this.branch, repo: { id: this.source.id } }, base: { ref: "main" }, labels: this.labels.map((name) => ({ name })) };
    if (method === "GET") {
      if (route === `repos/${REPO}/pulls`) {
        const q = new URLSearchParams(query);
        return this.open && q.get("base") === "main" && q.get("head") === `${this.source.owner.login}:${this.branch}` ? [pull] : [];
      }
      if (route === `repos/${REPO}/pulls/7`) return pull;
      if (route === `${issue}/comments`) return page(this.comments.map((c) => ({ ...c })));
      // GitHub's `since` is by the last edit, so it hands over everything here; when each was made is for the gate to look at.
      if (route === `repos/${REPO}/issues/comments`) return page([...this.elsewhere, ...this.comments].map((c) => ({ ...c })));
      if (route === `${issue}/timeline`) return page(this.timeline);
      if (route === `repos/${REPO}/actions/workflows/pull-request.yml/runs`) return { workflow_runs: this.checks };
    }
    const text = (body as { body?: string } | undefined)?.body ?? "";
    if (method === "POST" && route === `${issue}/comments`) return this.say(text, BOT);
    const edited = this.comments.find((c) => route === `repos/${REPO}/issues/comments/${c.id}`);
    if (method === "PATCH" && edited) {
      edited.body = text;
      return edited;
    }
    if (method === "DELETE" && route.startsWith(`${issue}/labels/`)) {
      this.labels = this.labels.filter((l) => l !== route.split("/").at(-1));
      return null;
    }
    const sha = route.split("/").at(-1) ?? "";
    if (method === "POST" && route === `repos/${REPO}/statuses/${sha}`) {
      this.statuses.push({ sha, ...(body as { state: string; context: string; description: string; target_url: string }) });
      return null;
    }
    throw new Error(`the stand-in has no ${method} ${url}`);
  };

  say(body: string, login: string): Comment {
    const comment: Comment = { id: this.nextId++, html_url: `https://github.com/${REPO}/pull/7#${this.nextId}`, body, created_at: new Date().toISOString(), user: { login, type: login === BOT ? "Bot" : "User" } };
    this.comments.push(comment);
    return comment;
  }
  label(name: string, login = "owner"): void {
    this.labels.push(name);
    this.timeline.push({ event: "labeled", id: this.nextId++, created_at: this.now(), actor: { login }, label: { name } });
  }
  get context(): Context {
    return { api: this.api, git: { ...gitAt(this.repo), base: () => this.git("rev-parse", "main"), fetch: () => {} }, env: this.env, log: () => {} };
  }
  event(sha = this.head): Event {
    return { repository: { id: OWN.id, full_name: REPO, default_branch: "main", owner: { login: "owner" } }, workflow_run: { event: "pull_request", head_sha: sha, head_branch: this.branch, head_repository: this.source } };
  }

  /** A new run of test-review.yml's first job. */
  async decide(sha?: string): Promise<Claimed | null> {
    this.env = { ...this.env, GITHUB_RUN_ID: String(Number(this.env.GITHUB_RUN_ID) + 1), GITHUB_RUN_ATTEMPT: "1" };
    return decideRun(this.context, this.event(sha));
  }
  at(claimed: Claimed, attempt = "1"): Context {
    return { ...this.context, env: { ...this.env, PULL: String(claimed.pull), CLAIM: String(claimed.claim), GITHUB_RUN_ATTEMPT: attempt } };
  }
  /** The second job: checks the claim, and pays when it holds. */
  async call(claimed: Claimed, attempt = "1") {
    const confirmed = await confirmClaim(this.at(claimed, attempt), claimed.base);
    if (confirmed.go) this.paidCalls.push(claimed.head);
    return confirmed;
  }
  /** The whole workflow, with the model answering `severities`. */
  async run(severities: string[] = []): Promise<Claimed | null> {
    const claimed = await this.decide();
    if (claimed && (await this.call(claimed)).go) await finishRun(this.at(claimed), answer(severities));
    return claimed;
  }
  /** A push, and the end of its checks run. */
  async push(files: Record<string, string>): Promise<Claimed | null> {
    this.commit(files);
    this.checked();
    return this.run();
  }
  /** The head commit's checks have run. */
  checked(): void {
    this.checks.push({ created_at: this.now(), conclusion: this.conclusion, head_sha: this.head, head_branch: this.branch, head_repository: { id: this.source.id } });
  }
  /** The status that holds on the head commit, as [state, description]. */
  get status(): [string, string] {
    const last = this.statuses.filter((s) => s.sha === this.head && s.context === CONTEXT).at(-1);
    return [last?.state ?? "none", last?.description ?? ""];
  }
  get records() {
    return readRecords(this.comments).map((r) => r.record);
  }
}

function answer(severities: string[]): string {
  const result: Result & { provider: string } = {
    status: severities.length ? "findings" : "passed",
    message: "m",
    findings: severities.map((severity) => ({ severity })),
    provider: "gemini",
    pick: { family: "google", model: "gemini-4-hydrogen" },
    costUsd: 0.02,
    comment: "**Test review:** the answer",
  };
  return JSON.stringify(result);
}
const testFile = (n: number) => `import { expect, it } from "vitest";\nimport { add } from "./sum";\nit("adds", () => {\n  expect(add(1, ${n})).toBe(${n + 1});\n});\n`;

let hub: Hub;
beforeEach(() => {
  hub = new Hub();
});

describe("without a paid review", () => {
  it("a push that changes tests waits, and spends nothing", async () => {
    expect(await hub.push({ [TEST]: testFile(1) })).toBeNull();
    expect(hub.status).toEqual(["pending", expect.stringMatching(/^Waiting for the maintainer.*test-review\.$/)]);
    expect(hub.comments).toEqual([]);
    expect(hub.paidCalls).toEqual([]);
  });

  it("no test changed: not needed, and a label buys nothing", async () => {
    hub.label(REVIEW_LABEL);
    await hub.push({ "docs/a.md": "b\n", "app/package-lock.json": "{}\n" });
    expect(hub.status).toEqual(["success", "Not needed: no test changed."]);
    expect(hub.labels).toEqual([]);
    expect(hub.paidCalls).toEqual([]);
  });

  it.each([undefined, "", "off"])("the provider %j: not configured, and git is never asked", async (provider) => {
    hub.env.TEST_REVIEW_PROVIDER = provider;
    hub.commit({ [TEST]: testFile(1) });
    hub.label(REVIEW_LABEL);
    const git = { base: () => { throw new Error("asked"); }, fetch: () => { throw new Error("asked"); }, gather: () => { throw new Error("asked"); }, messages: () => [] };
    expect(await decideRun({ ...hub.context, git }, hub.event())).toBeNull();
    expect(hub.status).toEqual(["success", expect.stringContaining("Not configured")]);
  });

  it("a provider nobody knows fails, and pays nothing", async () => {
    hub.env.TEST_REVIEW_PROVIDER = "gemni";
    hub.label(REVIEW_LABEL);
    await hub.push({ [TEST]: testFile(1) });
    expect(hub.status[0]).toBe("failure");
    expect(hub.paidCalls).toEqual([]);
  });

  it("too large to review: fails without a call, names the waiver, and the waiver clears it", async () => {
    hub.label(REVIEW_LABEL);
    await hub.push({ [TEST]: testFile(1) + "// x\n".repeat(60_000) });
    expect(hub.status).toEqual(["failure", expect.stringMatching(/^Too large to review.*test-review-waived/)]);
    expect(hub.paidCalls).toEqual([]);
    hub.label(WAIVER_LABEL);
    await hub.run();
    expect(hub.status[0]).toBe("success");
  });

  it("when GitHub fails part way the status is an error, never a pass", async () => {
    hub.broken = /GET .*comments/;
    await expect(hub.push({ [TEST]: testFile(1) })).rejects.toThrow("500");
    expect(hub.status[0]).toBe("error");
  });

  it("a run whose branch has no open pull request sets nothing, nor does a push's run", async () => {
    hub.commit({ [TEST]: testFile(1) });
    hub.open = false;
    await hub.decide();
    hub.open = true;
    await decideRun(hub.context, { ...hub.event(), workflow_run: { ...hub.event().workflow_run, event: "push" } });
    // The same owner and branch name in another repository is not this pull request.
    await decideRun(hub.context, { ...hub.event(), workflow_run: { ...hub.event().workflow_run, head_repository: { ...OWN, id: 9 } } });
    expect(hub.statuses).toEqual([]);
  });
});

describe("a review by label", () => {
  it("runs once, takes the label off, and one comment holds the commit, reviewer and cost", async () => {
    await hub.push({ [TEST]: testFile(1) });
    hub.label(REVIEW_LABEL);
    await hub.run(["note"]);
    expect(hub.paidCalls).toEqual([hub.head]);
    expect(hub.labels).toEqual([]);
    expect(hub.status).toEqual(["success", expect.stringContaining("1 finding(s), none a blocker")]);
    expect(hub.comments).toHaveLength(1);
    expect(hub.records[0]).toMatchObject({ kind: "review", state: "passed", head: hub.head, by: "owner", family: "google", model: "gemini-4-hydrogen", costUsd: 0.02, paid: true });
    expect(hub.comments[0].body).toContain("the answer");
    // The same commit, evaluated and labelled again: it has its review.
    await hub.run();
    hub.label(REVIEW_LABEL);
    await hub.run();
    expect(hub.paidCalls).toHaveLength(1);
    expect(hub.labels).toEqual([]);
    expect(hub.status[0]).toBe("success");
  });

  it("the status is pending and the claim counts as paid before the call is made", async () => {
    await hub.push({ [TEST]: testFile(1) });
    hub.label(REVIEW_LABEL);
    expect(await hub.decide()).not.toBeNull();
    expect(hub.status).toEqual(["pending", expect.stringMatching(/^Reviewing .*1 of 2/)]);
    expect(hub.records[0]).toMatchObject({ state: "started", paid: true });
    expect(hub.paidCalls).toEqual([]);
  });

  it("a blocker fails the check until a fix is reviewed", async () => {
    await hub.push({ [TEST]: testFile(1) });
    hub.label(REVIEW_LABEL);
    await hub.run(["blocker", "note"]);
    expect(hub.status).toEqual(["failure", expect.stringMatching(/^1 blocker/)]);
    await hub.push({ [TEST]: testFile(2) });
    hub.label(REVIEW_LABEL);
    await hub.run();
    expect(hub.status[0]).toBe("success");
  });

  it("the author's families come from the body and the commits, read at the time of the call", async () => {
    await hub.push({ [TEST]: testFile(1) });
    hub.body = "## AI used";
    hub.label(REVIEW_LABEL);
    const confirmed = await hub.call((await hub.decide()) as Claimed);
    expect(confirmed).toEqual({ go: true, author: { body: "## AI used", commits: [expect.stringContaining("Co-Authored-By: Claude")] } });
  });

  it("a label by someone who is not an approver pays nothing and comes off, even over an approver's earlier one", async () => {
    await hub.push({ [TEST]: testFile(1) });
    hub.label(REVIEW_LABEL, "helper");
    await hub.run();
    expect(hub.status).toEqual(["pending", expect.stringContaining("only when an approver")]);
    expect(hub.labels).toEqual([]);
    hub.label(REVIEW_LABEL, "owner");
    hub.labels = [];
    hub.label(REVIEW_LABEL, "helper");
    await hub.run();
    expect(hub.paidCalls).toEqual([]);
    hub.env.TEST_REVIEW_APPROVERS = "someone, @Helper";
    hub.label(REVIEW_LABEL, "helper");
    await hub.run();
    expect(hub.paidCalls).toHaveLength(1);
  });

  it("finds the label's event past the first page of the timeline", async () => {
    await hub.push({ [TEST]: testFile(1) });
    for (let i = 0; i < 130; i++) hub.timeline.push({ event: "commented", id: hub.nextId++, created_at: hub.now(), actor: { login: "stranger" }, label: { name: "" } });
    hub.label(REVIEW_LABEL);
    await hub.run();
    expect(hub.paidCalls).toHaveLength(1);
  });

  it("a run of an older commit pays nothing: the label stays for the new commit's own run", async () => {
    await hub.push({ [TEST]: testFile(1) });
    const old = hub.head;
    hub.label(REVIEW_LABEL);
    hub.commit({ [TEST]: testFile(2) });
    expect(await hub.decide(old)).toBeNull();
    expect(hub.labels).toEqual([REVIEW_LABEL]);
    expect(hub.status).toEqual(["pending", expect.stringContaining("once this commit's own checks have run")]);
    await hub.run();
    expect(hub.paidCalls).toEqual([hub.head]);
  });
});

describe("a review that starts by itself (TEST_REVIEW_DAILY)", () => {
  beforeEach(() => {
    hub.env.TEST_REVIEW_DAILY = "3";
  });
  const paidElsewhere = (n: number, created_at = new Date().toISOString(), paid = true) => {
    for (let i = 0; i < n; i++) {
      const record = { kind: "review" as const, state: "passed" as const, head: "a".repeat(40), print: "p", event: 0, by: "x", run: 1, attempt: 1, paid, findings: 0, blockers: 0 };
      hub.elsewhere.push({ id: i + 1, html_url: "u", body: `${writeMarker(record)}\n`, created_at, user: { login: BOT, type: "Bot" } });
    }
  };

  it("runs after green checks with no label, and says so", async () => {
    await hub.push({ [TEST]: testFile(1) });
    expect(hub.paidCalls).toEqual([hub.head]);
    expect(hub.status).toEqual(["success", expect.stringContaining("no findings")]);
    expect(hub.comments[0].body).toContain("started by itself after green checks");
  });

  it.each([undefined, "", "0", "-1", "20 a day", "9999"])("TEST_REVIEW_DAILY %j starts none", async (daily) => {
    hub.env.TEST_REVIEW_DAILY = daily;
    await hub.push({ [TEST]: testFile(1) });
    expect(hub.paidCalls).toEqual([]);
    expect(hub.status).toEqual(["pending", expect.stringMatching(/^Waiting for the maintainer/)]);
  });

  it.each(["failure", "cancelled", null])("checks that ended %j start none, and the status says what it waits for", async (conclusion) => {
    hub.conclusion = conclusion;
    await hub.push({ [TEST]: testFile(1) });
    expect(hub.paidCalls).toEqual([]);
    expect(hub.status).toEqual(["pending", "Waiting: tests changed. A review starts by itself once the checks are green."]);
  });

  it("starts when another run wakes it after the green one was replaced in the queue, and goes by the newest checks run", async () => {
    hub.conclusion = null;
    await hub.push({ [TEST]: testFile(1) });
    expect(hub.paidCalls).toEqual([]);
    hub.checks[0].conclusion = "success"; // the checks end; the run that wakes the gate now is a label's, of an older commit
    const claimed = await hub.decide("b".repeat(40));
    expect(claimed).not.toBeNull();
    await finishRun(hub.at(claimed as Claimed), JSON.stringify(unpaidResult("stopped")));
    hub.checks.unshift({ ...hub.checks[0], created_at: hub.now(), conclusion: "failure" }); // run again, and red
    expect(await hub.decide()).toBeNull();
  });

  it("a stranger's pull request starts none: not from a fork, whoever opened it, and not by someone who is no approver", async () => {
    hub.source = FORK;
    await hub.push({ [TEST]: testFile(1) });
    hub.source = OWN;
    hub.opener = "helper";
    await hub.run();
    expect(hub.paidCalls).toEqual([]);
    expect(hub.status).toEqual(["pending", expect.stringMatching(/^Waiting for the maintainer/)]);
  });

  it("a fix after a blocker is reviewed by itself, once: the third is the waiver's", async () => {
    hub.commit({ [TEST]: testFile(1) });
    hub.checked();
    await hub.run(["blocker"]);
    expect(hub.status[0]).toBe("failure");
    expect(hub.comments[0].body).toContain("Fix it and push: the next review starts by itself");
    // The same commit's checks again buy nothing.
    await hub.run();
    expect(hub.paidCalls).toHaveLength(1);
    await hub.push({ [TEST]: testFile(2) });
    expect(hub.status[0]).toBe("success");
    await hub.push({ [TEST]: testFile(3) });
    expect(hub.paidCalls).toHaveLength(2);
    expect(hub.status).toEqual(["failure", expect.stringContaining(WAIVER_LABEL)]);
  });

  it("a review that gave no answer is tried again when the checks are run again, within the same two", async () => {
    hub.commit({ [TEST]: testFile(1) });
    hub.checked();
    for (let i = 0; i < 3; i++) {
      const claimed = await hub.decide();
      if (claimed && (await hub.call(claimed)).go) await finishRun(hub.at(claimed), null);
    }
    expect(hub.paidCalls).toHaveLength(2);
    expect(hub.status[0]).toBe("failure");
  });

  it("the day's paid reviews on every pull request count, and at the cap only a label starts one", async () => {
    paidElsewhere(3);
    await hub.push({ [TEST]: testFile(1) });
    expect(hub.paidCalls).toEqual([]);
    expect(hub.status).toEqual(["pending", expect.stringMatching(/^3 of 3 paid reviews used today/)]);
    hub.label(REVIEW_LABEL);
    await hub.run();
    expect(hub.paidCalls).toHaveLength(1);
  });

  it("yesterday's, unpaid ones and other people's comments do not count; a damaged record does", async () => {
    paidElsewhere(3, new Date(Date.now() - 86_400_000).toISOString());
    paidElsewhere(3, undefined, false);
    hub.elsewhere.push({ ...hub.elsewhere[0], created_at: new Date().toISOString(), user: { login: "stranger", type: "User" } });
    paidElsewhere(2);
    await hub.push({ [TEST]: testFile(1) });
    expect(hub.paidCalls).toHaveLength(1);
    hub.comments = [];
    hub.elsewhere.push({ id: 9, html_url: "u", body: `${MARKER}{broken -->`, created_at: new Date().toISOString(), user: { login: BOT, type: "Bot" } });
    await hub.push({ [TEST]: testFile(2) });
    expect(hub.paidCalls).toHaveLength(1);
  });

  it("two pull requests that claim the last place at once: the earlier claim gets it, and the other is given back unpaid", async () => {
    paidElsewhere(2);
    hub.commit({ [TEST]: testFile(1) });
    hub.checked();
    const first = (await hub.decide()) as Claimed;
    hub.elsewhere.push({ ...hub.elsewhere[0], id: 9_999 }); // claimed after this one: it does not push it out
    expect(await hub.call(first)).toMatchObject({ go: true });
    await finishRun(hub.at(first), JSON.stringify(unpaidResult("stopped")));
    hub.elsewhere = hub.elsewhere.slice(0, 2);
    const second = (await hub.decide()) as Claimed;
    paidElsewhere(1); // an id below this claim's: claimed before it
    expect(await hub.call(second)).toEqual({ go: false, unpaid: expect.stringContaining("the day's paid reviews") });
  });

  it("claims made before midnight are counted on their own day when they are confirmed after it", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2027-01-05T23:59:50Z") });
    try {
      paidElsewhere(2);
      hub.commit({ [TEST]: testFile(1) });
      hub.checked();
      const claimed = (await hub.decide()) as Claimed;
      paidElsewhere(1);
      vi.setSystemTime(Date.parse("2027-01-06T00:00:10Z"));
      expect(await hub.call(claimed)).toMatchObject({ go: false });
      await finishRun(hub.at(claimed), JSON.stringify(unpaidResult("the day was full")));
      // The new day has room.
      expect(await hub.decide()).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("the day's count is not needed for a label, a waiver, a result that stands or a change with no test", async () => {
    hub.broken = /GET repos\/owner\/app\/issues\/comments/;
    await hub.push({ "docs/a.md": "b\n" });
    expect(hub.status[0]).toBe("success");
    hub.label(REVIEW_LABEL);
    await hub.push({ [TEST]: testFile(1) });
    expect(hub.paidCalls).toHaveLength(1);
    await hub.run();
    expect(hub.status[0]).toBe("success");
    // Where it is needed and fails, nothing is claimed.
    await expect(hub.push({ [TEST]: testFile(2) })).rejects.toThrow("500");
    expect(hub.paidCalls).toHaveLength(1);
    hub.label(WAIVER_LABEL);
    await hub.run();
    expect(hub.status).toEqual(["success", expect.stringContaining("Waived")]);
  });

  it("a blocker on the last paid review asks for the waiver, not for another push", async () => {
    await hub.push({ [TEST]: testFile(1) });
    hub.commit({ [TEST]: testFile(2) });
    hub.checked();
    await hub.run(["blocker"]);
    expect(hub.comments[1].body).toContain("No paid review is left");
    expect(hub.comments[1].body).not.toContain("starts by itself.");
  });
});

describe("a browser journey", () => {
  it("has its review go stale when the app code the pull request changes does, though the journey imports none of it", async () => {
    await hub.push({ "app/e2e/join.spec.ts": 'import { test } from "@playwright/test";\ntest("join", async () => {});\n', "app/worker/join.ts": "export const ok = 1;\n" });
    hub.label(REVIEW_LABEL);
    await hub.run();
    expect(hub.status[0]).toBe("success");
    await hub.push({ "docs/a.md": "d\n" });
    expect(hub.status[0]).toBe("success");
    await hub.push({ "app/worker/join.ts": "export const ok = 2;\n" });
    expect(hub.status).toEqual(["pending", expect.stringMatching(/^Stale: /)]);
    expect(hub.paidCalls).toHaveLength(1);
  });
});

describe("after a review", () => {
  beforeEach(async () => {
    await hub.push({ [TEST]: testFile(1) });
    hub.label(REVIEW_LABEL);
    await hub.run();
  });

  it.each([["a test", { [TEST]: testFile(2) }], ["the code a changed test imports", { [SUM]: "export const add = () => 3;\n" }]])("a push that changes %s makes it stale, and spends nothing", async (_what, files) => {
    await hub.push(files);
    expect(hub.status).toEqual(["pending", expect.stringMatching(/^Stale: .*test-review on again/)]);
    expect(hub.paidCalls).toHaveLength(1);
  });

  it("a push that changes neither keeps the result, and so does taking main in", async () => {
    await hub.push({ "docs/a.md": "c\n", "app/src/lib/other.ts": "export {};\n" });
    expect(hub.status[0]).toBe("success");
    hub.git("checkout", "-q", "main");
    hub.commit({ "app/src/lib/elsewhere.ts": "export {};\n" });
    hub.git("checkout", "-q", "topic");
    hub.git("merge", "-q", "--no-edit", "main");
    await hub.run();
    expect(hub.status[0]).toBe("success");
    expect(hub.paidCalls).toHaveLength(1);
  });

  it("the third label is refused with the waiver's name, and only the waiver clears it", async () => {
    await hub.push({ [TEST]: testFile(2) });
    hub.label(REVIEW_LABEL);
    await hub.run();
    await hub.push({ [TEST]: testFile(3) });
    hub.label(REVIEW_LABEL);
    expect(await hub.run()).toBeNull();
    expect(hub.paidCalls).toHaveLength(2);
    expect(hub.labels).toEqual([]);
    expect(hub.status).toEqual(["failure", expect.stringMatching(/^2 of 2 paid reviews used.*test-review-waived/)]);
    hub.label(WAIVER_LABEL);
    await hub.run();
    expect(hub.status).toEqual(["success", expect.stringMatching(/^Waived at .* by owner\.$/)]);
  });
});

it("a push that changes a file too large to send makes the review stale", async () => {
  const big = (n: number) => ({ [SUM]: `export const add = () => ${n};\n//${"x".repeat(199_000)}\n` });
  hub.git("checkout", "-q", "main");
  hub.commit(big(1));
  hub.git("checkout", "-q", "topic");
  hub.git("merge", "-q", "--no-edit", "main");
  hub.commit({ [TEST]: `${testFile(1)}//${"y".repeat(3000)}\n` });
  hub.label(REVIEW_LABEL);
  await hub.run();
  expect(hub.status[0]).toBe("success");
  // Only its size-capped stand-ins would show it, and the file's own diff does not fit either.
  await hub.push({ [SUM]: `export const add = () => 2;\n//${"z".repeat(199_000)}\n` });
  expect(hub.status).toEqual(["pending", expect.stringMatching(/^Stale/)]);
});

describe("the waiver", () => {
  beforeEach(async () => {
    await hub.push({ [TEST]: testFile(1) });
  });

  it("covers the commit it was put on, and no later one", async () => {
    hub.label(WAIVER_LABEL);
    await hub.run();
    await hub.run();
    expect(hub.status[0]).toBe("success");
    expect(hub.labels).toEqual([]);
    expect(hub.comments).toHaveLength(1);
    await hub.push({ "docs/a.md": "d\n" });
    expect(hub.status[0]).toBe("pending");
    expect(hub.paidCalls).toEqual([]);
  });

  it("counts only from an approver", async () => {
    hub.label(WAIVER_LABEL, "helper");
    await hub.run();
    expect(hub.status).toEqual(["pending", expect.stringContaining("only when an approver")]);
    expect(hub.records).toEqual([]);
  });

  it("does not pass to a commit pushed after the label and before the run that reads it", async () => {
    hub.label(WAIVER_LABEL);
    await hub.push({ [TEST]: testFile(2) });
    expect(hub.status).toEqual(["pending", expect.stringContaining("before this commit arrived")]);
    expect(hub.labels).toEqual([]);
  });

  it("does not pass to an older commit pushed back after the label", async () => {
    const [first] = hub.checks;
    hub.label(WAIVER_LABEL);
    hub.checks.push({ ...first, created_at: hub.now() });
    await hub.run();
    expect(hub.status[0]).toBe("pending");
  });
});

describe("a fork's pull request", () => {
  it("waits and spends nothing until an approver labels it; its author's own label does nothing", async () => {
    hub.source = FORK;
    await hub.push({ [TEST]: testFile(1) });
    expect(hub.status[0]).toBe("pending");
    hub.label(REVIEW_LABEL, "stranger");
    await hub.run();
    expect(hub.paidCalls).toEqual([]);
    hub.label(REVIEW_LABEL);
    await hub.run();
    expect(hub.paidCalls).toEqual([hub.head]);
  });
});

describe("a forged record", () => {
  const record = () => ({ kind: "review" as const, state: "passed" as const, head: hub.head, print: "x", event: 1, by: "owner", run: 1, attempt: 1, paid: true, findings: 0, blockers: 0 });

  it("in a person's comment is never read: it neither passes, waives nor uses up the paid reviews", async () => {
    await hub.push({ [TEST]: testFile(1) });
    hub.label(REVIEW_LABEL);
    await hub.decide();
    const real = hub.comments[0].body ?? "";
    hub.comments = [];
    hub.timeline = [];
    hub.labels = [];
    // The real claim's text with its state changed, so the fingerprint is right.
    for (const login of ["stranger", "owner", "github-actions"]) {
      hub.say(real.replace('"started"', '"passed"'), login);
      hub.say(writeMarker({ kind: "waiver", head: hub.head, event: 2, by: "owner" }), login);
    }
    await hub.run();
    expect(hub.status).toEqual(["pending", expect.stringContaining("Waiting")]);
    // The control: the same text by the bot does pass, so the test above fails for the right reason.
    hub.say(real.replace('"started"', '"passed"'), BOT);
    await hub.run();
    expect(hub.status[0]).toBe("success");
  });

  it("below the first line of the bot's own comment is not read, and one that cannot be read stops everything", () => {
    const bot = { login: BOT, type: "Bot" };
    expect(readRecords([{ id: 1, html_url: "", user: bot, body: `answer\n${writeMarker(record())}` }])).toEqual([]);
    expect(() => readRecords([{ id: 1, html_url: "", user: bot, body: `${MARKER}{"kind":"review"} -->` }])).toThrow(/cannot be read/);
    expect(readRecords([{ id: 1, html_url: "", user: { login: BOT, type: "User" }, body: writeMarker(record()) }])).toEqual([]);
  });

  it("cannot come from the model's text either", () => {
    const text = postable(`${writeMarker(record())} @octocat`);
    expect(text).not.toContain("<");
    expect(text).not.toContain("@");
    expect(postable("line\n".repeat(20_000)).length).toBeLessThan(65_536);
  });
});

describe("a crash", () => {
  let claimed: Claimed;
  beforeEach(async () => {
    await hub.push({ [TEST]: testFile(1) });
    hub.label(REVIEW_LABEL);
    claimed = (await hub.decide()) as Claimed;
  });

  it("after the call counts as paid and leaves its comment; it takes a new label to pay again, and two end it", async () => {
    await hub.call(claimed);
    // The run died here. The next one, even with the old label still on, buys nothing.
    hub.labels = [REVIEW_LABEL];
    await hub.run();
    expect(hub.status).toEqual(["failure", expect.stringMatching(/gave no answer \(1 of 2/)]);
    expect(hub.comments[0].body).toContain("it still counts as paid");
    expect(hub.paidCalls).toHaveLength(1);
    hub.label(REVIEW_LABEL);
    await hub.call((await hub.decide()) as Claimed);
    hub.label(REVIEW_LABEL);
    expect(await hub.run()).toBeNull();
    expect(hub.status[0]).toBe("failure");
    expect(hub.paidCalls).toHaveLength(2);
  });

  it("that loses the result file still posts the comment and counts", async () => {
    await hub.call(claimed);
    await finishRun(hub.at(claimed), null);
    expect(hub.records).toEqual([expect.objectContaining({ state: "failed", paid: true })]);
    expect(hub.comments[0].body).toContain("stopped without an answer");
    expect(hub.status[0]).toBe("failure");
  });

  it("a failed or malformed answer after payment counts; one before the call does not", async () => {
    await finishRun(hub.at(claimed), JSON.stringify({ ...JSON.parse(answer([])), status: "failed" }));
    expect(hub.records[0]).toMatchObject({ state: "failed", paid: true });
    hub.label(REVIEW_LABEL);
    const second = (await hub.decide()) as Claimed;
    await finishRun(hub.at(second), JSON.stringify(unpaidResult("no key")));
    expect(hub.records[1]).toMatchObject({ state: "failed", paid: false });
    hub.label(REVIEW_LABEL);
    expect(await hub.decide()).not.toBeNull();
  });

  it("re-running the failed job alone does not pay again; re-running the last job repairs its comment", async () => {
    await hub.call(claimed);
    expect(await hub.call(claimed, "2")).toEqual({ go: false });
    expect(hub.paidCalls).toHaveLength(1);
    await finishRun(hub.at(claimed, "2"), answer([]));
    expect(hub.status[0]).toBe("success");
    // Once answered, it is not written over.
    await finishRun(hub.at(claimed, "3"), null);
    expect(hub.records[0]).toMatchObject({ state: "passed" });
  });

  it("re-running the last job after a waiver leaves the waiver standing", async () => {
    await hub.call(claimed);
    await finishRun(hub.at(claimed), answer(["blocker"]));
    expect(hub.status[0]).toBe("failure");
    const retry = hub.at(claimed, "2"); // of this run, though a later one waives meanwhile
    hub.label(WAIVER_LABEL);
    await hub.decide();
    expect(hub.status[0]).toBe("success");
    await finishRun(retry, answer(["blocker"]));
    expect(hub.status).toEqual(["success", expect.stringMatching(/^Waived at /)]);
  });

  it("the claim cannot be written: nothing is called", async () => {
    await finishRun(hub.at(claimed), null);
    hub.label(REVIEW_LABEL);
    hub.broken = /POST .*comments/;
    await expect(hub.decide()).rejects.toThrow("500");
    expect(hub.status[0]).toBe("error");
  });

  it("a push, a closing or a second claim just before the call stops it, and it is not counted", async () => {
    hub.open = false;
    expect(await hub.call(claimed)).toMatchObject({ go: false, unpaid: expect.stringContaining("closed") });
    hub.open = true;
    const other = hub.say(hub.comments[0].body ?? "", BOT);
    expect(await hub.call(claimed)).toMatchObject({ go: false, unpaid: expect.stringContaining("same time") });
    hub.comments = hub.comments.filter((c) => c !== other);
    hub.commit({ [TEST]: testFile(5) });
    expect(await hub.call(claimed)).toMatchObject({ go: false, unpaid: expect.stringContaining("pushed") });
    expect(hub.paidCalls).toEqual([]);
  });
});

describe("the checkout", () => {
  it("as the workflow makes it, with old contents left out: the claim's check fetches all the call reads, and nothing of the head is checked out", () => {
    hub.commit({ [TEST]: testFile(1) });
    hub.git("config", "uploadpack.allowFilter", "true");
    hub.git("config", "uploadpack.allowAnySHA1InWant", "true");
    const clone = mkdtempSync(path.join(tmpdir(), "test-review-clone-"));
    made.push(clone);
    execFileSync("git", ["clone", "-q", "--filter=blob:none", "--single-branch", "--branch", "main", `file://${hub.repo}`, clone]);
    const git = gitAt(clone);
    git.fetch(hub.head);
    const first = git.gather(git.base(), hub.head);
    expect(first.kind).toBe("ok");
    execFileSync("git", ["-C", clone, "remote", "set-url", "origin", "file:///gone"]);
    expect(git.gather(git.base(), hub.head)).toEqual(first);
    expect(git.messages(git.base(), hub.head)).toHaveLength(1);
    expect(existsSync(path.join(clone, TEST))).toBe(false);
    expect(() => git.fetch("--upload-pack=x")).toThrow("not a full commit id");
  });
});

describe("the settings and the client", () => {
  it("reads the variables, and a wrong one never means more", () => {
    expect(readApprovers({}, "Owner")).toEqual(["owner"]);
    expect(readApprovers({ TEST_REVIEW_APPROVERS: " , " }, "Owner")).toEqual(["owner"]);
    expect(["", "0", "3", "-1", "many", "1e9", "999"].map((max) => readMax({ TEST_REVIEW_MAX: max }))).toEqual([2, 0, 3, 2, 2, 2, 2]);
  });

  it("every status fits GitHub's 140 characters", async () => {
    await hub.push({ [TEST]: testFile(1) });
    hub.label(WAIVER_LABEL, "x".repeat(39));
    hub.env.TEST_REVIEW_APPROVERS = "x".repeat(39);
    await hub.run();
    expect(hub.status[0]).toBe("success");
    for (const s of hub.statuses) expect(s.description.length).toBeLessThanOrEqual(140);
  });

  it("an error names the request and holds neither the token nor GitHub's answer", async () => {
    const api = githubApi("secret-token", "https://api.example.com", async () => new Response("private words", { status: 403 }));
    const error = await api("POST", "repos/o/r/statuses/abc?x=1", {}).catch((e: Error) => e);
    expect(String(error)).toContain("GitHub answered 403 to POST repos/o/r/statuses/abc");
    expect(String(error)).not.toMatch(/secret-token|private words/);
  });
});
