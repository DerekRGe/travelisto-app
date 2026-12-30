/**
 * The two ways to reach a reviewer (roadmap V.9), behind one interface. Neither gets a tool. A key comes from the environment,
 * goes into one header (Gemini) or the child's environment (Copilot), never into an address or an argument, and every error
 * message is scrubbed of it.
 *
 * Read on 2026-12-29:
 *   https://aistudio.google.com/api-reference/interactions-api      (request, response and usage fields, `store`)
 *   https://ai.google.dev/gemini-api/docs/structured-output         (`response_format`, the `Api-Revision` header)
 *   https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference   (flags, the token variable)
 *   https://docs.github.com/en/copilot/how-tos/copilot-cli/automate-copilot-cli/run-cli-programmatically   (a prompt on stdin)
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export type ProviderName = "copilot" | "gemini";
export type Usage = { inputTokens: number; outputTokens: number; /** True when counted from the text's length, not reported by the provider. */ estimated: boolean };
export type Request = { instructions: string; data: string; model: string; effort: string; timeoutMs: number };
export type Answer = { text: string; usage: Usage };
export type Provider = { name: ProviderName; review(request: Request): Promise<Answer> };

/** A failed call. `usage` is there when the provider had already billed it. */
export class ProviderError extends Error {
  readonly usage?: Usage;
  constructor(message: string, usage?: Usage) {
    super(message);
    this.usage = usage;
  }
}

export const KEY_VARIABLE: Record<ProviderName, string> = { gemini: "GEMINI_API_KEY", copilot: "COPILOT_GITHUB_TOKEN" };

export const redact = (text: string, secret: string): string => (secret ? text.split(secret).join("[key]") : text);

/** A short, one-line, key-free piece of a provider's own words. */
const quote = (text: string, secret: string): string => redact(text, secret).replace(/\s+/g, " ").slice(0, 300);

export const ANSWER_SCHEMA = {
  type: "object",
  properties: {
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          file: { type: "string" },
          line: { type: "integer" },
          severity: { type: "string", enum: ["blocker", "should-fix", "note"] },
          reason: { type: "string" },
        },
        required: ["file", "line", "severity", "reason"],
      },
    },
  },
  required: ["findings"],
};

const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
/** Thought tokens are billed as output and count against this. */
const MAX_OUTPUT_TOKENS = 32_000;

type Interaction = {
  status?: string;
  steps?: { type?: string; content?: { type?: string; text?: string }[] }[];
  usage?: { total_input_tokens?: number; total_output_tokens?: number; total_thought_tokens?: number };
  error?: { message?: string };
};

export function geminiProvider(key: string, fetcher: typeof fetch = fetch): Provider {
  return {
    name: "gemini",
    async review({ instructions, data, model, effort, timeoutMs }) {
      let status: number;
      let raw: string;
      try {
        const response = await fetcher(GEMINI_URL, {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": key, "Api-Revision": "2026-05-20" },
          body: JSON.stringify({
            model,
            system_instruction: instructions,
            input: data,
            store: false,
            generation_config: { thinking_level: effort, max_output_tokens: MAX_OUTPUT_TOKENS },
            response_format: { type: "text", mime_type: "application/json", schema: ANSWER_SCHEMA },
          }),
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
        });
        status = response.status;
        raw = await response.text();
      } catch (error) {
        throw new ProviderError(`the Gemini request failed: ${quote((error as Error).message, key)}`);
      }
      let body: Interaction;
      try {
        body = JSON.parse(raw) as Interaction;
      } catch {
        throw new ProviderError(`Gemini answered ${status} with something that is not JSON`);
      }
      if (status !== 200) throw new ProviderError(`Gemini answered ${status}: ${quote(String(body.error?.message ?? "no message"), key)}`);
      const u = body.usage;
      const usage: Usage | undefined = u ? { inputTokens: u.total_input_tokens ?? 0, outputTokens: (u.total_output_tokens ?? 0) + (u.total_thought_tokens ?? 0), estimated: false } : undefined;
      if (body.status !== "completed") throw new ProviderError(`Gemini did not finish (status ${quote(String(body.status), key)})`, usage);
      const text = (body.steps ?? [])
        .filter((s) => s.type === "model_output")
        .flatMap((s) => s.content ?? [])
        .map((c) => (c.type === "text" ? (c.text ?? "") : ""))
        .join("");
      return { text, usage: usage ?? estimate(instructions + data, text) };
    },
  };
}

/** About four characters to a token: enough to show the size of a cost, and always marked as an estimate. */
export const estimate = (input: string, output: string): Usage => ({ inputTokens: Math.ceil(input.length / 4), outputTokens: Math.ceil(output.length / 4), estimated: true });

export type Run = (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; input: string; timeoutMs: number }) => Promise<{ code: number | null; stdout: string; stderr: string }>;

const run: Run = (command, args, { cwd, env, input, timeoutMs }) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, timeout: timeoutMs, killSignal: "SIGKILL", stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (c: string) => {
      stdout += c;
    });
    child.stderr.setEncoding("utf8").on("data", (c: string) => {
      stderr += c;
    });
    child.on("error", reject);
    child.stdin.on("error", () => {}); // a child that exits early: its exit code says so
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });

/** Every tool the command reference lists; deny rules on top, since a deny always wins. */
const COPILOT_TOOLS = "bash,powershell,list_bash,list_powershell,read_bash,read_powershell,stop_bash,stop_powershell,write_bash,write_powershell,apply_patch,create,edit,view,list_agents,read_agent,task,write_agent,ask_user,glob,grep,rg,run_program,skill,web_fetch";

export const copilotArgs = (model: string, effort: string, usageFile: string): string[] => [
  "--silent",
  "--no-ask-user",
  "--no-custom-instructions",
  "--disable-builtin-mcps",
  "--no-auto-update",
  "--available-tools=none",
  `--excluded-tools=${COPILOT_TOOLS}`,
  ...["shell", "write", "read", "url", "memory"].map((t) => `--deny-tool=${t}`),
  `--secret-env-vars=${KEY_VARIABLE.copilot}`,
  `--usage-output-file=${usageFile}`,
  `--model=${model}`,
  `--effort=${effort}`,
];

/** The tokens the CLI says it used. One review is one call, so its last call is all of it. Anything unexpected is null: the caller estimates. */
export function reportedUsage(file: string): Usage | null {
  try {
    const { lastCallInputTokens: inputTokens, lastCallOutputTokens: outputTokens } = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const counted = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0;
    return counted(inputTokens) && counted(outputTokens) ? { inputTokens, outputTokens, estimated: false } : null;
  } catch {
    return null;
  }
}

/** The Copilot CLI (installed by the caller), in an empty folder with an empty configuration, the prompt on stdin. */
export function copilotProvider(key: string, runner: Run = run): Provider {
  return {
    name: "copilot",
    async review({ instructions, data, model, effort, timeoutMs }) {
      const home = mkdtempSync(path.join(tmpdir(), "test-review-copilot-"));
      const usageFile = path.join(home, "usage.json");
      const input = `${instructions}\n\n${data}`;
      try {
        const env = { PATH: process.env.PATH, HOME: home, COPILOT_HOME: home, COPILOT_AUTO_UPDATE: "false", COPILOT_GITHUB_TOKEN: key };
        const { code, stdout, stderr } = await runner("copilot", copilotArgs(model, effort, usageFile), { cwd: home, env, input, timeoutMs });
        const usage = reportedUsage(usageFile) ?? estimate(input, stdout);
        if (code !== 0) throw new ProviderError(`Copilot CLI ${code === null ? "was stopped (timeout)" : `exited ${code}`}: ${quote(stderr, key)}`, usage);
        return { text: stdout, usage };
      } catch (error) {
        if (error instanceof ProviderError) throw error;
        throw new ProviderError(`Copilot CLI could not run: ${quote((error as Error).message, key)}`);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
  };
}

/** The provider `TEST_REVIEW_PROVIDER` names, or null when it is unset or `off`. */
export function providerFromEnv(env: NodeJS.ProcessEnv): Provider | null {
  const name = env.TEST_REVIEW_PROVIDER || "off";
  if (name === "off") return null;
  if (name !== "gemini" && name !== "copilot") throw new ProviderError("TEST_REVIEW_PROVIDER must be off, copilot or gemini");
  const key = env[KEY_VARIABLE[name]];
  if (!key) throw new ProviderError(`TEST_REVIEW_PROVIDER is ${name}, but ${KEY_VARIABLE[name]} is not set`);
  return name === "gemini" ? geminiProvider(key) : copilotProvider(key);
}
