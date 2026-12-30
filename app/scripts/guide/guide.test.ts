/**
 * The field guide's parts that need no browser (roadmap O.5): the flow format, the swimlane diagram and the pages. The flows themselves are
 * checked by `npm run guide` (a step that cannot be driven is reported, never drawn).
 */
import { describe, expect, it } from "vitest";
import { boxAt, GEOMETRY, renderDiagram, wrapLabel } from "./diagram";
import { type Flow, flowProblems, LANES, type Step } from "./flow";
import { FLOWS } from "./flows/index";
import { flowPage, indexPage } from "./site";

const step = (id: string, lane: Step["lane"], extra: Partial<Step> = {}): Step => ({ id, lane, label: `Label ${id}`, words: `Words for ${id}.`, ...extra });
const flow = (steps: Step[]): Flow => ({ id: "sample", title: "Sample", summary: "A sample.", who: "Anyone", steps });
const run = async () => undefined;

describe("the flow format", () => {
  it("accepts a well-formed flow", () => {
    expect(flowProblems(flow([step("one", "person"), step("two", "app", { action: run, screenshot: true }), step("three", "routine", { action: run }), step("four", "result")]))).toEqual([]);
  });

  it("names the four lanes", () => {
    expect([...LANES]).toEqual(["person", "app", "routine", "result"]);
  });

  it("refuses a step with no words, no label, an unknown lane or a repeated id", () => {
    const problems = flowProblems(flow([{ ...step("a", "person"), words: " " }, { ...step("b", "app"), label: "" }, { ...step("c", "app"), lane: "elsewhere" as never }, step("a", "result")]));
    expect(problems.join("\n")).toMatch(/step 1 \("a"\): it needs words/);
    expect(problems.join("\n")).toMatch(/step 2 \("b"\): it needs a label/);
    expect(problems.join("\n")).toMatch(/step 3 \("c"\): the lane must be one of person, app, routine, result/);
    expect(problems.join("\n")).toMatch(/step 4 \("a"\): the id is used twice/);
  });

  it("refuses a screenshot step with no action, and a routine step with none or with a picture", () => {
    const problems = flowProblems(flow([step("a", "app", { screenshot: true }), step("b", "routine"), step("c", "routine", { action: run, screenshot: true })]));
    expect(problems.join("\n")).toMatch(/step 1 \("a"\): a screenshot step needs an action/);
    expect(problems.join("\n")).toMatch(/step 2 \("b"\): a routine step needs an action/);
    expect(problems.join("\n")).toMatch(/step 3 \("c"\): the routine does not run in the browser/);
  });

  it("refuses a flow with no steps", () => {
    expect(flowProblems(flow([])).join("\n")).toMatch(/no steps/);
  });

  describe("the flows the guide builds", () => {
    it("are all well formed, with distinct ids", () => {
      expect(FLOWS.flatMap(flowProblems)).toEqual([]);
      expect(new Set(FLOWS.map((f) => f.id)).size).toBe(FLOWS.length);
    });

    it("cover the flows the guide promises, a photo and the trip's life from creation included", () => {
      expect(FLOWS.map((f) => f.id).sort()).toEqual(["add-event", "add-idea", "add-photo", "add-restaurant", "answer-proposal", "change-day", "log-booking", "question-about-idea", "trip-life"]);
      const life = FLOWS.find((f) => f.id === "trip-life")?.steps.map((s) => s.id) ?? [];
      // Creating the trip from the portal's New trip form comes before the four phases, and each phase is shown.
      expect(life.indexOf("create-trip")).toBeGreaterThanOrEqual(0);
      for (const phase of ["planning", "final", "trip", "after"]) expect(life.findIndex((id) => id.startsWith(`${phase}-`)), phase).toBeGreaterThan(life.indexOf("create-trip"));
      const photo = FLOWS.find((f) => f.id === "add-photo");
      expect(photo?.steps.filter((s) => s.screenshot).length).toBeGreaterThanOrEqual(3);
    });
  });
});

describe("the swimlane diagram", () => {
  const f = flow([step("one", "person"), step("two", "app"), step("three", "routine"), step("four", "routine"), step("five", "result")]);
  const svg = renderDiagram(f);

  it("is one inline SVG with no script", () => {
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg.endsWith("</svg>")).toBe(true);
    expect(svg).not.toMatch(/<script|<foreignObject/);
  });

  it("has one box per step, each in the lane of its step", () => {
    const boxes = [...svg.matchAll(/<g class="box [^"]*" data-step="([^"]+)" data-lane="([^"]+)">/g)].map((m) => [m[1], m[2]]);
    expect(boxes).toEqual(f.steps.map((s) => [s.id, s.lane]));
  });

  it("puts each box in its lane's row and one column further right than the step before", () => {
    expect([...f.steps.entries()]).not.toHaveLength(0);
    for (const [i, s] of f.steps.entries()) {
      const { x, y } = boxAt(i, s.lane);
      expect(svg).toContain(`<rect x="${x}" y="${y}" width="${GEOMETRY.box}"`);
      const row = LANES.indexOf(s.lane);
      expect(y).toBeGreaterThanOrEqual(GEOMETRY.top + row * GEOMETRY.lane);
      expect(y + GEOMETRY.boxH).toBeLessThanOrEqual(GEOMETRY.top + (row + 1) * GEOMETRY.lane);
      expect(x).toBeGreaterThan(i > 0 ? boxAt(i - 1, f.steps[i - 1].lane).x : -Infinity);
    }
  });

  it("has four lanes and one arrow between each pair of steps", () => {
    expect([...svg.matchAll(/<g class="lane lane-(\w+)"/g)].map((m) => m[1])).toEqual([...LANES]);
    expect([...svg.matchAll(/class="arrow" data-from="([^"]+)" data-to="([^"]+)"/g)].map((m) => [m[1], m[2]])).toEqual([["one", "two"], ["two", "three"], ["three", "four"], ["four", "five"]]);
  });

  it("marks routine boxes as simulated and numbers every box", () => {
    expect((svg.match(/ simulated"/g) ?? []).length).toBe(2);
    expect([...svg.matchAll(/class="num"[^>]*>(\d+)</g)].map((m) => m[1])).toEqual(["1", "2", "3", "4", "5"]);
  });

  it("escapes a label", () => {
    expect(renderDiagram(flow([step("a", "person", { label: "<b>&" })]))).toContain("&lt;b&gt;&amp;");
  });

  it("cuts a long label into at most three lines", () => {
    const lines = wrapLabel("Gives the idea a real title and kind and closes it");
    expect(lines.length).toBeLessThanOrEqual(3);
    expect(lines.every((l) => l.length <= 24)).toBe(true);
  });
});

describe("the pages", () => {
  const f = flow([step("one", "person", { screenshot: true, action: run }), step("two", "routine", { action: run }), step("three", "result", { screenshot: true, action: run })]);
  const result = { flow: f, steps: [{ id: "one", status: "driven" as const, phone: "one-phone.jpg", laptop: "one-laptop.jpg" }, { id: "two", status: "driven" as const }, { id: "three", status: "not-driven" as const, reason: "no such button" }] };
  const page = flowPage(result);

  it("shows each step in order under the diagram, with its two pictures", () => {
    expect(page.indexOf("<svg")).toBeLessThan(page.indexOf('id="step-one"'));
    expect(page.indexOf('id="step-one"')).toBeLessThan(page.indexOf('id="step-two"'));
    expect(page).toContain('src="one-phone.jpg"');
    expect(page).toContain('src="one-laptop.jpg"');
  });

  it("labels a routine step as simulated", () => {
    expect(page).toContain("What the routine does on its next run (simulated here)");
  });

  it("says so, with the reason, when a step could not be driven, and draws no picture for it", () => {
    expect(page).toContain("This step could not be driven.");
    expect(page).toContain("no such button");
    expect(page).not.toContain("three-phone.jpg");
    expect(page).toContain("1 of 3 steps could not be driven");
  });

  it("lists every flow on the index with its link", () => {
    const index = indexPage([result], "2026-12-08");
    expect(index).toContain('href="sample/index.html"');
    expect(index).toContain("1 not driven");
  });
});
