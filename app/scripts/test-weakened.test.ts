import { describe, expect, it } from "vitest";
import { checkWeakened, findWeakened, weakenedSection, weakenings } from "./test-weakened";

const FILE = "app/src/lib/spend.test.ts";
const patch = (...lines: string[]) => ["@@ -1,9 +1,9 @@", ...lines].join("\n");
const dropsExpect = { filename: FILE, status: "modified", patch: patch(" it('a', () => {", "   run();", "-  expect(a).toBe(1);", "   expect(b).toBe(2);") };
const reason = `Tests weakened:\n- ${FILE}: the rounding it pinned is gone, covered by the three-way case`;

describe("a test that got weaker needs a reason in the pull request", () => {
  it("fails a diff that drops an expect when the body has no section, saying what to add and showing an example", () => {
    const r = checkWeakened([dropsExpect], "## What and why\nFixes spending.");
    expect(r.ok).toBe(false);
    expect(r.problems[0]).toContain("1 expect call removed");
    expect(r.problems[0]).toContain("`Tests weakened:` section");
    expect(r.problems[0]).toContain("Example:\nTests weakened:\n- app/");
  });

  it("passes the same diff when the body has the section with a reason line for the file", () => {
    expect(checkWeakened([dropsExpect], `## What\nx\n\n${reason}\n\n## Checks\n- [ ] a`).ok).toBe(true);
    expect(checkWeakened([dropsExpect], `## Tests weakened:\n- ${FILE} the rounding is gone with the old split`).ok).toBe(true);
  });

  it("fails when the section names the file with no reason, or only some of the files", () => {
    expect(checkWeakened([dropsExpect], `Tests weakened:\n- ${FILE}`).ok).toBe(false);
    expect(checkWeakened([dropsExpect], "Tests weakened:\n- none").ok).toBe(false);
    const other = { ...dropsExpect, filename: "app/worker/a.test.ts" };
    const r = checkWeakened([dropsExpect, other], reason);
    expect(r.ok).toBe(false);
    expect(r.problems[0]).toContain("app/worker/a.test.ts");
    expect(r.problems[0]).not.toContain(`  ${FILE}:`);
  });

  it("does not take the template's commented guidance for a reason", () => {
    const body = `## Tests weakened:\n<!-- ${FILE}: a reason as long as you like -->\n`;
    expect(checkWeakened([dropsExpect], body).ok).toBe(false);
  });

  it("reads the section up to the next heading only", () => {
    expect(weakenedSection(`## Tests weakened:\n- a\n\n## Checks\n- b`)).toEqual(["- a"]);
    expect(checkWeakened([dropsExpect], `## Tests weakened:\n\n## Checks\n- ${FILE}: a long enough reason here`).ok).toBe(false);
    expect(weakenedSection("nothing here")).toEqual([]);
  });

  it("passes a pull request that weakens nothing, with no section needed", () => {
    const added = { filename: FILE, status: "modified", patch: patch("+  expect(c).toBe(3);", "-  expect(a).toBe(1);", "+  expect(a).toBe(1);") };
    expect(checkWeakened([added, { filename: "app/src/lib/spend.ts", patch: patch("-  expect(a)") }], "").ok).toBe(true);
  });
});

describe("what counts as weaker", () => {
  it("counts expects taken out net of expects put in, in test files only", () => {
    expect(weakenings(dropsExpect)).toEqual(["1 expect call removed"]);
    const two = { filename: FILE, status: "modified", patch: patch("-  expect(a).toBe(1);", "-  expect(b).toBe(1);", "+  expect(a).toBe(1);") };
    expect(weakenings(two)).toEqual(["1 expect call removed"]);
    expect(weakenings({ filename: "app/src/lib/spend.ts", patch: patch("-  expect(a).toBe(1);") })).toEqual([]);
    expect(weakenings({ filename: "app/e2e/a.spec.ts", patch: patch("-  await expect(page).toHaveURL(/x/);") })).toEqual(["1 expect call removed"]);
  });

  it("counts a removed test, net of tests added", () => {
    const gone = { filename: FILE, patch: patch("-it('old', () => {", "-  run();", "-});") };
    expect(weakenings(gone)).toEqual(["1 test removed"]);
    expect(weakenings({ filename: FILE, patch: patch("-  test.each([1])('old', () => {})", "+  it('new', () => {})") })).toEqual([]);
  });

  it("counts a deleted test file, and a diff too large to count", () => {
    expect(weakenings({ filename: FILE, status: "removed", patch: "@@\n-x" })).toEqual(["the test file is deleted"]);
    expect(weakenings({ filename: FILE, status: "modified" })[0]).toContain("too large to count");
    expect(findWeakened([{ filename: "app/a.ts", status: "removed" }])).toEqual([]);
  });

  it("counts a test file renamed out of the test pattern as deleted, from the API's payload shape", () => {
    const renamed = { filename: "app/src/lib/spend-helper.ts", previous_filename: FILE, status: "renamed", patch: "" };
    expect(weakenings(renamed)).toEqual([expect.stringContaining("renamed to app/src/lib/spend-helper.ts")]);
    expect(checkWeakened([renamed], "").ok).toBe(false);
    expect(checkWeakened([renamed], "Tests weakened:\n- app/src/lib/spend-helper.ts: the cases moved into the three-way file").ok).toBe(true);
    expect(weakenings({ filename: "app/src/lib/b.test.ts", previous_filename: FILE, status: "renamed", patch: "" })).toEqual([]);
    expect(weakenings({ filename: "app/src/lib/b.ts", previous_filename: "app/src/lib/a.ts", status: "renamed", patch: "" })).toEqual([]);
  });

  it.each([
    ["toBeTruthy()", "expect(a).toBeTruthy();"],
    ["toBeDefined()", "expect(a).toBeDefined();"],
    ["toContain(1)", "expect(a).toContain(1);"],
    ["toBeGreaterThan(0)", "expect(a).toBeGreaterThan(0);"],
  ])("counts toBe or toEqual loosened to %s", (_what, weak) => {
    for (const strong of ["expect(a).toBe(1);", "expect(a).toEqual({ x: 1 });"]) {
      expect(weakenings({ filename: FILE, patch: patch(`-  ${strong}`, `+  ${weak}`) })).toEqual([expect.stringContaining("1 matcher loosened")]);
    }
  });

  it("does not count a matcher made stricter, or a weak matcher added with no strong one removed", () => {
    expect(weakenings({ filename: FILE, patch: patch("-  expect(a).toBeTruthy();", "+  expect(a).toBe(1);") })).toEqual([]);
    expect(weakenings({ filename: FILE, patch: patch("+  expect(a).toBeDefined();") })).toEqual([]);
  });
});
