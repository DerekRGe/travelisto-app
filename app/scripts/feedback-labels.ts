/**
 * `npm run feedback-labels`: create, once, the labels the feedback issues carry (roadmap U.7; worker/feedback-issue.ts ISSUE_LABELS):
 * from-app, bug, enhancement and the area: labels. It only creates what is missing and never changes or deletes a label,
 * so running it again is safe.
 *
 * It uses your own `gh` sign-in (`gh auth login`) and this checkout's repository; or, from the environment, GITHUB_ISSUES_TOKEN (the
 * fine-grained token, Issues read and write) and GITHUB_ISSUES_REPO (owner/name). The token is never printed or written.
 * docs/hosting/self-hosting.md ("Feedback as GitHub issues") has the steps. No test or pipeline runs it: the tests use a stand-in GitHub.
 */
import { execFileSync } from "node:child_process";
import { ISSUE_LABELS } from "../worker/feedback-issue";

export type Label = { name: string; color: string; description: string };
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** The labels in `wanted` that the repository does not have yet (names compare without regard to case, as GitHub does). */
export function missingLabels(wanted: readonly Label[], existing: readonly string[]): Label[] {
  const have = new Set(existing.map((n) => n.toLowerCase()));
  return wanted.filter((l) => !have.has(l.name.toLowerCase()));
}

/** Create the missing labels; returns what it did, one line each. Stops at the first refusal, saying which. */
export async function ensureLabels(opts: { repo: string; token: string; fetch?: Fetch; wanted?: readonly Label[] }): Promise<string[]> {
  const { repo, token } = opts;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw new Error("GITHUB_ISSUES_REPO must look like owner/name");
  const call: Fetch = opts.fetch ?? ((url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(15_000) }));
  const headers = { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "travelisto-feedback-labels", "content-type": "application/json" };
  const existing: string[] = [];
  for (let page = 1; page <= 20; page++) {
    const res = await call(`https://api.github.com/repos/${repo}/labels?per_page=100&page=${page}`, { headers });
    if (!res.ok) throw new Error(`could not list labels: HTTP ${res.status}`);
    const rows = (await res.json()) as { name: string }[];
    existing.push(...rows.map((r) => r.name));
    if (rows.length < 100) break;
  }
  const done: string[] = [];
  for (const label of missingLabels(opts.wanted ?? ISSUE_LABELS, existing)) {
    const res = await call(`https://api.github.com/repos/${repo}/labels`, { method: "POST", headers, body: JSON.stringify(label) });
    if (res.status !== 201) throw new Error(`could not create label "${label.name}": HTTP ${res.status}`);
    done.push(`created ${label.name}`);
  }
  return done.length ? done : ["all labels already exist"];
}

/** The output of a `gh` command, or "" when `gh` is missing or not signed in. */
function gh(args: string[]): string {
  try {
    return execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

async function main(): Promise<number> {
  // Nothing is read from a file: the environment, or your own `gh` sign-in and this checkout's repository.
  const token = process.env.GITHUB_ISSUES_TOKEN?.trim() || gh(["auth", "token"]);
  const repo = process.env.GITHUB_ISSUES_REPO?.trim() || gh(["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"]);
  if (!token || !repo) {
    console.error("Sign in with `gh auth login` first, or set GITHUB_ISSUES_TOKEN and GITHUB_ISSUES_REPO (owner/name): docs/hosting/self-hosting.md.");
    return 2;
  }
  try {
    for (const line of await ensureLabels({ repo, token })) console.log(line);
    return 0;
  } catch (e) {
    console.error(e instanceof Error ? e.message : "failed");
    return 1;
  }
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop() ?? "\0")) process.exit(await main());
