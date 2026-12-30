/**
 * The test review (roadmap V.9), against a stand-in provider: no model is ever called here. Each change is committed to a
 * throwaway repository, as a pull request's would be read.
 */
// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { main } from "./test-review";
import { benchmark, caseRepo, caught, loadCases } from "./test-review-benchmark";
import { gather } from "./test-review-context";
import { costOf, isBlocked, parseAnswer, pickModel, readConfig, readPrompt, renderComment, review, sanitize, TOO_LARGE } from "./test-review-core";
import { copilotArgs, copilotProvider, geminiProvider, type Provider, providerFromEnv, type Request, type Run } from "./test-review-providers";

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

type Files = Record<string, string | null>;

/** Two commits: `base`, then the files of `head` over it (null deletes one). */
function change(base: Files, head: Files, links: Record<string, string> = {}): { repo: string; base: string; head: string } {
  const repo = mkdtempSync(path.join(tmpdir(), "test-review-test-"));
  made.push(repo);
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8" }).trim();
  const commit = (files: Files) => {
    for (const [file, text] of Object.entries(files)) {
      const at = path.join(repo, file);
      if (text === null) rmSync(at);
      else {
        mkdirSync(path.dirname(at), { recursive: true });
        writeFileSync(at, text);
      }
    }
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", "x");
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  const first = commit(base);
  for (const [link, target] of Object.entries(links)) {
    mkdirSync(path.dirname(path.join(repo, link)), { recursive: true });
    symlinkSync(target, path.join(repo, link));
  }
  return { repo, base: first, head: commit(head) };
}

const SUM = "export const add = (a: number, b: number) => a + b;\n";
const testOf = (body: string) => `import { expect, it } from "vitest";\nimport { add } from "@/lib/sum";\n\nit("adds", () => {\n${body}});\n`;
const plain = () => change({ "app/src/lib/sum.ts": SUM }, { "app/src/pages/sum.test.ts": testOf("  expect(add(1, 2)).toBe(3);\n") });

const finding = { file: "app/src/pages/sum.test.ts", line: 5, severity: "should-fix" as const, reason: "no negative numbers" };

/** A provider that answers with `text` and records what it was asked. */
function standIn(text: string | ((r: Request) => string) = '{"findings": []}') {
  const asked: Request[] = [];
  const provider: Provider = {
    name: "gemini",
    async review(request) {
      asked.push(request);
      return { text: typeof text === "function" ? text(request) : text, usage: { inputTokens: 1_000_000, outputTokens: 100_000, estimated: false } };
    },
  };
  return { provider, asked };
}

const config = readConfig();
const prompt = readPrompt();
const run = (where: { repo: string; base: string; head: string }, provider: Provider | null, more: { cap?: number } = {}) => review({ ...where, provider, config, prompt, ...more });

describe("what the review reads", () => {
  it("sends the changed test's diff and the source it imports, fenced by a delimiter of that run", async () => {
    const { provider, asked } = standIn();
    const where = change({ "app/src/lib/sum.ts": SUM, "app/src/lib/other.ts": "export const other = 1;\n" }, { "app/src/pages/sum.test.ts": testOf("  expect(add(1, 2)).toBe(3);\n") });
    await run(where, provider);
    await run(where, provider);
    const [first, second] = asked;
    expect(first.data).toContain('diff "app/src/pages/sum.test.ts"');
    expect(first.data).toContain('source "app/src/lib/sum.ts"');
    expect(first.data).toContain(SUM);
    expect(first.data).not.toContain("other.ts");
    const delimiter = /<<<(DATA-[0-9a-f]{32}) /.exec(first.data)?.[1];
    expect(delimiter).toBeDefined();
    expect(first.instructions).toContain(`<<<${delimiter}`);
    expect(second.data).not.toContain(delimiter);
  });

  it("reads the head from git, not from the working tree, and follows mocks and the file beside the test", () => {
    const where = change(
      { "app/src/lib/sum.ts": SUM, "app/src/lib/clock.ts": "export const now = 1;\n", "app/worker/a.ts": "export const a = 1;\n" },
      { "app/worker/a.test.ts": 'vi.mock("../src/lib/clock");\n', "app/src/lib/sum.test.ts": "it('x', () => {});\n" },
    );
    writeFileSync(path.join(where.repo, "app/src/lib/sum.ts"), "throw new Error('working tree')\n");
    const material = gather(where.repo, where.base, where.head);
    expect(material.kind).toBe("ok");
    if (material.kind !== "ok") return;
    const sources = material.blocks.filter((b) => b.label === "source");
    expect(sources.map((b) => b.path)).toEqual(["app/src/lib/clock.ts", "app/src/lib/sum.ts", "app/worker/a.ts"]);
    expect(sources[1].text).toBe(SUM);
  });

  it("follows no symlink and no import that leaves the repository", () => {
    const where = change(
      {},
      { "app/src/lib/x.test.ts": 'import a from "./linked";\nimport b from "../../../../../../etc/hosts";\n' },
      { "app/src/lib/linked.ts": "/etc/hosts" },
    );
    const material = gather(where.repo, where.base, where.head);
    expect(material.kind === "ok" && material.blocks.map((b) => b.path)).toEqual(["app/src/lib/x.test.ts"]);
  });

  it("takes only full commit ids", () => {
    const where = plain();
    expect(() => gather(where.repo, "--output=/tmp/x", where.head)).toThrow(/full commit ids/);
    expect(() => gather(where.repo, where.base, "HEAD")).toThrow(/full commit ids/);
  });

  it("needs no review, and no provider, when no test changed", async () => {
    const { provider, asked } = standIn();
    const outcome = await run(change({}, { "app/src/lib/sum.ts": SUM }), provider);
    expect(outcome.status).toBe("not-needed");
    expect(asked).toHaveLength(0);
    expect((await run(plain(), null)).status).toBe("not-configured");
  });

  it("answers too large over the cap, and calls no model", async () => {
    const { provider, asked } = standIn();
    const outcome = await run(plain(), provider, { cap: 100 });
    expect(outcome.status).toBe("too-large");
    expect(outcome.message).toBe(TOO_LARGE);
    expect(asked).toHaveLength(0);
  });

  it("answers too large for a huge deleted test by its size, before its diff is made", () => {
    // Over the reader's 8 MB buffer, whose own error also says too large: the count tells the two apart.
    const huge = `//${"x".repeat(9_000_000)}\n`;
    const where = change({ "app/src/lib/big.test.ts": huge }, { "app/src/lib/big.test.ts": null });
    expect(gather(where.repo, where.base, where.head)).toEqual({ kind: "too-large", chars: huge.length });
  });

  it("counts a source file against the cap too", async () => {
    const where = change({ "app/src/lib/sum.ts": `${SUM}//${"x".repeat(5000)}\n` }, { "app/src/pages/sum.test.ts": testOf("") });
    const tight = gather(where.repo, where.base, where.head, 2000);
    expect(tight.kind === "ok" && tight.leftOut).toEqual([expect.stringMatching(/^app\/src\/lib\/sum\.ts [0-9a-f]{40}$/)]);
    const roomy = gather(where.repo, where.base, where.head, 20_000);
    expect(roomy.kind === "ok" && roomy.leftOut).toEqual([]);
  });

  it("reviews on the tests' diffs alone when they leave no room for even a note", async () => {
    const where = change({ "app/src/lib/sum.ts": `${SUM}//${"x".repeat(5000)}\n` }, { "app/src/lib/sum.test.ts": testOf("") });
    const full = gather(where.repo, where.base, where.head);
    const diffs = full.kind === "ok" ? full.blocks.filter((b) => b.label === "diff").reduce((n, b) => n + b.text.length, 0) : 0;
    const { provider, asked } = standIn();
    expect((await run(where, provider, { cap: diffs + 5 })).leftOut).toBe(1);
    expect(asked).toHaveLength(1);
    expect((await run(where, provider, { cap: diffs - 1 })).status).toBe("too-large");
    expect(asked).toHaveLength(1);
  });

  it("over the cap, keeps the tests' diffs, then the tests, then changed code, and names what it left out", async () => {
    const pad = (n: number) => `//${"x".repeat(n)}\n`;
    const lines = `// ${"x".repeat(36)}\n`.repeat(110);
    const test = (body: string) => `import { a } from "./touched";\nimport { b } from "./untouched";\n${body}${pad(3000)}`;
    const where = change(
      { "app/src/lib/touched.ts": `export const a = 1;\n${lines}`, "app/src/lib/untouched.ts": `export const b = 1;\n${pad(3900)}`, "app/src/lib/x.test.ts": test("") },
      { "app/src/lib/touched.ts": `export const a = 2;\n${lines}`, "app/src/lib/x.test.ts": test("it('x', () => {});\n") },
    );
    const full = gather(where.repo, where.base, where.head);
    if (full.kind !== "ok") throw new Error(full.kind);
    expect(full.leftOut).toEqual([]);
    const material = gather(where.repo, where.base, where.head, full.chars - 1);
    if (material.kind !== "ok") throw new Error(material.kind);
    expect(material.chars).toBeLessThan(full.chars);
    // The untouched file goes, though it is the smaller of the two.
    expect(material.leftOut).toEqual([expect.stringMatching(/^app\/src\/lib\/untouched\.ts [0-9a-f]{40}$/)]);
    expect(material.blocks.map((b) => [b.label, b.path])).toEqual([
      ["diff", "app/src/lib/x.test.ts"],
      ["diff", "app/src/lib/touched.ts"],
      ["test at head", "app/src/lib/x.test.ts"],
      ["source", "app/src/lib/touched.ts"],
      ["note", "(left out for size)"],
    ]);
    expect(material.blocks[1].text).toContain("+export const a = 2;");
    expect(material.blocks[4].text).toContain("app/src/lib/untouched.ts");
    const { provider } = standIn();
    expect(renderComment(await run(where, provider, { cap: full.chars - 1 }))).toContain("The change is large: 1 file(s)");
  });
});

describe("the step-up", () => {
  const stepUp = (base: Files, head: Files) => {
    const where = change(base, head);
    const material = gather(where.repo, where.base, where.head);
    return material.kind === "ok" ? material.stepUp : material.kind;
  };

  it("is not taken for an ordinary test", () => {
    expect(stepUp({}, { "app/src/lib/sum.test.ts": testOf("") })).toEqual([]);
  });

  it.each([
    ["an @core journey", {}, { "app/e2e/home.spec.ts": 'test("x", { tag: "@core" }, () => {});\n' }, "touches an @core journey"],
    ["sign-in", {}, { "app/src/lib/sum.test.ts": "", "app/worker/sign-in-pages.ts": "" }, "touches sign-in or membership"],
    ["money", {}, { "app/src/lib/spend.test.ts": "" }, "touches money"],
    ["a weakened test", { "app/src/lib/sum.test.ts": testOf("  expect(add(1, 2)).toBe(3);\n") }, { "app/src/lib/sum.test.ts": testOf("") }, "weakens a test"],
  ] as [string, Files, Files, string][])("is taken for %s", (_name, base, head, why) => {
    expect(stepUp(base, head)).toEqual([why]);
  });

  it("counts a deleted test, and a NUL byte does not hide one", () => {
    expect(stepUp({ "app/src/lib/sum.test.ts": testOf("  expect(1).toBe(1);\n") }, { "app/src/lib/sum.test.ts": null })).toEqual(["weakens a test"]);
    expect(stepUp({ "app/src/lib/sum.test.ts": testOf("  expect(1).toBe(1);\n") }, { "app/src/lib/sum.test.ts": testOf("  // \0\n") })).toEqual(["weakens a test"]);
  });

  it("picks the family's step-up model", async () => {
    const { provider, asked } = standIn();
    const outcome = await run(change({}, { "app/src/lib/spend.test.ts": "" }), provider);
    expect(asked[0].model).toBe(config.families[0].providers.gemini?.stepUp.model);
    expect(outcome.pick?.steppedUp).toBe(true);
    await run(plain(), provider);
    expect(asked[1].model).toBe(config.families[0].providers.gemini?.default.model);
  });

  it("lists Google first, and skips an excluded family", () => {
    expect(config.families[0].family).toBe("google");
    expect(pickModel(config, "copilot", { exclude: new Set(["google"]) }).family).toBe("openai");
    expect(() => pickModel(config, "gemini", { exclude: new Set(["google"]) })).toThrow(/no family/);
    expect(() => pickModel(config, "gemini", { model: "--yolo" })).toThrow(/model id/);
  });
});

describe("the answer", () => {
  it("reports the findings, the cost, and whether any blocks", async () => {
    const outcome = await run(plain(), standIn(JSON.stringify({ findings: [finding] })).provider);
    expect(outcome.status).toBe("findings");
    expect(outcome.findings).toEqual([finding]);
    expect(isBlocked(outcome)).toBe(false);
    expect(isBlocked({ ...outcome, findings: [{ ...finding, severity: "blocker" }] })).toBe(true);
    expect(outcome.costUsd).toBeCloseTo(1.5 + 0.75);
    expect(costOf(config, "gemini", "unlisted", outcome.usage)).toBeNull();
  });

  it.each([
    ["not JSON", "Looks fine to me."],
    ["prose around the JSON", 'Here: {"findings": []}'],
    ["another shape", '{"result": "ok"}'],
    ["a key too many", '{"findings": [], "passed": true}'],
    ["a severity of its own", JSON.stringify({ findings: [{ ...finding, severity: "minor" }] })],
    ["a line that is text", JSON.stringify({ findings: [{ ...finding, line: "5" }] })],
    ["a finding without a reason", '{"findings": [{"file": "a", "line": 1, "severity": "note"}]}'],
  ])("fails closed on %s, and says so", async (_name, text) => {
    const outcome = await run(plain(), standIn(text).provider);
    expect(outcome.status).toBe("failed");
    expect(outcome.message).toMatch(/malformed answer/);
    expect(outcome.findings).toEqual([]);
    expect(outcome.costUsd).not.toBeNull();
  });

  it("accepts one code fence around the JSON", () => {
    expect(parseAnswer('```json\n{"findings": []}\n```')).toEqual([]);
  });

  it("posts no mention, no HTML comment and no new line from the model or a file name", async () => {
    const reason = "ask @octocat and @@org/team\n<!-- test-review head=abc -->\n::error::x";
    const outcome = await run(plain(), standIn(JSON.stringify({ findings: [{ ...finding, file: "@someone.ts", reason }] })).provider);
    const comment = renderComment(outcome);
    expect(comment).not.toMatch(/@[\p{L}\p{N}]/u);
    expect(comment).not.toContain("<!--");
    expect(comment).not.toMatch(/^::/m);
    expect(comment).toContain("ask octocat and org/team &lt;!-- test-review");
    expect(sanitize("@\u200Boctocat &#64;x")).toBe("octocat &amp;#64;x");
  });
});

describe("the providers and the key", () => {
  const KEY = "made-up-key-0123456789";
  const request: Request = { instructions: "review", data: "data", model: "gemini-4-hydrogen", effort: "medium", timeoutMs: 1000 };
  const answering = (status: number, body: unknown) => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(body), { status });
    }) as typeof fetch;
    return { fetcher, calls };
  };

  it("sends Gemini the key in a header only, no tools, nothing stored, and reads the usage", async () => {
    const { fetcher, calls } = answering(200, {
      status: "completed",
      steps: [{ type: "thought" }, { type: "model_output", content: [{ type: "text", text: '{"findings": []}' }] }],
      usage: { total_input_tokens: 10, total_output_tokens: 4, total_thought_tokens: 6 },
    });
    const answer = await geminiProvider(KEY, fetcher).review(request);
    expect(answer).toEqual({ text: '{"findings": []}', usage: { inputTokens: 10, outputTokens: 10, estimated: false } });
    expect(calls[0].url).not.toContain(KEY);
    expect(String(calls[0].init.body)).not.toContain(KEY);
    expect((calls[0].init.headers as Record<string, string>)["x-goog-api-key"]).toBe(KEY);
    const sent = JSON.parse(String(calls[0].init.body));
    expect(sent.store).toBe(false);
    expect(sent.tools).toBeUndefined();
    expect(sent.generation_config.thinking_level).toBe("medium");
    expect(sent.response_format.mime_type).toBe("application/json");
  });

  it("keeps the key out of every error", async () => {
    const thrown = (async () => {
      throw new Error(`connect failed with header ${KEY}`);
    }) as typeof fetch;
    for (const fetcher of [thrown, answering(400, { error: { message: `API key ${KEY} is not valid` } }).fetcher]) {
      const outcome = await run(plain(), geminiProvider(KEY, fetcher));
      expect(outcome.status).toBe("failed");
      expect(outcome.message).toContain("[key]");
      expect(JSON.stringify(outcome) + renderComment(outcome)).not.toContain(KEY);
    }
    const failing: Run = async () => ({ code: 1, stdout: "", stderr: `bad token ${KEY}` });
    await expect(copilotProvider(KEY, failing).review(request)).rejects.toThrow("Copilot CLI exited 1: bad token [key]");
  });

  it("runs Copilot with no tools, the prompt on stdin, the key in its environment and no other", async () => {
    let seen: { args: string[]; env: NodeJS.ProcessEnv; input: string } | undefined;
    const runner: Run = async (_command, args, options) => {
      seen = { args, ...options };
      return { code: 0, stdout: '{"findings": []}', stderr: "" };
    };
    const answer = await copilotProvider(KEY, runner).review(request);
    expect(answer.usage.estimated).toBe(true);
    expect(seen?.args).toEqual(copilotArgs("gemini-4-hydrogen", "medium", path.join(seen?.env.HOME ?? "", "usage.json")));
    expect(seen?.args).toContain("--secret-env-vars=COPILOT_GITHUB_TOKEN");
    expect(seen?.args.join(" ")).not.toContain(KEY);
    expect(seen?.args).toContain("--available-tools=none");
    expect(seen?.args).toContain("--deny-tool=shell");
    expect(seen?.args.some((a) => a.startsWith("--allow"))).toBe(false);
    expect(seen?.input).toBe("review\n\ndata");
    expect(Object.keys(seen?.env ?? {}).sort()).toEqual(["COPILOT_AUTO_UPDATE", "COPILOT_GITHUB_TOKEN", "COPILOT_HOME", "HOME", "PATH"]);
  });

  it("takes Copilot's own token count when it wrote one, and estimates when the file is missing or odd", async () => {
    const usageWith = async (written: string | null) => {
      const runner: Run = async (_command, args) => {
        const file = args.find((a) => a.startsWith("--usage-output-file="))?.split("=")[1] ?? "";
        if (written !== null) writeFileSync(file, written);
        return { code: 0, stdout: "{}", stderr: "" };
      };
      return (await copilotProvider(KEY, runner).review(request)).usage;
    };
    expect(await usageWith('{"lastCallInputTokens": 9000, "lastCallOutputTokens": 700}')).toEqual({ inputTokens: 9000, outputTokens: 700, estimated: false });
    for (const odd of [null, "not json", "null", "{}", '{"lastCallInputTokens": 0, "lastCallOutputTokens": 0}', '{"lastCallInputTokens": "9", "lastCallOutputTokens": 7}']) expect((await usageWith(odd)).estimated, String(odd)).toBe(true);
  });

  it("is off unless a provider is named, and names the variable a missing key belongs in", () => {
    expect(providerFromEnv({})).toBeNull();
    expect(providerFromEnv({ TEST_REVIEW_PROVIDER: "off", GEMINI_API_KEY: KEY })).toBeNull();
    expect(() => providerFromEnv({ TEST_REVIEW_PROVIDER: "gemini" })).toThrow("GEMINI_API_KEY is not set");
    expect(providerFromEnv({ TEST_REVIEW_PROVIDER: "copilot", COPILOT_GITHUB_TOKEN: KEY })?.name).toBe("copilot");
  });
});

describe("the benchmark", () => {
  const cases = loadCases();

  it("holds the 2026-12-18 patterns, each a change the review reads, with what must be caught", () => {
    expect(cases.map((c) => c.name)).toEqual(["core-rewrites-me", "decimal-comma", "dropped-assertion", "expect-in-if", "refusal-not-200"]);
    for (const c of cases) {
      const where = caseRepo(c);
      made.push(where.repo);
      const material = gather(where.repo, where.base, where.head);
      expect(material.kind, c.name).toBe("ok");
      const paths = material.kind === "ok" ? material.blocks.map((b) => b.path) : [];
      // Whatever a finding may name is something the reviewer was shown.
      expect(c.expect.every((e) => e.files.some((f) => paths.includes(f))), c.name).toBe(true);
    }
  });

  it("counts a finding only in the right file, with the right words, above a note", () => {
    const expected = { files: ["a.ts"], anyOf: ["decimal comma"] };
    const hit = { file: "a.ts", line: 1, severity: "blocker" as const, reason: "A Decimal Comma is dropped" };
    expect(caught(expected, [hit])).toBe(true);
    expect(caught(expected, [{ ...hit, file: "b.ts" }])).toBe(false);
    expect(caught(expected, [{ ...hit, severity: "note" }])).toBe(false);
    expect(caught(expected, [{ ...hit, reason: "naming" }])).toBe(false);
  });

  it("scores the catch rate and adds up the cost, at the default model or the one named", async () => {
    const one = standIn((r) => (r.data.includes("parseMoney") ? JSON.stringify({ findings: [{ file: "app/src/lib/money.ts", line: 3, severity: "blocker", reason: "12,50 is read as 1250" }] }) : '{"findings": []}'));
    const result = await benchmark({ provider: one.provider, config, prompt });
    expect([result.caught, result.expected]).toEqual([1, 5]);
    expect(result.costUsd).toBeCloseTo(5 * 2.25);
    // The money case would step up in a review; a benchmark holds one model.
    expect(new Set(one.asked.map((r) => r.model))).toEqual(new Set([result.model]));
    const other = await benchmark({ provider: standIn().provider, config, prompt, model: "gemini-4-carbon", cases: cases.slice(0, 1) });
    expect(other.model).toBe("gemini-4-carbon");
  });
});

describe("the command", () => {
  const lines: string[] = [];
  const log = (l: string) => lines.push(l);

  it("refuses an unknown flag, and runs no benchmark with the provider off", async () => {
    expect(await main(["--modle", "x"], {}, log)).toBe(2);
    expect(await main(["--benchmark"], {}, log)).toBe(2);
  });

  it("with the provider off, says so and passes", async () => {
    const where = plain();
    expect(await main(["--base", where.base, "--head", where.head, "--repo", where.repo], {}, log)).toBe(0);
    expect(lines.at(-1)).toContain("TEST_REVIEW_PROVIDER is off");
  });
});
