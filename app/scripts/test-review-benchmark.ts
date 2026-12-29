/**
 * How much of a known list of weak tests a model catches, and what that costs (roadmap V.9, V.13). Each folder of
 * test-review/benchmark/ is a made-up change: `base/` and `head/` hold its files, `case.json` what a good review must say.
 * A case is committed to a throwaway repository, so it goes through the same reading as a pull request.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CONFIG_DIR, type Config, costOf, type Finding, pickModel, review } from "./test-review-core.ts";
import type { Provider, Usage } from "./test-review-providers.ts";

export type Expectation = { /** Any of these files may carry the finding. */ files: string[]; /** Case-insensitive patterns; the reason matches at least one. */ anyOf: string[] };
export type Case = { name: string; dir: string; title: string; expect: Expectation[] };

export function loadCases(dir = path.join(CONFIG_DIR, "benchmark")): Case[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => ({ ...(JSON.parse(readFileSync(path.join(dir, e.name, "case.json"), "utf8")) as { title: string; expect: Expectation[] }), name: e.name, dir: path.join(dir, e.name) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** A `note` does not count: a weakness filed as trivia would not stop a merge. */
export const caught = (expected: Expectation, findings: Finding[]): boolean =>
  findings.some((f) => f.severity !== "note" && expected.files.includes(f.file) && expected.anyOf.some((p) => new RegExp(p, "i").test(f.reason)));

/** The case as two commits in a new repository. The caller removes `repo`. */
export function caseRepo(testCase: Case): { repo: string; base: string; head: string } {
  const repo = mkdtempSync(path.join(tmpdir(), "test-review-case-"));
  const env = { ...process.env };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[k];
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, "-c", "user.name=benchmark", "-c", "user.email=benchmark@localhost", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8", env }).trim();
  const commit = (side: "base" | "head") => {
    for (const e of readdirSync(repo)) if (e !== ".git") rmSync(path.join(repo, e), { recursive: true, force: true });
    const from = path.join(testCase.dir, side);
    if (existsSync(from)) cpSync(from, repo, { recursive: true });
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", side);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  return { repo, base: commit("base"), head: commit("head") };
}

export type CaseResult = { name: string; caught: number; expected: number; status: string; message: string; usage?: Usage; costUsd: number | null };
export type Benchmark = { model: string; effort: string; cases: CaseResult[]; caught: number; expected: number; costUsd: number | null };

export async function benchmark({ provider, config, prompt, model, cases = loadCases() }: { provider: Provider; config: Config; prompt: string; model?: string; cases?: Case[] }): Promise<Benchmark> {
  const pick = pickModel(config, provider.name, { model });
  const results: CaseResult[] = [];
  for (const c of cases) {
    const { repo, base, head } = caseRepo(c);
    try {
      const outcome = await review({ repo, base, head, provider, config, prompt, model, noStepUp: true });
      results.push({
        name: c.name,
        caught: c.expect.filter((e) => caught(e, outcome.findings)).length,
        expected: c.expect.length,
        status: outcome.status,
        message: outcome.message,
        usage: outcome.usage,
        costUsd: costOf(config, provider.name, pick.model, outcome.usage),
      });
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }
  const sum = (f: (r: CaseResult) => number) => results.reduce((n, r) => n + f(r), 0);
  return {
    model: pick.model,
    effort: pick.effort,
    cases: results,
    caught: sum((r) => r.caught),
    expected: sum((r) => r.expected),
    costUsd: results.some((r) => r.costUsd === null) ? null : sum((r) => r.costUsd ?? 0),
  };
}
