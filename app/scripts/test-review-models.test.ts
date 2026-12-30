/** New models for the test review (roadmap V.13): saved lists and stand-ins only. No provider and no GitHub is reached. */
// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { main as testReview } from "./test-review";
import { loadCases } from "./test-review-benchmark";
import { ARTIFACT, COPILOT_MODELS_URL, downloadRecord, familyOf, ISSUE_TITLE, liveList, main, parseList, RECORD_STEP, REPORTER } from "./test-review-models";

const dir = mkdtempSync(path.join(tmpdir(), "test-review-models-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const at = (name: string) => path.join(dir, name);
const saved = (name: string, text: string) => {
  writeFileSync(at(name), text);
  return at(name);
};

/** A `gh` that records what it was asked and answers issue listings with `open`. */
function fakeGh(open: { number: number; title: string; author: { login: string } }[] = []) {
  const calls: { args: string[]; input?: string }[] = [];
  const gh = (args: string[], input?: string) => {
    calls.push({ args, input });
    return { ok: true, out: args[1] === "list" ? JSON.stringify(open) : "" };
  };
  return { calls, gh };
}

const OLD = ["gemini-4-hydrogen", "gpt-5.3-codex", "claude-haiku-5.5"];

async function run(args: string[], gh = fakeGh().gh) {
  const lines: string[] = [];
  const code = await main(args, {}, { log: (l) => lines.push(l), gh });
  return { code, text: lines.join("\n") };
}

describe("a saved list against the last one", () => {
  const before = () => saved("before.txt", OLD.join("\n"));
  const after = () => saved("after.txt", [...OLD, "gemini-5-argon", "mystery-9"].join(", "));

  it("a first run records the list and opens nothing", async () => {
    const { calls, gh } = fakeGh();
    const r = await run(["--provider", "copilot", "--list", before(), "--seen", at("none.json"), "--save", at("seen.json")], gh);
    expect(r).toMatchObject({ code: 0 });
    expect(r.text).toContain("records it and opens nothing");
    expect(calls).toEqual([]);
    expect(JSON.parse(readFileSync(at("seen.json"), "utf8"))).toEqual({ seen: { copilot: [...OLD].sort() } });
  });

  it("one model added: the issue names it, and no unknown family", async () => {
    saved("last.json", JSON.stringify({ seen: { copilot: OLD } }));
    const { calls, gh } = fakeGh();
    const r = await run(["--provider", "copilot", "--list", after(), "--seen", at("last.json"), "--save", at("next.json")], gh);
    expect(r.code).toBe(0);
    const create = calls.find((c) => c.args[1] === "create");
    expect(create?.args).toContain(ISSUE_TITLE);
    expect(create?.input).toContain("- `gemini-5-argon` (google)");
    expect(create?.input).toContain("npm run test-review -- --benchmark --model gemini-5-argon");
    expect(create?.input).toContain("catches at least as many");
    expect(create?.input).not.toContain("mystery-9");
    expect(create?.input).not.toContain("gemini-4-hydrogen");
    // Every id is recorded, so a family added to models.json later does not announce old models.
    expect(JSON.parse(readFileSync(at("next.json"), "utf8")).seen.copilot).toContain("mystery-9");
  });

  it("adds to the open issue of this workflow, never to a person's of the same title", async () => {
    saved("last.json", JSON.stringify({ seen: { copilot: OLD } }));
    const mine = fakeGh([{ number: 3, title: ISSUE_TITLE, author: { login: "someone" } }, { number: 9, title: ISSUE_TITLE, author: { login: REPORTER } }]);
    await run(["--provider", "copilot", "--list", after(), "--seen", at("last.json")], mine.gh);
    expect(mine.calls.at(-1)?.args.slice(0, 3)).toEqual(["issue", "comment", "9"]);
  });

  it("a dry run prints the issue and writes nothing", async () => {
    saved("last.json", JSON.stringify({ seen: { copilot: OLD } }));
    const { calls, gh } = fakeGh();
    const r = await run(["--provider", "copilot", "--list", after(), "--seen", at("last.json"), "--save", at("dry.json"), "--dry-run"], gh);
    expect(r.text).toContain("gemini-5-argon");
    expect(calls).toEqual([]);
    expect(() => readFileSync(at("dry.json"))).toThrow();
  });

  it("an issue that cannot be written leaves the record, so the next run finds the model again", async () => {
    saved("last.json", JSON.stringify({ seen: { copilot: OLD } }));
    const broken = () => ({ ok: false, out: "HTTP 502" });
    await expect(run(["--provider", "copilot", "--list", after(), "--seen", at("last.json"), "--save", at("kept.json")], broken)).rejects.toThrow("502");
    expect(() => readFileSync(at("kept.json"))).toThrow();
  });

  it("a record that is there but broken is an error, not a first run", async () => {
    await expect(run(["--provider", "copilot", "--list", after(), "--seen", saved("bad.json", "{")])).rejects.toThrow();
  });
});

describe("what a list may say", () => {
  it("drops anything that is not plainly an id, and matches by vendor before prefix", () => {
    const listing = parseList(JSON.stringify([{ id: "new-one", vendor: "Azure OpenAI" }, { id: "x`\n@someone" }, { id: "<img>" }, { id: "a".repeat(65) }, {}]));
    expect(listing).toEqual({ models: [{ id: "new-one", vendor: "Azure OpenAI" }], rejected: 4 });
    expect(() => parseList("Claude Sonnet 9")).toThrow("no model id");
  });

  it("reads Gemini's shape, without the models that cannot generate", () => {
    const listing = parseList(JSON.stringify({ models: [{ name: "models/gemini-5-argon", supportedGenerationMethods: ["generateContent"] }, { name: "models/gemini-embed", supportedGenerationMethods: ["embedContent"] }] }));
    expect(listing.models).toEqual([{ id: "gemini-5-argon" }]);
  });
});

describe("the live list", () => {
  const KEY = "k-secret-123";

  it("Gemini: every page, the key in the header and never in the address", async () => {
    const asked: [string, RequestInit | undefined][] = [];
    const fetcher = (async (url: string, init?: RequestInit) => {
      asked.push([url, init]);
      return new Response(JSON.stringify(asked.length === 1 ? { models: [{ name: "models/gemini-a" }], nextPageToken: "p2" } : { models: [{ name: "models/gemini-b" }] }));
    }) as typeof fetch;
    expect(parseList(await liveList("gemini", { GEMINI_API_KEY: KEY }, fetcher)).models.map((m) => m.id)).toEqual(["gemini-a", "gemini-b"]);
    expect(asked[1][0]).toContain("pageToken=p2");
    for (const [url, init] of asked) {
      expect(url).not.toContain(KEY);
      expect(init?.headers).toEqual({ "x-goog-api-key": KEY });
    }
  });

  it("an error does not repeat the key", async () => {
    const fetcher = (async () => new Response(JSON.stringify({ error: { message: `bad key ${KEY}` } }), { status: 400 })) as typeof fetch;
    await expect(liveList("gemini", { GEMINI_API_KEY: KEY }, fetcher)).rejects.toThrow(/answered 400: bad key \[key\]/);
  });

});

describe("Copilot's list, from GitHub's documentation data (a saved excerpt)", () => {
  const EXCERPT = `# Please keep this list sorted
# OpenAI models
- name: 'GPT-5.3-Codex'
  provider: 'OpenAI'
  release_status: 'GA'

# Anthropic models

- name: 'Claude Haiku 5.5'
  provider: 'Anthropic'
  release_status: 'GA'

- name: 'Claude Old 1'
  provider: 'Anthropic'
  release_status: 'Closing down'

# Google models
- name: 'Gemini 4 Hydrogen'
  provider: 'Google'
  release_status: 'GA'

- name: 'Kimi K3.1 Pro'
  provider: 'Moonshot AI'
  release_status: 'Public preview'
`;
  const serving = (text: string, status = 200) => vi.fn(async () => new Response(text, { status }));
  const ids = ["claude-haiku-5.5", "gemini-4-hydrogen", "gpt-5.3-codex", "kimi-k3.1-pro"];

  it("turns names into ids with their vendor, without a closing model, and sends no token", async () => {
    const fetcher = serving(EXCERPT);
    const { models, rejected } = parseList(await liveList("copilot", { COPILOT_GITHUB_TOKEN: "stand-in-token", GEMINI_API_KEY: "stand-in-key" }, fetcher as typeof fetch));
    expect(rejected).toBe(0);
    expect(models.map((m) => m.id)).toEqual(ids);
    expect(models.map((m) => familyOf(m, ["google", "openai", "anthropic"]))).toEqual(["anthropic", "google", "openai", undefined]);
    expect(fetcher.mock.calls).toEqual([[COPILOT_MODELS_URL, { redirect: "error", signal: expect.any(AbortSignal) }]]);
  });

  it("a new model is found, and the issue says what the list is not", async () => {
    saved("copilot.json", JSON.stringify({ seen: { copilot: ids } }));
    const { calls, gh } = fakeGh();
    const added = `${EXCERPT}\n- name: 'Gemini 4 Neon'\n  provider: 'Google'\n  release_status: 'GA'\n`;
    expect(await main(["--provider", "copilot", "--seen", at("copilot.json")], {}, { log: () => {}, gh, fetcher: serving(added) as typeof fetch })).toBe(0);
    const body = calls.find((c) => c.args[1] === "create")?.input;
    expect(body).toContain("- `gemini-4-neon` (google)");
    expect(body).toContain("in general");
    expect(body).toContain("check it with `/model`");
  });

  it.each([
    ["empty", ""],
    ["only comments", "# moved\n"],
    ["another shape", "models:\n  - name: 'X'\n"],
    ["an unknown key", EXCERPT.replace("  provider: 'OpenAI'", "  vendor: 'OpenAI'")],
    ["no name", "- provider: 'Google'\n  release_status: 'GA'\n"],
    ["no provider", "- name: 'X 1'\n  release_status: 'GA'\n"],
    ["an empty name", "- name: ''\n  provider: 'Google'\n  release_status: 'GA'\n"],
    ["a web page", "<!DOCTYPE html>"],
  ])("a changed file fails, naming it and the way round: %s", async (_what, text) => {
    const failing = liveList("copilot", {}, serving(text) as typeof fetch);
    await expect(failing).rejects.toThrow(COPILOT_MODELS_URL);
    await expect(failing).rejects.toThrow('"list" input');
  });

  it("a moved file fails the same way", async () => {
    await expect(liveList("copilot", {}, serving("404: Not Found", 404) as typeof fetch)).rejects.toThrow(/answered 404.*"list" input/s);
  });
});

describe("the last record", () => {
  const gh = (steps: Record<string, string>, download = true) => (args: string[]) => {
    if (args[1].includes("/workflows/")) return { ok: true, out: Object.keys(steps).join("\n") };
    const id = /runs\/(\d+)\/jobs/.exec(args[1])?.[1];
    if (id) return { ok: true, out: JSON.stringify([{ name: steps[id], conclusion: "success" }]) };
    expect(args).toEqual(["run", "download", "2", "--repo", "o/r", "--name", ARTIFACT, "--dir", "d"]);
    return { ok: download, out: download ? "" : "no artifact matches" };
  };

  it("comes from the newest run that recorded one, skipping dry runs", () => {
    expect(downloadRecord(gh({ 3: "Compare", 2: RECORD_STEP }), "o/r", "d")).toBe(true);
    expect(downloadRecord(gh({}), "o/r", "d")).toBe(false);
  });

  it("an expired record, or GitHub not answering, fails instead of starting over", () => {
    expect(() => downloadRecord(gh({ 2: RECORD_STEP }, false), "o/r", "d")).toThrow(/fresh/);
    expect(() => downloadRecord(() => ({ ok: false, out: "HTTP 502" }), "o/r", "d")).toThrow("502");
  });
});

describe("the benchmark compares two models (V.9's command, against a stand-in)", () => {
  it("prints the catch rate and cost of each", async () => {
    const answers = (async () => new Response(JSON.stringify({ status: "completed", steps: [{ type: "model_output", content: [{ type: "text", text: '{"findings": []}' }] }], usage: { total_input_tokens: 1000, total_output_tokens: 100 } }))) as typeof fetch;
    vi.stubGlobal("fetch", answers);
    const lines: string[] = [];
    try {
      for (const model of ["gemini-4-hydrogen", "gemini-4-carbon"]) expect(await testReview(["--benchmark", "--model", model], { TEST_REVIEW_PROVIDER: "gemini", GEMINI_API_KEY: "stand-in" }, (l) => lines.push(l))).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
    const totals = lines.filter((l) => l.includes(": caught "));
    const expected = loadCases().reduce((n, c) => n + c.expect.length, 0);
    expect(totals).toHaveLength(2);
    expect(totals[0]).toMatch(new RegExp(`^gemini-4-hydrogen \\(medium\\): caught 0 of ${expected}; cost \\$0\\.\\d{4}$`));
    expect(totals[1]).toMatch(new RegExp(`^gemini-4-carbon \\(medium\\): caught 0 of ${expected}; cost \\$0\\.\\d{4}$`));
  }, 30_000); // makes a git repository for every case, twice: over 5 s on a busy machine
});
