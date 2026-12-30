/**
 * The assistants' command lines behind a translation (roadmap G.3): what each is started with, and that an answer from any of them goes
 * through the same checks. `claude` and `codex` are stand-ins on the PATH that save what they were given and print a prepared answer.
 */
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assistantCaller, pickAssistant, runBatches } from "./run";
import type { Segment } from "./segments";

const SYSTEM = "The rules.";
const segments: Segment[] = [
  { hash: "h0", text: "Meet at 09:30 by the gate", html: false },
  { hash: "h1", text: "Bring a coat", html: false },
];
const GOOD = { "0": "Nos vemos a las {{F0}} junto a la entrada", "1": "Lleva un abrigo" };

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "fake-cli-"));
  vi.stubEnv("PATH", `${dir}${path.delimiter}${process.env.PATH}`);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

/** A command that saves its arguments and stdin, prints `out` and ends with `code`. */
function fake(name: "claude" | "codex", out: string, code = 0) {
  writeFileSync(path.join(dir, "answer"), out);
  const file = path.join(dir, name);
  writeFileSync(
    file,
    `#!${process.execPath}\nconst fs=require("fs");const d=${JSON.stringify(dir)}+"/";fs.writeFileSync(d+"args",JSON.stringify(process.argv.slice(2)));const input=fs.readFileSync(0);fs.writeFileSync(d+"stdin",input);process.stderr.write("PRIVATE "+input);process.stdout.write(fs.readFileSync(d+"answer"));process.exitCode=${code};\n`,
  );
  chmodSync(file, 0o755);
}
const given = () => ({ args: JSON.parse(readFileSync(path.join(dir, "args"), "utf8")) as string[], stdin: readFileSync(path.join(dir, "stdin"), "utf8") });
/** What each command prints for an answer: Claude's is in an envelope, Codex's is the text itself. */
const printed = { claude: (text: string) => JSON.stringify({ result: text }), chatgpt: (text: string) => text };
const command = { claude: "claude", chatgpt: "codex" } as const;

async function translate(assistant: "claude" | "chatgpt", model?: string) {
  const lines: string[] = [];
  const done = new Map<string, string>();
  const result = await runBatches(segments, done, { call: assistantCaller(assistant, SYSTEM, model), deadline: Date.now() + 60_000, concurrency: 1, log: (l) => lines.push(l) });
  return { ...result, done, lines };
}

describe.each(["claude", "chatgpt"] as const)("translation through %s", (assistant) => {
  const answers = (text: string, code = 0) => fake(command[assistant], printed[assistant](text), code);

  it("keeps a good answer, with the facts put back from the English", async () => {
    answers(JSON.stringify(GOOD));
    const r = await translate(assistant);
    expect([...r.done]).toEqual([["h0", "Nos vemos a las 09:30 junto a la entrada"], ["h1", "Lleva un abrigo"]]);
    expect(r.failed).toEqual([]);
    expect(given().stdin).toContain('{"id":"0","text":"Meet at {{F0}} by the gate"}');
  });

  it("takes an answer in a code fence", async () => {
    answers(`\`\`\`json\n${JSON.stringify(GOOD)}\n\`\`\``);
    expect((await translate(assistant)).done.size).toBe(2);
  });

  it("refuses the lines that lost or changed a fact, or are missing, and keeps the rest", async () => {
    answers(JSON.stringify({ "0": "Nos vemos a las 10:30 junto a la entrada", "1": GOOD["1"] }));
    const changed = await translate(assistant);
    expect([...changed.done.keys()]).toEqual(["h1"]);
    expect(changed.failed).toEqual(["h0"]);
    answers(JSON.stringify({ "0": GOOD["0"] }));
    const missing = await translate(assistant);
    expect([...missing.done.keys()]).toEqual(["h0"]);
    expect(missing.failed).toEqual(["h1"]);
  });

  it.each([
    ["text that is not JSON", "Sure! Here it is.", 0],
    ["a list", "[]", 0],
    ["an answer from a command that failed", JSON.stringify(GOOD), 1],
  ])("keeps nothing from %s", async (_what, text, code) => {
    answers(text, code);
    const r = await translate(assistant);
    expect(r.done.size).toBe(0);
    expect(r.failed).toEqual([]); // not the lines' fault: they are asked for again next run
    expect(r.lines).toEqual([expect.stringMatching(/^batch failed: /)]);
  });

  it.each([["that failed", 1], ["that is not JSON", 0]])("never logs the text of an answer %s", async (_what, code) => {
    answers("PRIVATE-TEXT and more of it", code);
    const { lines } = await translate(assistant);
    expect(lines).toHaveLength(1);
    expect(lines.join()).not.toContain("PRIVATE");
  });

  it("says so when the command is not installed", async () => {
    vi.stubEnv("PATH", dir);
    expect((await translate(assistant)).lines).toEqual([expect.stringContaining(`${command[assistant]} could not be started`)]);
  });
});

describe("how each command is started", () => {
  it("Claude: no tools, the rules as its system prompt, sonnet unless a model is named", async () => {
    fake("claude", printed.claude(JSON.stringify(GOOD)));
    await translate("claude");
    expect(given().args).toEqual(["-p", "--model", "sonnet", "--output-format", "json", "--tools", "", "--no-session-persistence", "--system-prompt", SYSTEM, "Translate these segments."]);
    await translate("claude", "haiku");
    expect(given().args.slice(1, 3)).toEqual(["--model", "haiku"]);
  });

  it("Codex: no shell, no web, read-only, none of the person's settings; the rules come before the text", async () => {
    fake("codex", JSON.stringify(GOOD));
    await translate("chatgpt");
    const { args, stdin } = given();
    const off = args.filter((_, i) => args[i - 1] === "--disable");
    expect(off).toEqual(expect.arrayContaining(["shell_tool", "unified_exec", "apps", "plugins", "hooks", "multi_agent", "view_image", "browser_use", "computer_use"]));
    expect(args.slice(0, 7)).toEqual(["exec", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check", "--sandbox", "read-only"]);
    expect(args).toContain('web_search="disabled"');
    expect(args).not.toContain("--model");
    expect(stdin.startsWith(SYSTEM)).toBe(true);
    await translate("chatgpt", "gpt-x");
    expect(given().args.slice(-3)).toEqual(["--model", "gpt-x", "-"]);
  });

  it("Gemini is refused, not guessed at", () => {
    expect(() => assistantCaller("gemini", SYSTEM)).toThrow(/Gemini is not built/);
  });
});

describe("which assistant translates", () => {
  it("--assistant wins over ASSISTANT, and must be a known name", () => {
    expect(pickAssistant("chatgpt", { ASSISTANT: "claude" })).toBe("chatgpt");
    expect(() => pickAssistant("chatgtp", {})).toThrow(/claude, chatgpt, gemini/);
  });
  it.each([[undefined, "claude"], ["chatgpt", "chatgpt"], ["chatgtp", "claude"]])("ASSISTANT=%s: %s", (value, picked) => {
    expect(pickAssistant(undefined, { ASSISTANT: value })).toBe(picked);
  });
});
