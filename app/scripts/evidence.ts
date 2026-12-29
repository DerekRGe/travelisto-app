/**
 * Evidence tied to the commit (H.5). A manifest records what a local run proved and for which commit, and a check
 * refuses a manifest that does not belong to the pull request's head.
 *
 *   npm run evidence -- run <name> -- <command...>      run the command from app/, write docs/evidence/manifests/<name>.json
 *   npm run evidence -- check [--head <sha>] [--base <ref>] [files...]
 *
 * A manifest records: commit SHA, whether the tree was clean (changes under docs/evidence/ do not count), SHA-256 of
 * the Playwright config, Vitest config and package-lock.json, the git tree of fixtures/trips, the exact command, the
 * specs, projects, grep and worker count read from its arguments, node/npm/Playwright/Vitest versions, start and end
 * time, exit code and result, and (a Playwright run that was given `--reporter=list,json`; the JSON goes to the file
 * named by PLAYWRIGHT_JSON_OUTPUT_NAME, which `run` sets) the expected, unexpected, flaky (passed on a retry) and skipped
 * counts, and which tests were skipped (title, project, file:line, the skip reason when the spec gave one) and which were
 * flaky. A direct Vitest run (`vitest …`, `npx vitest …`, `npm test …`, `npm run test …`, with no --reporter of its own)
 * gets Vitest's JSON reporter added beside the default one, written to a temporary file, and records its file and test
 * counts (passed, failed, skipped). Any other command (`npm run check` is the build; a script that runs Vitest among other
 * steps) records no Vitest counts: parsing a mixed output is fragile, so it is not tried. `check` refuses a manifest that is dirty, or whose SHA is not the head, with
 * one exception: commits after the manifest's SHA that touch only docs/evidence/ are allowed, so a manifest can be
 * committed. With no files, `check` reads the manifests changed since --base, or all of them with no --base.
 *
 * Bound to the tree that was tested (Q.6, audit R8). `run` records a content identity of the tree (a SHA-256 over every tracked
 * or untracked-but-not-ignored file's path, mode and content, leaving out docs/evidence/ and what `--output <path>` declares
 * the command generates) and HEAD when the command starts AND again when it ends. `check` refuses a manifest whose HEAD moved
 * or whose tree identity changed during the run (the command edited, added or deleted a file, or something else did), whose
 * recorded start identity is not the content of the commit it names (so a manifest cannot be edited to claim another SHA), whose
 * run did not pass, that was recorded dirty, or that came from the older schema. A declared output may not be a tracked file.
 * Changes after the manifest's commit are judged by both sides of a rename. This is a process control, not an attestation: it
 * catches a change that is still there when the command ends, not one made and undone inside the run, and anyone who can edit the
 * manifest or this script can forge a record. The pull-request check runs the BASE branch's copy of this script.
 * A checkout that left that copy out (roadmap T.18) gets it from the API first: .github/actions/pr-scope, first step.
 *
 * Imports nothing but node: the pull-request workflow runs it with plain `node` and no install.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const MANIFEST_DIR = "docs/evidence/manifests";
const EVIDENCE_PREFIX = "docs/evidence/";

/** What the manifest knows about the tested tree (Q.6): a content identity at the start and at the end of the command. */
export type TreeRecord = {
  /** SHA-256 over every tracked or untracked-but-not-ignored file's path, mode and content, minus docs/evidence/ and the declared outputs. */
  start: string;
  end: string;
  changed: boolean;
  /** Files whose content, mode or presence differ between start and end (at most 20). */
  changedFiles: string[];
};

export type Manifest = {
  schema: 2;
  name: string;
  /** HEAD when the command started; `shaEnd` is HEAD when it ended. */
  sha: string;
  shaEnd: string;
  dirty: boolean;
  dirtyFiles: string[];
  tree: TreeRecord;
  /** Paths the command is meant to generate (declared with --output): left out of the tree identity. They must not be tracked files. */
  outputs: string[];
  /** The few environment facts that change what a run proves. Never a secret, a path or a name. */
  env: { platform: string; arch: string; ci: boolean; e2eWorkers: string | null; heavyLane: string | null };
  hashes: Record<string, string>;
  command: string[];
  commandLine: string;
  /** What `run` added to the command (Vitest's JSON reporter, for a direct Vitest run), with the report path left out. */
  addedArgs: string[];
  cwd: string;
  projects: string[];
  specs: string[];
  grep: string | null;
  workers: string | null;
  versions: Record<string, string>;
  startedAt: string;
  endedAt: string;
  exitCode: number;
  result: "pass" | "fail";
  playwright: PlaywrightStats | null;
  /** Only for a direct Vitest run (see the file comment); null otherwise. */
  vitest: VitestStats | null;
};

export type ReportedTest = { title: string; project: string; location: string; reason?: string };
export type PlaywrightStats = { expected: number; unexpected: number; flaky: number; skipped: number; skippedTests: ReportedTest[]; flakyTests: ReportedTest[] };
export type VitestStats = { files: { total: number; passed: number; failed: number; skipped: number }; tests: { total: number; passed: number; failed: number; skipped: number } };

const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const sha256 = (file: string): string => (existsSync(file) ? createHash("sha256").update(readFileSync(file)).digest("hex") : "(missing)");
const tryRun = (cmd: string, args: string[], cwd: string): string => {
  try {
    return execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "(unavailable)";
  }
};

/** Pull what is cheap to read from the command's arguments. */
export function parseArgs(command: string[]): Pick<Manifest, "projects" | "specs" | "grep" | "workers"> {
  const projects: string[] = [];
  const specs: string[] = [];
  let grep: string | null = null;
  let workers: string | null = null;
  const take = (i: number, flag: string): string | null => {
    const a = command[i];
    if (a === flag) return command[i + 1] ?? null;
    return a.startsWith(`${flag}=`) ? a.slice(flag.length + 1) : null;
  };
  command.forEach((a, i) => {
    const project = take(i, "--project");
    if (project) projects.push(project);
    grep = take(i, "--grep") ?? grep;
    workers = take(i, "--workers") ?? take(i, "--maxWorkers") ?? workers;
    if (/(^|\/)[^/\s]+\.(spec|test)\.[cm]?[jt]sx?$/.test(a)) specs.push(a);
  });
  return { projects, specs, grep, workers };
}

/** Left out of the tree identity: a manifest under docs/evidence/, and what the command is declared to generate. */
const excludedFrom = (outputs: string[]) => (file: string): boolean => file.startsWith(EVIDENCE_PREFIX) || outputs.some((o) => file === o || file.startsWith(`${o.replace(/\/$/, "")}/`));

/** Dirty means a change outside docs/evidence/ and the declared outputs (a manifest committed or waiting is not a change to what was tested). */
export function dirtyFiles(repo: string, outputs: string[] = []): string[] {
  const skip = excludedFrom(outputs);
  // Not through git(): its trim() would eat the leading space of " M file".
  return execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: repo, encoding: "utf8" })
    .split("\n")
    .filter(Boolean)
    .map((l) => l.slice(3).split(" -> ").pop() as string)
    .filter((f) => !skip(f));
}

const gitBlob = (repo: string, input: string | Buffer): string => execFileSync("git", ["hash-object", "--stdin"], { cwd: repo, input, encoding: "utf8" }).trim();

/**
 * What is in the working tree, by file: the git blob id of its content with its mode, for every tracked file that still exists
 * and every untracked file that is not ignored, except docs/evidence/ and the declared outputs. Content is hashed, not read from
 * the index, so an edit that was never staged counts.
 */
export function treeFiles(repo: string, outputs: string[] = []): Map<string, string> {
  const skip = excludedFrom(outputs);
  const list = (...args: string[]) => execFileSync("git", ["ls-files", "-z", ...args], { cwd: repo, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).split("\0").filter(Boolean);
  const deleted = new Set(list("--deleted"));
  const paths = [...new Set(list("--cached", "--others", "--exclude-standard"))].filter((f) => !deleted.has(f) && !skip(f));
  const files = new Map<string, string>();
  const plain: string[] = [];
  const modes = new Map<string, string>();
  for (const f of paths) {
    try {
      const st = lstatSync(join(repo, f));
      if (st.isDirectory()) continue; // a gitlink: not content of this repository
      if (st.isSymbolicLink()) files.set(f, `120000 ${gitBlob(repo, readlinkSync(join(repo, f)))}`);
      else {
        const mode = st.mode & 0o111 ? "100755" : "100644";
        if (/[\n\r]/.test(f)) files.set(f, `${mode} ${gitBlob(repo, readFileSync(join(repo, f)))}`);
        else {
          plain.push(f);
          modes.set(f, mode);
        }
      }
    } catch {
      /* gone since the listing: it is not part of the tree any more */
    }
  }
  const hashed = (list: string[]): string[] => execFileSync("git", ["hash-object", "--stdin-paths"], { cwd: repo, input: `${list.join("\n")}\n`, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).trim().split("\n");
  let blobs: string[] | null = null;
  try {
    if (plain.length) blobs = hashed(plain);
  } catch {
    blobs = null; // one file vanished mid-listing: hash them one by one
  }
  plain.forEach((f, i) => {
    try {
      files.set(f, `${modes.get(f)} ${blobs ? blobs[i] : hashed([f])[0]}`);
    } catch {
      /* gone */
    }
  });
  return files;
}

/** The same listing for a commit, so a manifest's recorded identity can be compared with the commit it names. */
export function commitFiles(repo: string, sha: string, outputs: string[] = []): Map<string, string> {
  const skip = excludedFrom(outputs);
  const files = new Map<string, string>();
  const out = execFileSync("git", ["ls-tree", "-r", "-z", sha], { cwd: repo, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  for (const entry of out.split("\0").filter(Boolean)) {
    const tab = entry.indexOf("\t");
    const [mode, type, blob] = entry.slice(0, tab).split(" ");
    const file = entry.slice(tab + 1);
    if (type !== "blob" || skip(file)) continue;
    files.set(file, `${mode === "100755" ? "100755" : mode === "120000" ? "120000" : "100644"} ${blob}`);
  }
  return files;
}

export const identityOf = (files: Map<string, string>): string =>
  createHash("sha256")
    .update([...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([f, v]) => `${f}\0${v}\n`).join(""))
    .digest("hex");

/** Files that differ between two listings (changed, added or removed), sorted, at most 20. */
export function changedBetween(a: Map<string, string>, b: Map<string, string>): string[] {
  const names = new Set([...a.keys(), ...b.keys()]);
  return [...names].filter((f) => a.get(f) !== b.get(f)).sort().slice(0, 20);
}

type PwTest = { projectName?: string; status?: string; annotations?: { type?: string; description?: string }[] };
type PwSpec = { title?: string; file?: string; line?: number; tests?: PwTest[] };
type PwSuite = { title?: string; file?: string; suites?: PwSuite[]; specs?: PwSpec[] };

export function readPlaywrightStats(file: string): Manifest["playwright"] {
  if (!existsSync(file)) return null;
  try {
    const report = JSON.parse(readFileSync(file, "utf8")) as { stats?: Record<string, number>; suites?: PwSuite[] };
    const s = report.stats;
    if (!s) return null;
    const skippedTests: ReportedTest[] = [];
    const flakyTests: ReportedTest[] = [];
    // A file's top suite is titled with its path; describe blocks nest under it.
    const walk = (suite: PwSuite, titles: string[]) => {
      for (const spec of suite.specs ?? [])
        for (const t of spec.tests ?? []) {
          if (t.status !== "skipped" && t.status !== "flaky") continue;
          const reason = t.annotations?.find((a) => a.type === "skip" || a.type === "fixme")?.description;
          const entry: ReportedTest = { title: [...titles, spec.title ?? ""].join(" › "), project: t.projectName ?? "", location: `${spec.file ?? suite.file ?? "?"}:${spec.line ?? "?"}`, ...(reason ? { reason } : {}) };
          (t.status === "skipped" ? skippedTests : flakyTests).push(entry);
        }
      for (const child of suite.suites ?? []) walk(child, [...titles, child.title ?? ""]);
    };
    for (const top of report.suites ?? []) walk(top, []);
    return { expected: s.expected ?? 0, unexpected: s.unexpected ?? 0, flaky: s.flaky ?? 0, skipped: s.skipped ?? 0, skippedTests, flakyTests };
  } catch {
    return null;
  }
}

/** The command with Vitest's JSON reporter added, when it is a direct Vitest run that chose no reporter; else null. */
export function withVitestJson(command: string[], report: string): string[] | null {
  const [a, b, c] = command;
  const direct = a === "vitest" || (a === "npx" && b === "vitest") || (a === "npm" && (b === "test" || b === "t" || (b === "run" && c === "test")));
  if (!direct || command.some((x) => x === "--reporter" || x.startsWith("--reporter=") || x === "--watch" || x === "-w")) return null;
  const extra = ["--reporter=default", "--reporter=json", `--outputFile.json=${report}`];
  // npm passes what follows `--` to the script (`vitest run`).
  return a === "npm" && !command.includes("--") ? [...command, "--", ...extra] : [...command, ...extra];
}

/**
 * A Playwright run given its own `--reporter` replaces the config's reporters, so the skip list (e2e/skip-reporter.ts)
 * would not print. Append it to that list. A command with no --reporter, or that is not Playwright, is returned as is.
 */
export function withSkipReporter(command: string[]): string[] {
  const skip = "./e2e/skip-reporter.ts";
  const isPlaywright = command.some((x) => /(^|\/)playwright$/.test(x) || x === "playwright") && command.includes("test");
  if (!isPlaywright) return command;
  return command.map((x, i) => {
    if (x.startsWith("--reporter=") && !x.includes("skip-reporter")) return `${x},${skip}`;
    if (i > 0 && command[i - 1] === "--reporter" && !x.includes("skip-reporter")) return `${x},${skip}`;
    return x;
  });
}

export function readVitestStats(file: string): VitestStats | null {
  if (!existsSync(file)) return null;
  try {
    const r = JSON.parse(readFileSync(file, "utf8")) as { numTotalTests?: number; numPassedTests?: number; numFailedTests?: number; numPendingTests?: number; numTodoTests?: number; testResults?: { status?: string }[] };
    const files = r.testResults ?? [];
    const passed = files.filter((f) => f.status === "passed").length;
    const failed = files.filter((f) => f.status === "failed").length;
    return {
      files: { total: files.length, passed, failed, skipped: files.length - passed - failed },
      tests: { total: r.numTotalTests ?? 0, passed: r.numPassedTests ?? 0, failed: r.numFailedTests ?? 0, skipped: (r.numPendingTests ?? 0) + (r.numTodoTests ?? 0) },
    };
  } catch {
    return null;
  }
}

/** `outputs` are paths the command is meant to generate; they must not be tracked files (that would hide a change to tested code). */
export function runEvidence(name: string, command: string[], opts: { repo?: string; cwd?: string; outputs?: string[] } = {}): Manifest {
  const cwd = opts.cwd ?? process.cwd();
  const repo = opts.repo ?? git(cwd, "rev-parse", "--show-toplevel");
  if (!/^[\w.-]+$/.test(name)) throw new Error(`The manifest name "${name}" may only hold letters, digits, dot, dash and underscore.`);
  const outputs = (opts.outputs ?? []).map((o) => o.replace(/^\.\//, "").replace(/\/$/, ""));
  const tracked = [...commitFiles(repo, "HEAD").keys()].filter((f) => excludedFrom(outputs)(f) && !f.startsWith(EVIDENCE_PREFIX));
  if (tracked.length) throw new Error(`--output names tracked files (${tracked.slice(0, 3).join(", ")}${tracked.length > 3 ? ", ..." : ""}): a declared output may not be part of the tested tree. Declare only what the command generates and git ignores or does not track.`);
  const sha = git(repo, "rev-parse", "HEAD");
  const dirty = dirtyFiles(repo, outputs);
  const treeAtStart = treeFiles(repo, outputs);
  const report = join(tmpdir(), `evidence-${process.pid}-${Date.now()}.json`);
  const vitestReport = join(tmpdir(), `evidence-vitest-${process.pid}-${Date.now()}.json`);
  const ran = withSkipReporter(withVitestJson(command, vitestReport) ?? command);
  const startedAt = new Date().toISOString();
  const run = spawnSync(ran[0], ran.slice(1), { cwd, stdio: "inherit", env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: report } });
  const endedAt = new Date().toISOString();
  if (run.error) {
    // The command never started (a misspelt program, or a whole command line passed as one word): no manifest, say why.
    process.stderr.write(`evidence: could not start ${JSON.stringify(command[0])}: ${run.error.message}. Pass the command as separate words: evidence run <name> -- npm run check\n`);
    process.exit(2);
  }
  const exitCode = run.status ?? 1;
  // Look again now that the command is over: it is proof for the tree it STARTED on only if that is the tree it ended on.
  const shaEnd = git(repo, "rev-parse", "HEAD");
  const treeAtEnd = treeFiles(repo, outputs);
  const changedFiles = changedBetween(treeAtStart, treeAtEnd);
  const app = join(repo, "app");
  const pkgVersion = (pkg: string): string => {
    try {
      return (JSON.parse(readFileSync(join(app, "node_modules", pkg, "package.json"), "utf8")) as { version: string }).version;
    } catch {
      return "(unavailable)";
    }
  };
  const manifest: Manifest = {
    schema: 2,
    name,
    sha,
    shaEnd,
    dirty: dirty.length > 0,
    dirtyFiles: dirty,
    tree: { start: identityOf(treeAtStart), end: identityOf(treeAtEnd), changed: shaEnd !== sha || changedFiles.length > 0 || identityOf(treeAtStart) !== identityOf(treeAtEnd), changedFiles },
    outputs,
    env: { platform: process.platform, arch: process.arch, ci: Boolean(process.env.CI), e2eWorkers: process.env.E2E_WORKERS ?? null, heavyLane: process.env.HEAVY_LANE ?? null },
    hashes: {
      "app/playwright.config.ts": sha256(join(app, "playwright.config.ts")),
      "app/vitest.config.ts": sha256(join(app, "vitest.config.ts")),
      "app/package-lock.json": sha256(join(app, "package-lock.json")),
      "fixtures/trips (git tree)": tryRun("git", ["rev-parse", "HEAD:fixtures/trips"], repo),
    },
    command,
    commandLine: command.join(" "),
    addedArgs: ran.slice(command.length).map((x) => (x.startsWith("--outputFile.json=") ? "--outputFile.json=<temporary file>" : x)),
    cwd: cwd.startsWith(repo) ? cwd.slice(repo.length + 1) || "." : cwd,
    ...parseArgs(command),
    versions: { node: process.version, npm: tryRun("npm", ["--version"], cwd), playwright: pkgVersion("@playwright/test"), vitest: pkgVersion("vitest") },
    startedAt,
    endedAt,
    exitCode,
    result: exitCode === 0 ? "pass" : "fail",
    playwright: readPlaywrightStats(report),
    vitest: readVitestStats(vitestReport),
  };
  rmSync(report, { force: true });
  rmSync(vitestReport, { force: true });
  const dir = join(repo, MANIFEST_DIR);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.json`), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

/** Problems with one manifest against the head commit; an empty list means it is acceptable. */
export function checkManifest(repo: string, file: string, head: string): string[] {
  let m: Manifest;
  try {
    m = JSON.parse(readFileSync(file, "utf8")) as Manifest;
  } catch (err) {
    return [`${file}: cannot read the manifest (${(err as Error).message}).`];
  }
  const problems: string[] = [];
  if (m.schema !== 2) return [`${file}: recorded by an older evidence script (schema ${m.schema}) that did not look at the tree again after the command, so it cannot show the tree did not change while it ran. Run the command again.`];
  if (m.shaEnd !== m.sha || !m.tree || m.tree.changed || m.tree.start !== m.tree.end) {
    const names = m.tree?.changedFiles?.length ? `: ${m.tree.changedFiles.slice(0, 5).join(", ")}${m.tree.changedFiles.length > 5 ? " and more" : ""}` : m.shaEnd !== m.sha ? ` (HEAD moved from ${m.sha.slice(0, 9)} to ${String(m.shaEnd).slice(0, 9)})` : "";
    problems.push(`${file}: the tree changed while the command ran${names}. A run only proves the tree it finished on if it started on the same one. Run the command again without touching files (declare what it generates with --output).`);
  }
  if (!m.dirty && m.sha) {
    // The recorded start identity must be the content of the commit it names: a manifest cannot be moved to another SHA.
    try {
      const outputs = m.outputs ?? [];
      const committed = commitFiles(repo, m.sha, outputs);
      if ([...committed.keys()].some((f) => !f.startsWith(EVIDENCE_PREFIX) && excludedFrom(outputs)(f))) problems.push(`${file}: a declared output is a tracked file in ${m.sha.slice(0, 9)}, which could hide a change to tested code.`);
      else if (identityOf(committed) !== m.tree?.start) problems.push(`${file}: the tree it recorded is not the tree of commit ${m.sha.slice(0, 9)} (a clean run at that commit would record the same content). Run the command again on the head.`);
    } catch {
      problems.push(`${file}: commit ${m.sha.slice(0, 9)} cannot be read here, so the tree the manifest recorded cannot be compared with it. Fetch the history, or run the command again on the head.`);
    }
  }
  if (m.dirty) problems.push(`${file}: recorded on a dirty tree (${m.dirtyFiles?.join(", ") || "changes outside docs/evidence/"}). Commit first, then run the command again.`);
  if (m.result !== "pass" || m.exitCode !== 0) problems.push(`${file}: the recorded run did not pass (exit ${m.exitCode}).`);
  if (!m.sha) return [...problems, `${file}: no commit SHA recorded.`];
  if (m.sha !== head) {
    let ahead: string[] | null = null;
    try {
      git(repo, "merge-base", "--is-ancestor", m.sha, head);
      // --no-renames: code moved into docs/evidence/ is listed under its old path too (as in pull-request.yml, audit R1).
      ahead = git(repo, "diff", "--name-only", "--no-renames", `${m.sha}..${head}`).split("\n").filter(Boolean);
    } catch {
      ahead = null;
    }
    if (ahead === null) problems.push(`${file}: recorded for commit ${m.sha.slice(0, 9)}, which is not an ancestor of the head ${head.slice(0, 9)}. Run the command again on the head.`);
    else {
      const outside = ahead.filter((f) => !f.startsWith(EVIDENCE_PREFIX));
      if (outside.length) problems.push(`${file}: recorded for commit ${m.sha.slice(0, 9)}, but the head ${head.slice(0, 9)} changed ${outside.slice(0, 3).join(", ")}${outside.length > 3 ? " and more" : ""} since. Only docs/evidence/ may change after a manifest's commit. Run the command again on the head.`);
    }
  }
  return problems;
}

function main(argv: string[]): number {
  const [mode, ...rest] = argv;
  const repo = git(process.cwd(), "rev-parse", "--show-toplevel");
  if (mode === "run") {
    const dash = rest.indexOf("--");
    const name = rest[0];
    if (!name || dash < 1 || dash === rest.length - 1) {
      console.error("Usage: evidence run <name> [--output <path>]... -- <command...>");
      return 2;
    }
    const outputs: string[] = [];
    for (let i = 1; i < dash; i++) {
      if (rest[i] === "--output" && rest[i + 1] && i + 1 < dash) outputs.push(rest[++i]);
      else {
        console.error(`evidence: unexpected "${rest[i]}" before "--". Usage: evidence run <name> [--output <path>]... -- <command...>`);
        return 2;
      }
    }
    let m: Manifest;
    try {
      m = runEvidence(name, rest.slice(dash + 1), { repo, outputs });
    } catch (err) {
      console.error(`evidence: ${(err as Error).message}`);
      return 2;
    }
    const verdict = m.dirty ? " (dirty tree: check will refuse it)" : m.tree.changed ? ` (the tree changed while the command ran: ${m.tree.changedFiles.slice(0, 5).join(", ") || "HEAD moved"}; check will refuse it)` : "";
    console.log(`\nManifest docs/evidence/manifests/${name}.json: ${m.result} at ${m.sha.slice(0, 9)}${verdict}.`);
    return m.exitCode;
  }
  if (mode === "check") {
    const flag = (f: string): string | undefined => (rest.includes(f) ? rest[rest.indexOf(f) + 1] : undefined);
    const head = flag("--head") ?? git(repo, "rev-parse", "HEAD");
    const base = flag("--base");
    const skip = new Set(["--head", "--base", head, base]);
    let files = rest.filter((a, i) => !a.startsWith("--") && !skip.has(a) && !(i > 0 && rest[i - 1].startsWith("--"))).map((f) => resolve(repo, f));
    if (!files.length) {
      const dir = join(repo, MANIFEST_DIR);
      const all = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => `${MANIFEST_DIR}/${f}`) : [];
      const changed = base ? new Set(git(repo, "diff", "--name-only", "--no-renames", "--diff-filter=AM", `${base}...${head}`).split("\n")) : null;
      files = all.filter((f) => !changed || changed.has(f)).map((f) => resolve(repo, f));
    }
    if (!files.length) {
      console.log("No evidence manifests to check.");
      return 0;
    }
    const problems = files.flatMap((f) => checkManifest(repo, f, head));
    for (const p of problems) console.error(p);
    if (!problems.length) console.log(`${files.length} manifest(s) match the head ${head.slice(0, 9)}.`);
    return problems.length ? 1 : 0;
  }
  console.error("Usage: evidence run <name> [--output <path>]... -- <command...> | evidence check [--head <sha>] [--base <ref>] [files...]");
  return 2;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop() ?? "\0")) process.exit(main(process.argv.slice(2)));
