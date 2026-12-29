/** The nightly browser run's decisions (roadmap T.11), with GitHub and `gh` played by plain functions. */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { carrySkips, fileNight, findLastFull, firstFullRun, FULL_STEP, isDue, ISSUE_INTRO, ISSUE_TITLE, longSkipped, nightText, readNight, REPORTER, type Step, suiteRan, type WorkflowRun } from "./nightly";

const run = (id: number, head_sha: string): WorkflowRun => ({ id, head_sha, html_url: `https://github.example/runs/${id}`, created_at: "2026-12-25T17:00:00Z" });
/** A run's steps: the suite ended with `suite`, and the mark of a full run is there with `mark` (absent when null). */
const steps = (suite: string | null, mark: string | null): Step[] => [{ name: "Is a run due?", conclusion: "success" }, { name: "Full browser suite", conclusion: suite }, ...(mark ? [{ name: FULL_STEP, conclusion: mark }] : [])];

describe("is a nightly run due?", () => {
  // Newest first, as GitHub lists them.
  const runs = [run(9, "ccc"), run(8, "ccc"), run(7, "bbb"), run(6, "aaa")];
  const all: Record<number, Step[]> = {
    9: steps(null, null), // this run, still going
    8: steps("skipped", "skipped"), // a night that found nothing new
    7: steps("failure", "success"), // tests failed, and the suite ran to its end
    6: steps("success", "success"),
  };
  const last = (list = runs, of = all) => firstFullRun(list, 9, (id) => of[id] ?? []);

  it("the last full run is the newest with the mark, whether its tests passed or failed: not this run, not a skipped night", async () => {
    expect((await last())?.id).toBe(7);
  });

  it.each([
    ["was cancelled", steps("cancelled", "skipped")],
    ["failed without running to its end (its server did not start)", steps("failure", "skipped")],
    ["never reached the suite (the install failed)", [{ name: "Is a run due?", conclusion: "success" }]],
  ])("a run that %s is not a full run, so the one before it counts", async (_what, of) => {
    expect((await last(runs, { ...all, 7: of }))?.id).toBe(6);
  });

  it("no commit since the last full run: not due, so no browser starts", async () => {
    expect(isDue(true, "bbb", await last())).toBe(false);
  });

  it("a new commit, or no full run yet, makes the night due; so a night the Mac was off is made up", async () => {
    expect(isDue(true, "ccc", await last())).toBe(true);
    expect(isDue(true, "ccc", undefined)).toBe(true);
  });

  it("a run started by hand is always due", async () => {
    expect(isDue(false, "bbb", await last())).toBe(true);
  });

  it("after any number of quiet nights the commit's full run is still found: its runs are asked oldest first, and few are asked", async () => {
    // One commit: a full run, then 150 nights that found nothing new. Newest first, as GitHub lists them.
    const quiet = Array.from({ length: 150 }, (_, i) => run(1000 - i, "bbb"));
    const ofHead = [...quiet, run(7, "bbb")];
    let asked = 0;
    const found = await firstFullRun([...ofHead].reverse(), 2000, (id) => {
      asked++;
      return id === 7 ? steps("success", "success") : steps("skipped", "skipped");
    });
    expect(found?.id).toBe(7);
    expect(asked).toBe(1);
    expect(isDue(true, "bbb", found)).toBe(false);
  });
});

describe("asking GitHub for the last full run", () => {
  /** A stand-in for the runner image's `gh`: the runs API with `--jq` printing an object a line, the jobs API, and no `--slurp`. */
  const github = (o: { ofHead: WorkflowRun[]; latest: WorkflowRun[]; full: number[] }) => {
    const calls: string[][] = [];
    const gh = (args: string[]) => {
      calls.push(args);
      if (args.includes("--slurp")) return { ok: false, out: "unknown flag: --slurp" };
      const url = args.find((a) => a.startsWith("repos/")) ?? "";
      if (url.includes("/jobs")) return { ok: true, out: JSON.stringify(o.full.includes(Number(url.split("/")[5])) ? steps("failure", "success") : steps("skipped", "skipped")) };
      const list = url.includes("head_sha=bbb") ? o.ofHead : url.includes("head_sha=") ? [] : o.latest;
      return { ok: true, out: list.map((r) => JSON.stringify(r)).join("\n") };
    };
    return { gh, calls };
  };
  const where = { repo: "o/r", branch: "main", thisRun: 99 };

  it("finds the head commit's own full run behind its quiet nights, so the night is not due", async () => {
    const g = github({ ofHead: [run(12, "bbb"), run(11, "bbb"), run(10, "bbb")], latest: [], full: [10] });
    const last = await findLastFull(g.gh, { ...where, sha: "bbb" });
    expect(last?.id).toBe(10);
    expect(isDue(true, "bbb", last)).toBe(false);
    // The runs of the commit are read through every page; the branch's latest runs were not needed.
    expect(g.calls[0]).toContain("--paginate");
    expect(g.calls.filter((c) => c.some((a) => a.includes("/runs?") && !a.includes("head_sha")))).toEqual([]);
  });

  it("with no full run of the head commit, answers the newest full run of any commit: the night is due, and carries that run's record on", async () => {
    const g = github({ ofHead: [], latest: [run(12, "bbb"), run(11, "bbb"), run(10, "bbb")], full: [10] });
    const last = await findLastFull(g.gh, { ...where, sha: "ccc" });
    expect(last?.id).toBe(10);
    expect(isDue(true, "ccc", last)).toBe(true);
  });

  it("a gh that fails is thrown, for the caller to run the suite", async () => {
    await expect(findLastFull(() => ({ ok: false, out: "HTTP 500" }), { ...where, sha: "bbb" })).rejects.toThrow("HTTP 500");
  });
});

describe("did the suite run to its end?", () => {
  it("yes when tests ran and nothing failed outside them, whether they passed or failed", () => {
    expect(suiteRan({ stats: { expected: 160, unexpected: 2, flaky: 1 }, errors: [] })).toBe(true);
    expect(suiteRan({ stats: { expected: 0, unexpected: 3 } })).toBe(true);
  });

  it.each([
    ["there is no report", null],
    ["no test ran", { stats: { expected: 0, unexpected: 0, flaky: 0 }, errors: [] }],
    ["something failed outside the tests, such as the server not starting", { stats: { expected: 5 }, errors: [{ message: "Process from config.webServer exited early" }] }],
  ])("no when %s", (_what, report) => {
    expect(suiteRan(report)).toBe(false);
  });
});

const spec = (title: string, line: number, ...statuses: [string, string][]) => ({ title, file: "family.spec.ts", line, tests: statuses.map(([projectName, status]) => ({ projectName, status })) });
const report = {
  stats: { expected: 1, unexpected: 1, flaky: 1 },
  suites: [{
    title: "family.spec.ts",
    specs: [spec("adds a person", 10, ["mobile", "expected"]), spec("removes a person", 20, ["mobile", "unexpected"])],
    suites: [{
      title: "on a wide screen",
      specs: [
        spec("shows the sidebar", 30, ["mobile", "skipped"], ["desktop", "flaky"]),
        spec("needs a photo", 40, ["mobile", "skipped"], ["desktop", "skipped"]),
      ],
    }],
  }],
};

describe("reading a night's report", () => {
  const night = readNight(report);

  it("names what failed and what passed only on a retry, each with its project", () => {
    expect(night.failed).toEqual([{ id: "family.spec.ts › removes a person", where: "family.spec.ts:20", title: "removes a person", project: "mobile" }]);
    expect(night.flaky.map((t) => [t.where, t.project])).toEqual([["family.spec.ts:30", "desktop"]]);
  });

  it("a test counts as skipped only when every project that has it skipped it; its name carries its describe blocks, not its line", () => {
    expect(night.skippedEverywhere.map((t) => t.id)).toEqual(["family.spec.ts › on a wide screen › needs a photo"]);
  });

  it("an empty or missing report names nothing", () => {
    expect(readNight({})).toEqual({ failed: [], flaky: [], skippedEverywhere: [] });
  });
});

describe("tests skipped for 14 days in a row", () => {
  it("a test still skipped keeps the day its stretch began; a new one starts today; one that ran drops out", () => {
    expect(carrySkips({ a: "2026-12-25", gone: "2026-11-24" }, ["a", "b"], "2027-01-03")).toEqual({ a: "2026-12-25", b: "2027-01-03" });
  });

  it("a test that ran once starts again from nothing", () => {
    const afterItRan = carrySkips({ a: "2026-12-25" }, [], "2027-01-03");
    expect(carrySkips(afterItRan, ["a"], "2027-01-13")).toEqual({ a: "2027-01-13" });
  });

  it("with no earlier record, or a record dated in the future, every stretch starts today", () => {
    expect(carrySkips(null, ["a"], "2027-01-03")).toEqual({ a: "2027-01-03" });
    expect(carrySkips({ a: "2027-01-25" }, ["a"], "2027-01-03")).toEqual({ a: "2027-01-03" });
  });

  it("lists a test on its fourteenth day, not before", () => {
    const since = { a: "2026-12-25", b: "2026-12-26" };
    expect(longSkipped(since, "2027-01-07")).toEqual([]);
    expect(longSkipped(since, "2027-01-08")).toEqual([{ id: "a", since: "2026-12-25" }]);
  });
});

describe("the issue", () => {
  const night = readNight(report);
  const text = nightText({ outcome: "failed", day: "2027-01-08", sha: "abcdef0123456789", runUrl: "https://github.example/runs/9", night, long: [{ id: "x.spec.ts › old", since: "2026-12-25" }] });
  /** A stand-in for `gh`: answers the search with `open`, and records every call. */
  const fakeGh = (open: { number: number; title: string; author: { login: string } }[]) => {
    const calls: { args: string[]; input?: string }[] = [];
    const gh = (args: string[], input?: string) => {
      calls.push({ args, input });
      return { ok: true, out: args[1] === "list" ? JSON.stringify(open) : "" };
    };
    return { gh, calls };
  };

  it("a night's text names the commit, the run, each failed test, the retried ones and the long-skipped ones", () => {
    expect(text).toContain("**2027-01-08, commit abcdef0** ([the run](https://github.example/runs/9))");
    expect(text).toContain("1 test failed:\n- `family.spec.ts:20` removes a person (mobile)");
    expect(text).toContain("1 test passed only on a retry:\n- `family.spec.ts:30` shows the sidebar (desktop)");
    expect(text).toContain("Skipped in every project for 14 days or more:\n- x.spec.ts › old (since 2026-12-25)");
  });

  it("a run that failed before the suite finished says so instead of listing nothing", () => {
    expect(nightText({ outcome: "failed", day: "2027-01-08", sha: "abcdef0", runUrl: "u", night: null, long: [] })).toContain("failed before the suite finished");
  });

  const author = { login: REPORTER };

  it("the first failing night opens the issue", () => {
    const { gh, calls } = fakeGh([]);
    expect(fileNight(gh, "failed", text)).toBe("opened");
    expect(calls[1].args).toEqual(["issue", "create", "--title", ISSUE_TITLE, "--body-file", "-"]);
    expect(calls[1].input).toBe(`${ISSUE_INTRO}\n\n${text}`);
  });

  it("a second failing night adds a comment to the open issue and opens no other", () => {
    // The search also matches titles that only contain the words: the exact title decides, and the oldest wins.
    const { gh, calls } = fakeGh([{ number: 31, title: `Re: ${ISSUE_TITLE}`, author }, { number: 44, title: ISSUE_TITLE, author }, { number: 40, title: ISSUE_TITLE, author }]);
    expect(fileNight(gh, "failed", text)).toBe("added");
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual({ args: ["issue", "comment", "40", "--body-file", "-"], input: text });
  });

  it("an issue a person opened with the same title is not the workflow's: a failing night opens its own", () => {
    const { gh, calls } = fakeGh([{ number: 12, title: ISSUE_TITLE, author: { login: "github-actions" } }]);
    expect(fileNight(gh, "failed", text)).toBe("opened");
    expect(calls[0].args.join(" ")).toContain(`author:${REPORTER}`);
    expect(calls[1].args[1]).toBe("create");
  });

  it("a passing night adds to an open issue, and opens none", () => {
    const passed = nightText({ outcome: "passed", day: "2027-01-09", sha: "abcdef0", runUrl: "u", night, long: [] });
    expect(passed).toContain("The full suite passed.");
    expect(fileNight(fakeGh([{ number: 40, title: ISSUE_TITLE, author }]).gh, "passed", passed)).toBe("added");
    const none = fakeGh([]);
    expect(fileNight(none.gh, "passed", passed)).toBe("nothing");
    expect(none.calls).toHaveLength(1);
  });

  it("a gh that fails is an error, not a silent night", () => {
    expect(() => fileNight(() => ({ ok: false, out: "HTTP 403" }), "failed", text)).toThrow("HTTP 403");
  });
});

describe("as the workflow runs it", () => {
  let dir = "";
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const node = (args: string[], env: Record<string, string> = {}) => spawnSync(process.execPath, [join(import.meta.dirname, "nightly.ts"), ...args], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", ...env } });

  it("plain Node runs the file with nothing installed, and `skipped` carries the last run's record into this one's", () => {
    dir = mkdtempSync(join(tmpdir(), "nightly-test-"));
    writeFileSync(join(dir, "report.json"), JSON.stringify(report));
    writeFileSync(join(dir, "skipped.json"), JSON.stringify({ since: { "family.spec.ts › on a wide screen › needs a photo": "2020-01-01" } }));
    const r = node(["skipped", join(dir, "report.json"), dir, join(dir, "out.json")], { GITHUB_STEP_SUMMARY: join(dir, "summary.md"), GITHUB_OUTPUT: join(dir, "output") });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(readFileSync(join(dir, "output"), "utf8")).toBe("full=true\n");
    expect(JSON.parse(readFileSync(join(dir, "out.json"), "utf8"))).toEqual({ since: { "family.spec.ts › on a wide screen › needs a photo": "2020-01-01" } });
    expect(r.stdout).toContain("::warning title=Skipped for 14 days::family.spec.ts › on a wide screen › needs a photo has been skipped in every project since 2020-01-01");
    expect(readFileSync(join(dir, "summary.md"), "utf8")).toContain("- family.spec.ts › on a wide screen › needs a photo (since 2020-01-01)");
    expect(readFileSync(join(dir, "summary.md"), "utf8")).toContain("1 test passed only on a retry:\n- `family.spec.ts:30` shows the sidebar (desktop)");
  });

  it("a suite that did not run to its end is not a full run: nothing is recorded, so the last record stands", () => {
    dir = mkdtempSync(join(tmpdir(), "nightly-test-"));
    writeFileSync(join(dir, "report.json"), JSON.stringify({ stats: { expected: 0 }, errors: [{ message: "the server did not start" }], suites: report.suites }));
    for (const reportFile of [join(dir, "report.json"), join(dir, "no-such-report.json")]) {
      const r = node(["skipped", reportFile, dir, join(dir, "out.json")], { GITHUB_OUTPUT: join(dir, "output") });
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("this is not a full run");
      expect(existsSync(join(dir, "out.json"))).toBe(false);
    }
    expect(readFileSync(join(dir, "output"), "utf8")).toBe("full=false\nfull=false\n");
  });

  it("a wrong command prints the usage and fails", () => {
    dir = mkdtempSync(join(tmpdir(), "nightly-test-"));
    const r = node(["report", "failed"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("Usage: node scripts/nightly.ts");
  });
});
