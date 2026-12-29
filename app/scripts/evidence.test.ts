/** New code, so there is no old behaviour to fail first: each case is a manifest and a head, in a temporary git repository. */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkManifest, parseArgs, type Manifest, readPlaywrightStats, readVitestStats, runEvidence, withSkipReporter, withVitestJson } from "./evidence";

let repo = "";
const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
const commit = (file: string, text: string, message: string) => {
  mkdirSync(join(repo, file, ".."), { recursive: true });
  writeFileSync(join(repo, file), text);
  git("add", file);
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", message);
  return git("rev-parse", "HEAD");
};
const manifestFile = (name: string) => join(repo, "docs/evidence/manifests", `${name}.json`);

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "evidence-test-"));
  git("init", "-q", "-b", "main");
  commit("app/a.ts", "1", "first");
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe("evidence manifests", () => {
  it("records the commit, a clean tree and the command, and the check passes at the same commit", () => {
    const head = git("rev-parse", "HEAD");
    const m = runEvidence("current", [process.execPath, "-e", "0"], { repo, cwd: repo });
    expect(m).toMatchObject({ sha: head, dirty: false, result: "pass", exitCode: 0 });
    expect(m.commandLine).toContain("-e 0");
    expect(m.versions.node).toBe(process.version);
    expect(checkManifest(repo, manifestFile("current"), head)).toEqual([]);
  });

  it("records a failing command as a failed result, and the check refuses it", () => {
    const m = runEvidence("failing", [process.execPath, "-e", "process.exit(3)"], { repo, cwd: repo });
    expect(m).toMatchObject({ result: "fail", exitCode: 3 });
    expect(checkManifest(repo, manifestFile("failing"), git("rev-parse", "HEAD")).join()).toContain("did not pass");
  });

  it("passes after commits that touch only docs/evidence/ (the manifest's own commit)", () => {
    runEvidence("current", [process.execPath, "-e", "0"], { repo, cwd: repo });
    commit("docs/evidence/manifests/current.json", readJson("current"), "evidence");
    commit("docs/evidence/H.5/README.md", "x", "more evidence");
    expect(checkManifest(repo, manifestFile("current"), git("rev-parse", "HEAD"))).toEqual([]);
  });

  it("refuses a manifest from an older commit once code has changed", () => {
    const old = runEvidence("older", [process.execPath, "-e", "0"], { repo, cwd: repo });
    const head = commit("app/a.ts", "2", "code change");
    expect(old.sha).not.toBe(head);
    const problems = checkManifest(repo, manifestFile("older"), head);
    expect(problems.join()).toContain(`recorded for commit ${old.sha.slice(0, 9)}`);
    expect(problems.join()).toContain("app/a.ts");
    // and a fresh run on the new head passes
    runEvidence("older", [process.execPath, "-e", "0"], { repo, cwd: repo });
    expect(checkManifest(repo, manifestFile("older"), head)).toEqual([]);
  });

  it("refuses a manifest recorded on a dirty tree, but not one dirty only under docs/evidence/", () => {
    writeFileSync(join(repo, "app/a.ts"), "uncommitted");
    const dirty = runEvidence("dirty", [process.execPath, "-e", "0"], { repo, cwd: repo });
    expect(dirty.dirty).toBe(true);
    expect(dirty.dirtyFiles).toEqual(["app/a.ts"]);
    expect(checkManifest(repo, manifestFile("dirty"), git("rev-parse", "HEAD")).join()).toContain("dirty");
    git("checkout", "app/a.ts");
    // the manifest written above is an untracked file under docs/evidence/ and does not make a tree dirty
    expect(runEvidence("tidy", [process.execPath, "-e", "0"], { repo, cwd: repo }).dirty).toBe(false);
  });

  it("refuses a manifest whose commit is not an ancestor of the head", () => {
    commit("app/a.ts", "2", "second");
    const m = runEvidence("branchy", [process.execPath, "-e", "0"], { repo, cwd: repo });
    git("checkout", "-q", "-b", "other", "HEAD~1");
    const head = commit("app/b.ts", "b", "other branch");
    expect(checkManifest(repo, manifestFile("branchy"), head).join()).toContain(`recorded for commit ${m.sha.slice(0, 9)}`);
  });
});

/**
 * Q.6 (audit R8): evidence is bound to the tree that was actually tested. `run` is started as a real subprocess with a
 * deferred command (it waits for a file the test creates), and the test changes the repository while it waits.
 */
describe("a change while the command runs (Q.6)", () => {
  const SCRIPT = join(import.meta.dirname, "evidence.ts");
  let side = "";
  beforeEach(() => {
    side = mkdtempSync(join(tmpdir(), "evidence-side-"));
  });
  afterEach(() => rmSync(side, { recursive: true, force: true }));

  const waitFor = async (what: string, cond: () => boolean) => {
    const t = Date.now();
    while (!cond()) {
      if (Date.now() - t > 20_000) throw new Error(`timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  };
  const read = (name: string) => JSON.parse(readJson(name)) as Manifest;

  /** `evidence run` of a command that waits for `go`; `during` runs between the command's start and its end. */
  async function deferredRun(name: string, during: () => void, extra: string[] = [], opts: { exit?: number } = {}): Promise<Manifest> {
    const started = join(side, "started");
    const go = join(side, "go");
    const wait = `const fs = require("node:fs"); fs.writeFileSync(${JSON.stringify(started)}, ""); while (!fs.existsSync(${JSON.stringify(go)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25); process.exit(${opts.exit ?? 0})`;
    const proc = spawn(process.execPath, [SCRIPT, "run", name, ...extra, "--", process.execPath, "-e", wait], { cwd: repo, stdio: "ignore" });
    const exited = new Promise<number | null>((r) => proc.on("exit", (code) => r(code)));
    try {
      await waitFor("the command to start", () => existsSync(started));
      during();
    } finally {
      writeFileSync(go, "");
    }
    await exited;
    return read(name);
  }
  const headSha = () => git("rev-parse", "HEAD");
  const problems = (name: string, head = headSha()) => checkManifest(repo, manifestFile(name), head);

  it("a tracked file edited during the command: the manifest is not clean proof for the original SHA or any other", async () => {
    const original = headSha();
    const m = await deferredRun("edited", () => writeFileSync(join(repo, "app/a.ts"), "changed while the command ran"));
    expect(m).toMatchObject({ sha: original, dirty: false, result: "pass", exitCode: 0 });
    expect(m.tree.changed).toBe(true);
    expect(m.tree.changedFiles).toEqual(["app/a.ts"]);
    expect(problems("edited", original).join()).toContain("changed while the command ran");
    // The same edit committed afterwards is a different SHA: the manifest still does not qualify for it.
    const next = commit("app/a.ts", "changed while the command ran", "the edit");
    expect(problems("edited", next).join()).toMatch(/changed while the command ran|app\/a\.ts/);
  }, 30_000);

  it("a new untracked file during the command also invalidates it", async () => {
    await deferredRun("added", () => writeFileSync(join(repo, "app/new.ts"), "x"));
    expect(problems("added").join()).toContain("changed while the command ran");
    expect(read("added").tree.changedFiles).toEqual(["app/new.ts"]);
  }, 30_000);

  it("a commit made during the command (HEAD moved) invalidates it for the old and the new SHA", async () => {
    const original = headSha();
    const m = await deferredRun("moved", () => commit("app/a.ts", "2", "during"));
    expect(m.sha).toBe(original);
    expect(m.shaEnd).not.toBe(original);
    expect(problems("moved", original).join()).toContain("changed while the command ran");
    expect(problems("moved", m.shaEnd).join()).toContain("changed while the command ran");
  }, 30_000);

  it("a tracked file deleted during the command invalidates it", async () => {
    await deferredRun("deleted", () => rmSync(join(repo, "app/a.ts")));
    expect(read("deleted").tree.changedFiles).toEqual(["app/a.ts"]);
    expect(problems("deleted").join()).toContain("changed while the command ran");
  }, 30_000);

  it("a declared output and a gitignored file may be written during the command; docs/evidence/ may too", async () => {
    commit(".gitignore", "cache/\n", "ignore");
    const m = await deferredRun(
      "outputs",
      () => {
        mkdirSync(join(repo, "cache"), { recursive: true });
        writeFileSync(join(repo, "cache/x"), "ignored");
        mkdirSync(join(repo, "out"), { recursive: true });
        writeFileSync(join(repo, "out/report.json"), "declared");
        mkdirSync(join(repo, "docs/evidence/Q.6"), { recursive: true });
        writeFileSync(join(repo, "docs/evidence/Q.6/note.txt"), "evidence");
      },
      ["--output", "out"],
    );
    expect(m.outputs).toEqual(["out"]);
    expect(m.tree.changed).toBe(false);
    expect(problems("outputs")).toEqual([]);
  }, 30_000);

  it("an undeclared generated file outside .gitignore is a change: declare it with --output", async () => {
    await deferredRun("undeclared", () => {
      mkdirSync(join(repo, "out"), { recursive: true });
      writeFileSync(join(repo, "out/report.json"), "x");
    });
    expect(problems("undeclared").join()).toContain("changed while the command ran");
  }, 30_000);

  it("an output that is a tracked file is refused up front: it could hide a change to tested code", () => {
    const run = spawnSync(process.execPath, [SCRIPT, "run", "tracked-output", "--output", "app", "--", process.execPath, "-e", "0"], { cwd: repo, encoding: "utf8" });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("tracked");
  });

  it("a failing exit status is recorded, and an edit during a failing run adds the tree problem too", async () => {
    const m = await deferredRun("failedit", () => writeFileSync(join(repo, "app/a.ts"), "x"), [], { exit: 4 });
    expect(m).toMatchObject({ exitCode: 4, result: "fail" });
    const p = problems("failedit").join("\n");
    expect(p).toContain("did not pass");
    expect(p).toContain("changed while the command ran");
  }, 30_000);

  it("records the selection and the environment beside the tree identity", async () => {
    const m = await deferredRun("meta", () => undefined);
    expect(m.tree.start).toMatch(/^[0-9a-f]{64}$/);
    expect(m.tree.end).toBe(m.tree.start);
    expect(m.shaEnd).toBe(m.sha);
    expect(m.env).toMatchObject({ platform: process.platform, arch: process.arch });
    expect(m).toHaveProperty("projects");
    expect(m).toHaveProperty("specs");
    expect(m).toHaveProperty("grep");
    expect(m).toHaveProperty("workers");
    expect(problems("meta")).toEqual([]);
  }, 30_000);

  it("a manifest edited to claim another commit's SHA does not match that commit's tree", () => {
    const first = headSha();
    runEvidence("forged", [process.execPath, "-e", "0"], { repo, cwd: repo });
    const second = commit("app/a.ts", "2", "code change");
    const m = read("forged");
    writeFileSync(manifestFile("forged"), JSON.stringify({ ...m, sha: second, shaEnd: second }));
    expect(m.sha).toBe(first);
    expect(problems("forged", second).join()).toContain("not the tree of commit");
  });

  it("a manifest from the older schema, which never rechecked the tree, is refused", () => {
    runEvidence("old", [process.execPath, "-e", "0"], { repo, cwd: repo });
    const m = read("old") as unknown as Record<string, unknown>;
    delete m.tree;
    delete m.shaEnd;
    writeFileSync(manifestFile("old"), JSON.stringify({ ...m, schema: 1 }));
    expect(problems("old").join()).toContain("older evidence script");
  });

  it("code renamed into docs/evidence/ after the manifest's commit is a change to code, not evidence (both sides count)", () => {
    commit("app/b.ts", Array.from({ length: 30 }, (_, i) => `export const b${i} = ${i};`).join("\n"), "b");
    runEvidence("renamed", [process.execPath, "-e", "0"], { repo, cwd: repo });
    mkdirSync(join(repo, "docs/evidence"), { recursive: true });
    git("mv", "app/b.ts", "docs/evidence/b.txt");
    git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "move code into evidence");
    expect(problems("renamed").join()).toContain("app/b.ts");
  });
});

describe("reading the command", () => {
  it("finds projects, specs, grep and workers", () => {
    expect(parseArgs(["npx", "playwright", "test", "e2e/a.spec.ts", "--grep", "@core", "--workers=1", "--project=desktop"])).toEqual({ projects: ["desktop"], specs: ["e2e/a.spec.ts"], grep: "@core", workers: "1" });
    expect(parseArgs(["npx", "vitest", "run", "--project", "unit", "scripts/x.test.ts", "--maxWorkers=2"])).toEqual({ projects: ["unit"], specs: ["scripts/x.test.ts"], grep: null, workers: "2" });
  });
});

/** H.5 review fix: which tests were skipped or flaky, and Vitest's counts. Fixture reports in the shape each tool writes. */
describe("what the run reports", () => {
  const fixture = (name: string, body: unknown) => {
    const f = join(repo, name);
    writeFileSync(f, JSON.stringify(body));
    return f;
  };
  const pwTest = (projectName: string, status: string, annotations: object[] = []) => ({ projectName, status, annotations, results: [] });

  it("lists each skipped Playwright test (title, project, file:line, reason) and each flaky one", () => {
    const report = fixture("pw.json", {
      stats: { expected: 3, unexpected: 0, flaky: 1, skipped: 2 },
      suites: [
        {
          title: "e2e/offline.spec.ts",
          file: "e2e/offline.spec.ts",
          specs: [{ title: "a spend saved offline syncs", file: "e2e/offline.spec.ts", line: 39, tests: [pwTest("desktop", "expected"), pwTest("mobile", "skipped", [{ type: "skip", description: "reads IndexedDB directly" }])] }],
          suites: [{ title: "the outbox", file: "e2e/offline.spec.ts", specs: [{ title: "moves to IndexedDB", file: "e2e/offline.spec.ts", line: 72, tests: [pwTest("mobile", "skipped"), pwTest("desktop", "flaky")] }] }],
        },
        { title: "e2e/family.spec.ts", file: "e2e/family.spec.ts", specs: [{ title: "reads the plan", file: "e2e/family.spec.ts", line: 29, tests: [pwTest("desktop", "expected")] }] },
      ],
    });
    expect(readPlaywrightStats(report)).toEqual({
      expected: 3,
      unexpected: 0,
      flaky: 1,
      skipped: 2,
      skippedTests: [
        { title: "a spend saved offline syncs", project: "mobile", location: "e2e/offline.spec.ts:39", reason: "reads IndexedDB directly" },
        { title: "the outbox › moves to IndexedDB", project: "mobile", location: "e2e/offline.spec.ts:72" },
      ],
      flakyTests: [{ title: "the outbox › moves to IndexedDB", project: "desktop", location: "e2e/offline.spec.ts:72" }],
    });
  });

  it("reads Vitest's file and test counts from its JSON report", () => {
    const report = fixture("vitest.json", {
      numTotalTests: 12,
      numPassedTests: 8,
      numFailedTests: 1,
      numPendingTests: 2,
      numTodoTests: 1,
      testResults: [{ status: "passed" }, { status: "failed" }, { status: "skipped" }],
    });
    expect(readVitestStats(report)).toEqual({ files: { total: 3, passed: 1, failed: 1, skipped: 1 }, tests: { total: 12, passed: 8, failed: 1, skipped: 3 } });
    expect(readVitestStats(join(repo, "missing.json"))).toBeNull();
  });

  it("adds Vitest's JSON reporter only to a direct Vitest run that chose no reporter", () => {
    const extra = ["--reporter=default", "--reporter=json", "--outputFile.json=/r.json"];
    expect(withVitestJson(["npx", "vitest", "run", "scripts/x.test.ts"], "/r.json")).toEqual(["npx", "vitest", "run", "scripts/x.test.ts", ...extra]);
    expect(withVitestJson(["npm", "test"], "/r.json")).toEqual(["npm", "test", "--", ...extra]);
    expect(withVitestJson(["npm", "run", "test", "--", "--project", "unit"], "/r.json")).toEqual(["npm", "run", "test", "--", "--project", "unit", ...extra]);
    expect(withVitestJson(["npm", "run", "check"], "/r.json")).toBeNull(); // the build: not a Vitest run
    expect(withVitestJson(["npx", "playwright", "test"], "/r.json")).toBeNull();
    expect(withVitestJson(["npx", "vitest", "run", "--reporter=dot"], "/r.json")).toBeNull(); // its own reporter is kept
  });

  it("a direct Vitest run records its counts in the manifest; another command records none", () => {
    // A stand-in `npx`: writes a Vitest-shaped report to the --outputFile.json it was given.
    const bin = join(repo, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "npx"), `#!/bin/sh\nfor a in "$@"; do case "$a" in --outputFile.json=*) printf '%s' '{"numTotalTests":2,"numPassedTests":1,"numFailedTests":0,"numPendingTests":1,"numTodoTests":0,"testResults":[{"status":"passed"}]}' > "\${a#--outputFile.json=}";; esac; done\n`, { mode: 0o755 });
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      const m = runEvidence("vitest-run", ["npx", "vitest", "run", "scripts/x.test.ts"], { repo, cwd: repo });
      expect(m.vitest).toEqual({ files: { total: 1, passed: 1, failed: 0, skipped: 0 }, tests: { total: 2, passed: 1, failed: 0, skipped: 1 } });
      expect(m.commandLine).toBe("npx vitest run scripts/x.test.ts");
      expect(m.addedArgs).toEqual(["--reporter=default", "--reporter=json", "--outputFile.json=<temporary file>"]);
    } finally {
      process.env.PATH = path;
    }
    expect(runEvidence("other", [process.execPath, "-e", "0"], { repo, cwd: repo })).toMatchObject({ vitest: null, addedArgs: [] });
  });
});

function readJson(name: string): string {
  return execFileSync("cat", [manifestFile(name)], { encoding: "utf8" });
}

describe("withSkipReporter", () => {
  it("appends the skip reporter to a Playwright run's own --reporter, in either spelling, once", () => {
    expect(withSkipReporter(["npx", "playwright", "test", "--reporter=list,json"])).toEqual(["npx", "playwright", "test", "--reporter=list,json,./e2e/skip-reporter.ts"]);
    expect(withSkipReporter(["npx", "playwright", "test", "--reporter", "json"])).toEqual(["npx", "playwright", "test", "--reporter", "json,./e2e/skip-reporter.ts"]);
    const once = withSkipReporter(["npx", "playwright", "test", "--reporter=list,json"]);
    expect(withSkipReporter(once)).toEqual(once);
  });
  it("leaves a run with no --reporter, and anything not Playwright, alone", () => {
    expect(withSkipReporter(["npx", "playwright", "test", "x.spec.ts"])).toEqual(["npx", "playwright", "test", "x.spec.ts"]);
    expect(withSkipReporter(["npx", "vitest", "run", "--reporter=json"])).toEqual(["npx", "vitest", "run", "--reporter=json"]);
  });
});
