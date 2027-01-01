/** Another family reviews (roadmap V.11), against a stand-in provider: no model is ever called here. */
// @vitest-environment node
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { main } from "./test-review";
import { declaredIn } from "./pr-kind";
import { authorship, excludedFamilies, foundIn } from "./test-review-author";
import { caseRepo, loadCases } from "./test-review-benchmark";
import { readConfig, readPrompt, renderComment, review } from "./test-review-core";
import type { Provider, ProviderName } from "./test-review-providers";

const where = caseRepo(loadCases()[0]);
afterAll(() => rmSync(where.repo, { recursive: true, force: true }));

const ticked = (...names: string[]) => `## AI used\n\n${names.map((n) => `- [x] ${n}`).join("\n")}\n`;
const CLAUDE = "Fix it\n\nCo-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>";
const GEMINI = "Fix it\n\nCo-authored-by: gemini-code-assist[bot] <1+gemini-code-assist[bot]@users.noreply.github.com>";

async function reviewed(body: string, commits: string[], name: ProviderName = "copilot") {
  let calls = 0;
  const provider: Provider = {
    name,
    async review() {
      calls++;
      return { text: '{"findings": []}', usage: { inputTokens: 1, outputTokens: 1, estimated: false } };
    },
  };
  const outcome = await review({ ...where, provider, config: readConfig(), prompt: readPrompt(), author: { body, commits } });
  return { outcome, calls, comment: renderComment(outcome) };
}

describe("the pick", () => {
  it.each([
    ["Claude only", ticked("Anthropic"), [CLAUDE], "google"],
    ["Gemini only", ticked("Google"), [GEMINI], "openai"],
    ["Claude and Gemini", ticked("Anthropic", "Google"), [CLAUDE, GEMINI], "openai"],
    ["nothing declared", "", ["Fix it"], "google"],
    ["a trailer and no tick", "", [GEMINI], "openai"],
  ])("for %s", async (_name, body, commits, family) => {
    expect((await reviewed(body, commits)).outcome.pick?.family).toBe(family);
  });

  it("says what was declared, what was found and who reviewed", async () => {
    const { comment } = await reviewed(ticked("Anthropic"), [CLAUDE]);
    expect(comment).toContain("declared Anthropic; found in commit trailers Anthropic.");
    expect(comment).toContain("Reviewer: google,");
    expect(comment).not.toContain("unknown");
  });

  it("says the author's model is unknown when nothing is declared or found", async () => {
    expect((await reviewed("", [])).comment).toContain("The author's model is unknown.");
    expect((await reviewed(ticked("None"), [])).comment).not.toContain("unknown");
  });

  it('excludes what was found when "None" is ticked, and says so', async () => {
    const { outcome, comment } = await reviewed(ticked("None"), [GEMINI]);
    expect(outcome.pick?.family).toBe("openai");
    expect(comment).toContain('"None" is ticked, but');
  });

  it("fails, and calls no model, when no family is left", async () => {
    for (const [body, name] of [[ticked("Google"), "gemini"], [ticked("Google", "OpenAI", "Anthropic"), "copilot"]] as const) {
      const { outcome, calls, comment } = await reviewed(body, [], name);
      expect([outcome.status, calls]).toEqual(["failed", 0]);
      expect(comment).toContain("review by hand");
    }
  });

  it('takes "Other" to be any family with no box of its own', () => {
    expect([...excludedFamilies(authorship({ body: ticked("Other"), commits: [] }), ["google", "made-up"])]).toEqual(["made-up"]);
  });
});

describe("the ticks", () => {
  const template = readFileSync(path.join(import.meta.dirname, "..", "..", ".github", "pull_request_template.md"), "utf8");

  it("are read from the pull request template's boxes, none ticked as it comes", () => {
    expect(declaredIn(template)).toEqual([]);
    expect(declaredIn(template.replace(/- \[ \] (Anthropic|OpenAI|Google|xAI|Other|None|Unknown)/g, "- [x] $1"))).toEqual(["anthropic", "openai", "google", "xai", "other", "none", "unknown"]);
  });

  it.each([
    ["in a comment", "## AI used\n<!--\n- [x] Google\n-->\n"],
    ["in an unclosed comment", "## AI used\n<!--\n- [x] Google\n"],
    ["in a code fence", "## AI used\n```\n- [x] Google\n```\n"],
    ["in a longer fence", "## AI used\n````md\n```\n- [x] Google\n````\n"],
    ["under another heading", "## AI used\n## Checks\n- [x] Google\n"],
    ["not ticked", "## AI used\n- [ ] Google\n"],
  ])("do not count %s", (_name, body) => {
    expect(declaredIn(body)).toEqual([]);
  });

  it("are not hidden by a comment's opening written as code", () => {
    expect(declaredIn(`## What\n\nStrips \`<!--\` now.\n\n${ticked("Google")}`)).toEqual(["google"]);
  });
});

describe("the trailers", () => {
  const trailer = (who: string) => foundIn([`x\n\nCo-Authored-By: ${who}`]);

  it.each([
    ["Claude <noreply@anthropic.com>", "anthropic"],
    ["claude[bot] <1+claude[bot]@users.noreply.github.com>", "anthropic"],
    ["Codex <noreply@openai.com>", "openai"],
    ["Gemini <gemini@example.com>", "google"],
    ["Grok <noreply@x.ai>", "xai"],
    ["Copilot <1+Copilot@users.noreply.github.com>", "unknown"],
  ])("name %s", (who, family) => {
    expect(trailer(who)).toEqual([family]);
  });

  it.each(["Claude Martin <claude.martin@example.com>", "A Person <1+person@users.noreply.github.com>", "Gemini Jones <g@example.com>"])("leave a person alone: %s", (who) => {
    expect(trailer(who)).toEqual([]);
  });

  it("take long hostile text quickly", () => {
    const start = performance.now();
    authorship({ body: `## AI used\n${"<!--".repeat(50_000)}\n${"` `` ".repeat(50_000)}\n#${" ".repeat(100_000)}x`, commits: [`Co-Authored-By: ${"claude ".repeat(50_000)}<${"<".repeat(100_000)}`] });
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe("--author", () => {
  const args = ["--base", where.base, "--head", where.head, "--repo", where.repo, "--author"];

  it("reads the file, and posts none of its text", async () => {
    const file = path.join(where.repo, "author.json");
    writeFileSync(file, JSON.stringify({ body: `${ticked("Anthropic")}\nhostile-body`, commits: [`hostile-commit\n${CLAUDE}`] }));
    const lines: string[] = [];
    expect(await main([...args, file], {}, (l) => lines.push(l))).toBe(0);
    expect(lines.join("\n")).toContain("declared Anthropic");
    expect(lines.join("\n")).not.toContain("hostile");
  });

  it("refuses --model beside it: a family could be made to review its own tests", async () => {
    const file = path.join(where.repo, "claude.json");
    writeFileSync(file, JSON.stringify({ body: "", commits: [CLAUDE] }));
    const lines: string[] = [];
    expect(await main([...args, file, "--model", "claude-haiku-5.5"], {}, (l) => lines.push(l))).toBe(2);
    expect(lines.join("\n")).toContain("--model cannot be used with --author");
  });

  it("refuses no file and a file of another shape, quoting nothing", async () => {
    expect(await main(args, {}, () => {})).toBe(2);
    const file = path.join(where.repo, "bad.json");
    writeFileSync(file, "hostile {");
    await expect(main([...args, file], {}, () => {})).rejects.toThrow(/^--author needs/);
  });
});
