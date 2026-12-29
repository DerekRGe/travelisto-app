/**
 * A pull request says why a test got weaker (roadmap V.6). The rule is written in CONTRIBUTING.md.
 *
 * Against the base, in each test file the pull request changes, the check counts:
 *   - `expect` calls removed (more taken out than put in);
 *   - tests removed (`it(` / `test(` lines, more taken out than put in);
 *   - the file itself deleted;
 *   - matchers loosened: a `toBe` / `toEqual` / `toStrictEqual` line replaced by `toBeTruthy`, `toBeDefined`, `toContain`
 *     or `toBeGreaterThan(0)`.
 * When any is found, the pull request body needs a `Tests weakened:` section with one line of reason for each such file
 * (the file's path, then why), or the check fails and says what to add. Lines inside `<!-- -->` do not count, so the
 * template's guidance never stands in for a reason.
 *
 * `scripts/test-weakened.ts` is run by the `PR gate` job (.github/workflows/pull-request.yml) from the BASE branch, as
 * pr-kind.ts is, with REPO, PR_NUMBER and a GH_TOKEN: it reads the pull request's body and changed files from the API
 * (the body is read fresh, so edit it and re-run the job). The counting is pure: patches and a body in, findings out.
 * To try it on a local diff: `BODY_FILE=body.md node scripts/test-weakened.ts --git <base> <head>`.
 * Plain `node` (type stripping), no install: this file imports only Node's own modules.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

export type ChangedFile = { filename: string; /** `added`, `modified`, `removed`, `renamed` ... as the API says. */ status?: string; /** The old path of a `renamed` file, as the API says. */ previous_filename?: string; /** Missing for a binary or very large file. */ patch?: string };
export type Finding = { file: string; reasons: string[] };

const TEST = /(\.(test|spec)\.[cm]?[jt]sx?$)|(^|\/)(__tests__)\//;
const EXPECT = /\bexpect(?:\.soft|\.poll)?\s*\(/g;
const TEST_DECL = /^\s*(?:it|test)(?:\.(?:each|only|skip|concurrent|fails|todo))*\s*[(`]/;
const STRONG = /\.(?:toBe|toEqual|toStrictEqual)\s*\(/;
const WEAK = /\.(?:toBeTruthy|toBeDefined|toContain|toBeGreaterThan\s*\(\s*0\s*\))/;

export const isTestFile = (name: string): boolean => TEST.test(name);

const count = (re: RegExp, lines: string[]): number => lines.reduce((n, l) => n + (l.match(re)?.length ?? 0), 0);
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** What one file's diff took out of its tests. Empty when nothing got weaker. */
export function weakenings(file: ChangedFile): string[] {
  if (!isTestFile(file.filename)) {
    // A rename out of the test pattern (`a.test.ts` to `a-helper.ts`) takes the file's tests out of collection: it counts as deleted.
    if (file.status === "renamed" && file.previous_filename && isTestFile(file.previous_filename)) return [`the test file is renamed to ${file.filename}, out of the test pattern, so it is no longer collected (counts as deleted)`];
    return [];
  }
  if (file.status === "removed") return ["the test file is deleted"];
  if (file.patch === undefined) return ["its diff is too large to count here, so read it and say what changed"];
  const out: string[] = [];
  const removed: string[] = [];
  const added: string[] = [];
  let loosened = 0;
  let hunkRemoved: string[] = [];
  let hunkAdded: string[] = [];
  const closeHunk = () => {
    loosened += Math.min(hunkRemoved.filter((l) => STRONG.test(l)).length, hunkAdded.filter((l) => WEAK.test(l) && !STRONG.test(l)).length);
    hunkRemoved = [];
    hunkAdded = [];
  };
  for (const line of file.patch.split("\n")) {
    if (line.startsWith("@@")) closeHunk();
    else if (line.startsWith("-") && !line.startsWith("---")) {
      removed.push(line.slice(1));
      hunkRemoved.push(line.slice(1));
    } else if (line.startsWith("+") && !line.startsWith("+++")) {
      added.push(line.slice(1));
      hunkAdded.push(line.slice(1));
    }
  }
  closeHunk();
  const expects = count(EXPECT, removed) - count(EXPECT, added);
  if (expects > 0) out.push(`${plural(expects, "expect call")} removed`);
  const tests = removed.filter((l) => TEST_DECL.test(l)).length - added.filter((l) => TEST_DECL.test(l)).length;
  if (tests > 0) out.push(`${plural(tests, "test")} removed`);
  if (loosened > 0) out.push(`${plural(loosened, "matcher")} loosened (toBe/toEqual to toBeTruthy, toBeDefined, toContain or toBeGreaterThan(0))`);
  return out;
}

export function findWeakened(files: ChangedFile[]): Finding[] {
  return files.map((f) => ({ file: f.filename, reasons: weakenings(f) })).filter((f) => f.reasons.length > 0);
}

/** The lines of the body's `Tests weakened:` section, outside comments. A heading (`## Tests weakened:`) or a bare line starts it; the next heading ends it. */
export function weakenedSection(body: string): string[] {
  const lines = body.replace(/<!--[\s\S]*?-->/g, "").split("\n");
  const start = lines.findIndex((l) => /^\s*(?:#{1,6}\s*)?Tests weakened\s*:?\s*$/i.test(l));
  if (start < 0) return [];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^\s*#{1,6}\s/.test(l));
  return (end < 0 ? rest : rest.slice(0, end)).map((l) => l.trim()).filter(Boolean);
}

/** A reason line for `file`: it names the file (path or file name) and says something more. */
function hasReason(file: string, section: string[]): boolean {
  const base = file.split("/").pop() ?? file;
  return section.some((line) => {
    const name = line.includes(file) ? file : line.includes(base) ? base : null;
    if (!name) return false;
    const reason = line.split(name).join(" ").replace(/[`*_>\-:–—|()[\]\s]+/g, " ").trim();
    return reason.length >= 8;
  });
}

export const EXAMPLE = [
  "Tests weakened:",
  "- app/src/lib/spend.test.ts: dropped the expect on the old rounding, which the new split no longer does (covered by the three-way case)",
].join("\n");

export type Result = { ok: boolean; findings: Finding[]; problems: string[] };

export function checkWeakened(files: ChangedFile[], body: string): Result {
  const findings = findWeakened(files);
  if (findings.length === 0) return { ok: true, findings, problems: [] };
  const section = weakenedSection(body);
  const missing = findings.filter((f) => !hasReason(f.file, section));
  if (missing.length === 0) return { ok: true, findings, problems: [] };
  const list = missing.map((f) => `  ${f.file}: ${f.reasons.join("; ")}`).join("\n");
  const noSection = section.length === 0;
  return {
    ok: false,
    findings,
    problems: [
      `This pull request makes tests weaker, and its body ${noSection ? "has no `Tests weakened:` section" : "gives no reason line for some of them"}:\n${list}\n` +
        "Add a `Tests weakened:` section to the pull request body with one line per file above: the file's path, then why the test no longer needs what it lost. " +
        `Example:\n${EXAMPLE}\n` +
        "Then re-run this job (the body is read fresh). If the test got weaker by mistake, restore it instead (CONTRIBUTING.md, app/e2e/CLAUDE.md).",
    ],
  };
}

function gh(args: string[]): string {
  return execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

const git = (args: string[]): string => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/** The files `base...head` changes, with their patches, read from git: the local way to try the check. */
export function filesFromGit(base: string, head: string): ChangedFile[] {
  const files: ChangedFile[] = [];
  for (const line of git(["diff", "-M", "--name-status", `${base}...${head}`]).split("\n").filter(Boolean)) {
    const [code, name, renamedTo] = line.split("\t");
    if (code.startsWith("R") && renamedTo) {
      const patch = isTestFile(renamedTo) ? git(["diff", "-M", `${base}...${head}`, "--", `:(top)${name}`, `:(top)${renamedTo}`]).split("\n").slice(4).join("\n") : "";
      files.push({ filename: renamedTo, status: "renamed", previous_filename: name, patch });
      continue;
    }
    const status = code === "D" ? "removed" : code === "A" ? "added" : "modified";
    const patch = status === "removed" || !isTestFile(name) ? "" : git(["diff", "--no-renames", `${base}...${head}`, "--", `:(top)${name}`]).split("\n").slice(4).join("\n");
    files.push({ filename: name, status, patch });
  }
  return files;
}

function report(r: Result): number {
  if (!r.ok) {
    for (const p of r.problems) console.error(`::error title=Tests weakened::${p.replace(/\n/g, "%0A")}`);
    console.error(r.problems.join("\n"));
    return 1;
  }
  console.log(r.findings.length === 0 ? "No test got weaker." : `Tests weakened, with a reason for each: ${r.findings.map((f) => f.file).join(", ")}.`);
  return 0;
}

function main(): number {
  const gitAt = process.argv.indexOf("--git");
  if (gitAt >= 0) {
    const [base, head, bodyFile] = [process.argv[gitAt + 1], process.argv[gitAt + 2], process.env.BODY_FILE];
    if (!base || !head) {
      console.error("test-weakened: --git <base> <head>, with BODY_FILE for the body.");
      return 2;
    }
    return report(checkWeakened(filesFromGit(base, head), bodyFile ? readFileSync(bodyFile, "utf8") : ""));
  }
  const repo = process.env.REPO;
  const number = process.env.PR_NUMBER;
  if (!repo || !number || !/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^\d+$/.test(number)) {
    console.error("test-weakened: set REPO (owner/name) and PR_NUMBER.");
    return 2;
  }
  const body = (JSON.parse(gh(["api", `repos/${repo}/pulls/${number}`])) as { body: string | null }).body ?? "";
  const files = (JSON.parse(gh(["api", "--paginate", "--slurp", `repos/${repo}/pulls/${number}/files?per_page=100`])) as ChangedFile[][]).flat();
  return report(checkWeakened(files, body));
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop() ?? "\0")) process.exit(main());
