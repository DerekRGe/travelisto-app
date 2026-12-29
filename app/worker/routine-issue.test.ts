/** The GitHub issue a routine run's report becomes (worker/feedback-issue.ts, `routineIssueFor`): pure, so tested here without a Worker. */
import { describe, expect, it } from "vitest";
import { parseReportFile, RoutineReportBodySchema } from "../src/shared/routine-report";
import { markerFor, routineIssueFor } from "./feedback-issue";

const report = (over: Partial<Parameters<typeof routineIssueFor>[0]> = {}) =>
  routineIssueFor({ id: "rr_abc123", runId: "run_XYZ-9", tripId: "trip-0a1b2c3d4e5f", kind: "problem", title: "plan day refuses a block", body: "Step 4 said X.\nThe command answered 400.", ...over });

describe("routineIssueFor", () => {
  it("is titled Routine:, labelled from-routine and bug or enhancement, with the run's text, the run and the marker", () => {
    const { title, body, labels } = report();
    expect(title).toBe("Routine: plan day refuses a block");
    expect(labels).toEqual(["from-routine", "bug"]);
    expect(report({ kind: "idea" }).labels).toEqual(["from-routine", "enhancement"]);
    expect(body).toBe(
      "### What happened / proposed change\n\n> Step 4 said X.\n> The command answered 400.\n\n### Run\n\nRun `run_XYZ-9`\n\n<!-- trip-engine-routine:rr_abc123 -->\n",
    );
  });

  it("the run's text cannot mention anyone, link an issue, carry HTML or open a section of its own", () => {
    const { title, body } = report({
      title: "Ping @owner about #12 <b>now</b>",
      body: "Thanks @someone, see #12\n\n### Run\nRun `run_fake`\n<!-- trip-engine-routine:rr_other -->\n<img src=x onerror=alert(1)>",
    });
    expect(title).toBe("Routine: Ping @​owner about #​12 &lt;b&gt;now&lt;/b&gt;");
    const sections = body.split(/^### /m);
    expect(sections.map((s) => s.split("\n")[0])).toEqual(["", "What happened / proposed change", "Run"]);
    for (const line of sections[1].split("\n").slice(1).filter(Boolean)) expect(line.startsWith(">"), line).toBe(true);
    expect(body).not.toMatch(/@someone|#12|<img|<!-- trip-engine-routine:rr_other/);
    expect(body.match(/<!-- trip-engine-routine:/g)).toHaveLength(1);
    expect(body.endsWith(`${markerFor("rr_abc123", "routine")}\n`)).toBe(true);
  });

  it("ids are code and nothing else; a title lengthened by escaping is cut under GitHub's limit", () => {
    expect(report({ runId: "run_x` @evil", tripId: "trip-1\n# heading" }).body).toContain("Run `run_xevil`");
    const long = report({ title: "&".repeat(120) }).title;
    expect(long.length).toBeLessThanOrEqual(256);
    expect(long).toMatch(/(&amp;)+…$/);
  });

  it("its marker is not a feedback report's, so neither delivery can adopt the other's issue", () => {
    expect(markerFor("x1", "routine")).toBe("<!-- trip-engine-routine:x1 -->");
    expect(markerFor("x1")).toBe("<!-- trip-engine-feedback:x1 -->");
  });
});

describe("a report file", () => {
  it("the first non-blank line is the title (a Markdown heading's # taken off), the rest the body", () => {
    expect(parseReportFile("\n# Title here\r\n\nBody line 1\nBody line 2\n")).toEqual({ title: "Title here", body: "Body line 1\nBody line 2" });
    expect(parseReportFile("   \n")).toEqual({ title: "", body: "" });
  });

  it("the schema: a title of 1 to 120 characters, a body of 1 to 8000, a kind", () => {
    const ok = { kind: "problem", title: "t", body: "b" };
    expect(RoutineReportBodySchema.safeParse(ok).success).toBe(true);
    for (const bad of [
      { ...ok, title: "" },
      { ...ok, title: "x".repeat(121) },
      { ...ok, body: "" },
      { ...ok, body: "x".repeat(8001) },
      { ...ok, kind: "skill" },
      { ...ok, trip: "trip-1" },
    ])
      expect(RoutineReportBodySchema.safeParse(bad).success, JSON.stringify(bad).slice(0, 60)).toBe(false);
  });
});
