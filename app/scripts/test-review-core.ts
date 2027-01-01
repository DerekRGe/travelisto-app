/**
 * The review itself (roadmap V.9): which model, the prompt, the strict answer, and what may be posted. The command line is
 * scripts/test-review.ts. The prompt and the model list are files in test-review/ beside the script, so whoever runs the
 * base branch's script gets the base branch's reviewer.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { type AuthorInput, authorLines, type Authorship, authorship, excludedFamilies, familyName } from "./test-review-author.ts";
import { type Block, gather, type Material } from "./test-review-context.ts";
import { type Provider, ProviderError, type ProviderName, type Usage } from "./test-review-providers.ts";

export const CONFIG_DIR = path.resolve(import.meta.dirname, "..", "..", "test-review");
export const TIMEOUT_MS = 10 * 60_000;
export const TOO_LARGE = "too large to review; review by hand";

export type Choice = { model: string; effort: string };
export type Family = { family: string; providers: Partial<Record<ProviderName, { default: Choice; stepUp: Choice }>> };
/** US dollars per million tokens. */
export type Price = { input: number; output: number };
export type Config = { families: Family[]; prices: Partial<Record<ProviderName, Record<string, Price>>> };
export type Pick = Choice & { family: string; steppedUp: boolean };

export const readConfig = (dir = CONFIG_DIR): Config => JSON.parse(readFileSync(path.join(dir, "models.json"), "utf8")) as Config;
export const readPrompt = (dir = CONFIG_DIR): string => readFileSync(path.join(dir, "prompt.md"), "utf8");

/** The first family the provider serves that is not excluded (V.11 excludes the author's). `model` overrides the model only. */
export function pickModel(config: Config, provider: ProviderName, { stepUp = false, exclude = new Set<string>(), model }: { stepUp?: boolean; exclude?: ReadonlySet<string>; model?: string } = {}): Pick {
  const family = config.families.find((f) => !exclude.has(f.family) && f.providers[provider]);
  const entry = family?.providers[provider];
  if (!family || !entry) throw new ProviderError(`no family in models.json can review through ${provider}`);
  const choice = stepUp ? entry.stepUp : entry.default;
  if (model !== undefined && !/^[\w][\w.:-]*$/.test(model)) throw new ProviderError("that is not a model id");
  return { family: family.family, steppedUp: stepUp, effort: choice.effort, model: model ?? choice.model };
}

export function costOf(config: Config, provider: ProviderName, model: string, usage: Usage | undefined): number | null {
  const price = config.prices[provider]?.[model];
  return price && usage ? (usage.inputTokens * price.input + usage.outputTokens * price.output) / 1_000_000 : null;
}

/** The pull request's text, each piece fenced by a delimiter nobody who wrote it could know. */
export function buildData(blocks: Block[], delimiter: string): string {
  return blocks.map((b) => `<<<${delimiter} ${b.label} ${JSON.stringify(b.path)}>>>\n${b.text}\n<<<END ${delimiter}>>>`).join("\n\n");
}

export const SEVERITIES = ["blocker", "should-fix", "note"] as const;
export type Severity = (typeof SEVERITIES)[number];
export type Finding = { file: string; line: number; severity: Severity; reason: string };

export class MalformedAnswer extends Error {}

const exactKeys = (value: unknown, keys: string[]): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) && Object.keys(value).sort().join() === [...keys].sort().join();

/** Exactly `{"findings": [{file, line, severity, reason}]}`, alone or in one code fence. Anything else throws. */
export function parseAnswer(text: string): Finding[] {
  const bare = text.trim().replace(/^```(?:json)?\n([\s\S]*)\n```$/, "$1");
  let parsed: unknown;
  try {
    parsed = JSON.parse(bare);
  } catch {
    throw new MalformedAnswer("the answer is not JSON");
  }
  if (!exactKeys(parsed, ["findings"]) || !Array.isArray(parsed.findings)) throw new MalformedAnswer('the answer is not {"findings": [...]}');
  if (parsed.findings.length > 100) throw new MalformedAnswer("the answer has more than 100 findings");
  return parsed.findings.map((f: unknown, i) => {
    if (
      !exactKeys(f, ["file", "line", "severity", "reason"]) ||
      typeof f.file !== "string" || !f.file ||
      !Number.isInteger(f.line) || (f.line as number) < 1 ||
      !SEVERITIES.includes(f.severity as Severity) ||
      typeof f.reason !== "string" || !f.reason
    )
      throw new MalformedAnswer(`finding ${i + 1} is not {file, line, severity, reason}`);
    return f as Finding;
  });
}

/**
 * Text from the model or the pull request, made safe to post: one line, nobody mentioned, no HTML (so no comment that could
 * pass for the review's own marker), no link syntax, no invisible or direction-changing characters.
 */
export function sanitize(text: string, max = 1500): string {
  return text
    // Format characters (zero-width, direction) go without a trace, so none can sit between an @ and its name.
    .replace(/\p{Cf}+/gu, "")
    .replace(/[\p{Cc}\s]+/gu, " ")
    .replace(/@+(?=[\p{L}\p{N}_-])/gu, "")
    .trim()
    .slice(0, max)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/[[\]`]/g, "\\$&");
}

export type Status = "not-needed" | "not-configured" | "too-large" | "passed" | "findings" | "failed";
export type Outcome = {
  status: Status;
  message: string;
  findings: Finding[];
  provider?: ProviderName;
  pick?: Pick;
  stepUp: string[];
  /** How many files were not sent, for size. */
  leftOut?: number;
  usage?: Usage;
  costUsd: number | null;
  /** Set when the pull request's body and commits were given (V.11). */
  author?: Authorship;
};

export type Options = {
  repo: string;
  base: string;
  head: string;
  provider: Provider | null;
  config: Config;
  prompt: string;
  model?: string;
  /** The pull request's body and commit messages: the families that wrote it do not review it. */
  author?: AuthorInput;
  /** Benchmark runs compare one model at one effort, whatever the case touches. */
  noStepUp?: boolean;
  delimiter?: string;
  cap?: number;
};

const done = (status: Status, message: string, more: Partial<Outcome> = {}): Outcome => ({ status, message, findings: [], stepUp: [], costUsd: null, ...more });

export async function review(options: Options): Promise<Outcome> {
  const material: Material = gather(options.repo, options.base, options.head, options.cap);
  const author = options.author && authorship(options.author);
  const end = (status: Status, message: string, more: Partial<Outcome> = {}) => done(status, message, { author, ...more });
  if (material.kind === "not-needed") return end("not-needed", "no test changed");
  if (!options.provider) return end("not-configured", "TEST_REVIEW_PROVIDER is off");
  if (material.kind === "too-large") return end("too-large", TOO_LARGE);

  const { provider, config } = options;
  const stepUp = options.noStepUp ? [] : material.stepUp;
  const exclude = author ? excludedFamilies(author, config.families.map((f) => f.family)) : new Set<string>();
  // Fails closed: a family never reviews its own tests, so with none left no model is called.
  if (exclude.size && !config.families.some((f) => !exclude.has(f.family) && f.providers[provider.name])) {
    return end("failed", `the review failed: every family that ${provider.name} can review with may have written this (excluded: ${[...exclude].map(familyName).join(", ")}); review by hand`);
  }
  const pick = pickModel(config, provider.name, { stepUp: stepUp.length > 0, exclude, model: options.model });
  const delimiter = options.delimiter ?? `DATA-${randomBytes(16).toString("hex")}`;
  const spent = (usage: Usage | undefined) => ({ provider: provider.name, pick, stepUp, leftOut: material.leftOut.length, usage, costUsd: costOf(config, provider.name, pick.model, usage) });

  let usage: Usage | undefined;
  try {
    const answer = await provider.review({
      instructions: options.prompt.replaceAll("{{DELIMITER}}", delimiter),
      data: buildData(material.blocks, delimiter),
      model: pick.model,
      effort: pick.effort,
      timeoutMs: TIMEOUT_MS,
    });
    usage = answer.usage;
    const findings = parseAnswer(answer.text);
    return end(findings.length ? "findings" : "passed", findings.length ? `${findings.length} finding${findings.length === 1 ? "" : "s"}` : "no findings", { ...spent(usage), findings });
  } catch (error) {
    // Fails closed: no answer, or one that cannot be read, is never a pass. The model's own text is not repeated.
    if (error instanceof MalformedAnswer) return end("failed", `the review failed, malformed answer: ${error.message}`, spent(usage));
    if (error instanceof ProviderError) return end("failed", `the review failed: ${error.message}`, spent(error.usage));
    throw error;
  }
}

export const isBlocked = (outcome: Outcome): boolean => outcome.findings.some((f) => f.severity === "blocker");

export function describeCost(usage: Usage | undefined, costUsd: number | null): string {
  if (!usage) return "usage not reported";
  return `${usage.inputTokens} tokens in, ${usage.outputTokens} out${usage.estimated ? " (estimated)" : ""}, ${costUsd === null ? "price unknown" : `about $${costUsd.toFixed(4)}`}`;
}

/** The outcome as markdown for a comment. V.10 puts its own marker above it; nothing from the model can write one. */
export function renderComment(outcome: Outcome): string {
  const lines = [`## Test review: ${sanitize(outcome.message)}`, ""];
  if (outcome.author) lines.push(...authorLines(outcome.author));
  if (outcome.pick) {
    const why = outcome.stepUp.length ? `, stepped up because the change ${outcome.stepUp.join(" and ")}` : "";
    lines.push(`Reviewer: ${outcome.pick.family}, ${outcome.pick.model} (${outcome.pick.effort}) through ${outcome.provider}${why}. ${describeCost(outcome.usage, outcome.costUsd)}.`);
    if (outcome.author) lines.push("It is the first family in models.json that is not excluded as the author's.");
  }
  if (outcome.leftOut) lines.push(`The change is large: ${outcome.leftOut} file(s) the tests use were not sent whole, the least telling first. The tests' own changes were read in full.`);
  if (outcome.findings.length) lines.push("", ...outcome.findings.map((f) => `- **${f.severity}** ${sanitize(f.file, 200)}:${f.line} ${sanitize(f.reason)}`));
  return lines.join("\n");
}
