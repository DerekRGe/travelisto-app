import { describe, expect, it } from "vitest";
import { type ApiRun, appFiles, checkKind, guardLabelRun, pullRuns, type RunInfo, ranChecks, runOfPull } from "./pr-kind";

const page = (patch: string) => ({ filename: "app/src/pages/Packing.tsx", patch });
const withSwitch = page('@@ -1,2 +1,4 @@\n+const on = useSwitch("packing");\n context');
const withoutSwitch = page("@@ -1,2 +1,4 @@\n+const a = 1;\n context");
const docs = { filename: "docs/roadmap.md", patch: "@@\n+x" };

describe("fix or feature on a pull request", () => {
  it("fails with neither label, saying how to add one", () => {
    const r = checkKind(["docs"], [docs]);
    expect(r.ok).toBe(false);
    expect(r.problems[0]).toContain("--add-label");
    expect(r.problems[0]).toContain("re-run this check");
  });

  it("fails with both labels", () => {
    const r = checkKind(["fix", "feature"], [docs]);
    expect(r.ok).toBe(false);
    expect(r.kind).toBeNull();
    expect(r.problems[0]).toContain("both");
  });

  it("passes a fix, with or without app changes and a switch", () => {
    expect(checkKind(["fix"], [withoutSwitch]).ok).toBe(true);
    expect(checkKind(["fix"], [docs]).kind).toBe("fix");
  });

  it("passes a feature whose changed page adds a switch", () => {
    expect(checkKind(["feature"], [withSwitch, docs])).toEqual({ ok: true, kind: "feature", problems: [] });
  });

  it("fails a feature that changes a page and adds no switch, saying how to fix it", () => {
    const r = checkKind(["feature"], [withoutSwitch]);
    expect(r.ok).toBe(false);
    expect(r.problems[0]).toContain('useSwitch("<name>")');
    expect(r.problems[0]).toContain("swap the label to `fix`");
  });

  it("does not count a switch that is only mentioned, removed or in a diff header", () => {
    expect(checkKind(["feature"], [page('@@\n-const on = useSwitch("old");\n context')]).ok).toBe(false);
    expect(checkKind(["feature"], [page("@@\n+// no useSwitch here\n")]).ok).toBe(false);
  });

  it("does not count a switch in a test or in the registry itself", () => {
    const test = { filename: "app/src/pages/Packing.test.tsx", patch: '+useSwitch("a")' };
    const registry = { filename: "app/src/lib/switches.ts", patch: '+export function useSwitch(name' };
    expect(appFiles([test, registry, withoutSwitch]).map((f) => f.filename)).toEqual(["app/src/pages/Packing.tsx"]);
    expect(checkKind(["feature"], [test, registry, withoutSwitch]).ok).toBe(false);
  });

  it("does not ask the list of switches itself to use a switch", () => {
    const list = { filename: "app/src/shared/switches.ts", patch: '+  "new-packing": { release: "1.2", what: "x" },' };
    expect(appFiles([list])).toEqual([]);
    expect(checkKind(["feature"], [list]).ok).toBe(true);
  });

  it("lets a feature with no app/src change (docs, workflows, the Worker) pass on its label alone", () => {
    const worker = { filename: "app/worker/index.ts", patch: "+x" };
    expect(checkKind(["feature"], [docs, worker, { filename: "app/src/pages/A.test.tsx", patch: "+x" }]).ok).toBe(true);
  });

  it("a switch in any one changed page is enough", () => {
    expect(checkKind(["feature"], [withoutSwitch, { filename: "app/src/components/Card.tsx", patch: '+useSwitch("card")' }]).ok).toBe(true);
  });
});

describe("a label change does not skip the checks (the guard)", () => {
  const cur = { id: 9, createdAt: "2026-12-09T10:00:00Z" };
  const run = (id: number, createdAt: string, o: Partial<RunInfo> = {}): RunInfo => ({ id, createdAt, status: "completed", conclusion: "success", ranChecks: true, ...o });

  it("passes when the newest code run for the commit passed", () => {
    expect(guardLabelRun([run(1, "2026-12-09T09:00:00Z")], cur).ok).toBe(true);
  });
  it("fails when the code run failed or was cancelled, and says what to do", () => {
    const r = guardLabelRun([run(1, "2026-12-09T09:00:00Z", { conclusion: "failure" })], cur);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("re-run this job");
    expect(guardLabelRun([run(1, "2026-12-09T09:00:00Z", { conclusion: "cancelled" })], cur).ok).toBe(false);
  });
  it("ignores label runs, and judges by the newest code run (a re-run that passed counts)", () => {
    expect(guardLabelRun([run(1, "2026-12-09T08:00:00Z", { conclusion: "failure" }), run(2, "2026-12-09T09:00:00Z"), run(3, "2026-12-09T09:30:00Z", { ranChecks: false, conclusion: "failure" })], cur).ok).toBe(true);
    expect(guardLabelRun([run(1, "2026-12-09T08:00:00Z"), run(2, "2026-12-09T09:00:00Z", { conclusion: "failure" })], cur).ok).toBe(false);
  });
  it("fails while an earlier run is still going, saying to re-run this job after it", () => {
    const r = guardLabelRun([run(1, "2026-12-09T09:00:00Z", { status: "in_progress", conclusion: null })], cur);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("Re-run this job");
  });
  it("ignores a run created after this one (a later label change waiting its turn)", () => {
    expect(guardLabelRun([run(1, "2026-12-09T09:00:00Z"), run(10, "2026-12-09T10:05:00Z", { status: "queued", conclusion: null })], cur).ok).toBe(true);
  });
  it("fails when there is no code run at all", () => {
    expect(guardLabelRun([], cur).ok).toBe(false);
    expect(guardLabelRun([run(1, "2026-12-09T09:00:00Z", { ranChecks: false })], cur).ok).toBe(false);
  });
  it("counts only this pull request's runs when another pull request shares the head commit", () => {
    const api = (id: number, prs: number[], o: Partial<ApiRun> = {}): ApiRun => ({ id, path: ".github/workflows/pull-request.yml", status: "completed", conclusion: "success", created_at: "2026-12-09T09:00:00Z", display_title: `PR #${prs[0] ?? 0} · x`, pull_requests: prs.map((number) => ({ number })), ...o });
    // Pull request 7's own code run failed; pull request 8, from the same branch, passed on the same commit.
    const all = [api(1, [7], { conclusion: "failure" }), api(2, [8]), api(3, [8], { path: ".github/workflows/browser-tests.yml" })];
    const mine = pullRuns(all, 7);
    expect(mine.map((r) => r.id)).toEqual([1]);
    const info = mine.map((r): RunInfo => ({ id: r.id, createdAt: r.created_at, status: r.status, conclusion: r.conclusion, ranChecks: true }));
    expect(guardLabelRun(info, cur).ok).toBe(false);
    // Without the filter, pull request 8's run would have passed it.
    expect(guardLabelRun([...info, { id: 2, createdAt: "2026-12-09T09:30:00Z", status: "completed", conclusion: "success", ranChecks: true }], cur).ok).toBe(true);
  });
  it("reads a run's pull request from its list, or from its title when the list is empty (a fork)", () => {
    const base = { id: 1, path: ".github/workflows/pull-request.yml", status: "completed", conclusion: "success", created_at: "" };
    expect(runOfPull({ ...base, pull_requests: [{ number: 8 }, { number: 7 }], display_title: "PR #8 · x" }, 7)).toBe(true);
    // A listed pull request wins over the title.
    expect(runOfPull({ ...base, pull_requests: [{ number: 8 }], display_title: "PR #7 · x" }, 7)).toBe(false);
    expect(runOfPull({ ...base, pull_requests: [], display_title: "PR #7 · x" }, 7)).toBe(true);
    expect(runOfPull({ ...base, pull_requests: [], display_title: "PR #70 · x" }, 7)).toBe(false);
    expect(runOfPull({ ...base, pull_requests: null, display_title: null }, 7)).toBe(false);
  });
  it("tells a code run from a label run by its jobs and steps", () => {
    expect(ranChecks([{ name: "What changed", conclusion: "success" }, { name: "PR gate", conclusion: "success" }])).toBe(true);
    expect(ranChecks([{ name: "What changed", conclusion: "failure" }])).toBe(true);
    expect(ranChecks([{ name: "What changed", conclusion: "skipped" }, { name: "PR gate", conclusion: "success", steps: [{ name: "Fix or feature", conclusion: "success" }] }])).toBe(false);
    expect(ranChecks([{ name: "PR gate", conclusion: "success", steps: [{ name: "Decide what to run", conclusion: "success" }] }])).toBe(true);
    expect(ranChecks([{ name: "PR gate", conclusion: "success", steps: [{ name: "Decide what to run", conclusion: "skipped" }] }])).toBe(false);
  });
});
