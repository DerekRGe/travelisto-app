/**
 * A second opinion on a change's tests from a model (roadmap V.9). From app/:
 *
 *   npm run test-review -- --base <commit> --head <commit> [--repo <dir>] [--model <id>] [--out <file.json>]
 *   ... --author <file.json>   {"body": string, "commits": string[]}: the families that wrote the pull request do not
 *                              review it (scripts/test-review-author.ts). Not with --model, which could name a model of
 *                              the author's own family
 *   npm run test-review -- --base <commit> --head <commit> --dry-run      what would be sent; calls nothing
 *   npm run test-review -- --benchmark [--model <id>]                    catch rate and cost; a paid call per case
 *
 * TEST_REVIEW_PROVIDER is off (the default), copilot (with COPILOT_GITHUB_TOKEN and the `copilot` CLI) or gemini (with
 * GEMINI_API_KEY). Full commit ids only. The head is read as text and never run (scripts/test-review-context.ts).
 * Exit 0: nothing blocks. 1: a `blocker` finding. 2: no review (failed, too large, or wrong use).
 * Plain `node` (type stripping) runs it: it and what it imports use only Node's own modules.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { unknownFlag, wantsHelp } from "./cli-flags.ts";
import { parseAuthorInput } from "./test-review-author.ts";
import { benchmark } from "./test-review-benchmark.ts";
import { gather } from "./test-review-context.ts";
import { describeCost, isBlocked, type Outcome, readConfig, readPrompt, renderComment, review, sanitize, TOO_LARGE } from "./test-review-core.ts";
import { providerFromEnv } from "./test-review-providers.ts";

const USAGE = "usage: test-review --base <commit> --head <commit> [--repo <dir>] [--model <id>] [--out <file>] [--author <file>] [--dry-run] | --benchmark [--model <id>]";

export const exitCode = (outcome: Outcome): number => (outcome.status === "failed" || outcome.status === "too-large" ? 2 : isBlocked(outcome) ? 1 : 0);

export async function main(argv: string[], env: NodeJS.ProcessEnv, log: (line: string) => void = console.log): Promise<number> {
  if (wantsHelp(argv)) {
    log(USAGE);
    return 0;
  }
  const bad = unknownFlag(argv, { value: ["base", "head", "repo", "model", "out", "author"], bare: ["benchmark", "dry-run"] });
  if (bad) {
    log(`test-review: unknown flag ${bad}\n${USAGE}`);
    return 2;
  }
  const flag = (name: string): string | undefined => {
    const at = argv.indexOf(`--${name}`);
    return at < 0 ? undefined : argv[at + 1];
  };
  const model = flag("model");

  if (argv.includes("--benchmark")) {
    const provider = providerFromEnv(env);
    if (!provider) {
      log("test-review: set TEST_REVIEW_PROVIDER to copilot or gemini to run the benchmark.");
      return 2;
    }
    const result = await benchmark({ provider, config: readConfig(), prompt: readPrompt(), model });
    for (const c of result.cases) log(`${c.caught === c.expected ? "caught" : "MISSED"}  ${c.name}  ${describeCost(c.usage, c.costUsd)}${c.status === "failed" ? `  (${sanitize(c.message)})` : ""}`);
    log(`${result.model} (${result.effort}): caught ${result.caught} of ${result.expected}; cost ${result.costUsd === null ? "unknown" : `$${result.costUsd.toFixed(4)}`}`);
    return result.cases.some((c) => c.status === "failed") ? 2 : 0;
  }

  const base = flag("base");
  const head = flag("head");
  if (!base || !head) {
    log(USAGE);
    return 2;
  }
  const repo = path.resolve(flag("repo") ?? path.join(import.meta.dirname, "..", ".."));
  if (argv.includes("--dry-run")) {
    const material = gather(repo, base, head);
    if (material.kind === "not-needed") log("no test changed");
    else if (material.kind === "too-large") log(TOO_LARGE);
    else {
      for (const b of material.blocks) log(`${b.label}: ${sanitize(b.path, 200)} (${b.text.length})`);
      log(`${material.chars} characters; step up: ${material.stepUp.join(", ") || "no"}`);
    }
    return material.kind === "too-large" ? 2 : 0;
  }
  const authorFile = flag("author");
  // A flag with no file must not turn into a review that excludes nobody.
  if (argv.includes("--author") && !authorFile) {
    log(USAGE);
    return 2;
  }
  if (authorFile && argv.includes("--model")) {
    log("test-review: --model cannot be used with --author: the model must come from models.json, or a family could review its own tests.");
    return 2;
  }
  const author = authorFile ? parseAuthorInput(readFileSync(authorFile, "utf8")) : undefined;
  const outcome = await review({ repo, base, head, provider: providerFromEnv(env), config: readConfig(), prompt: readPrompt(), model, author });
  const comment = renderComment(outcome);
  log(comment);
  const out = flag("out");
  // Everything written is fit to post: the findings' text is the sanitized one.
  if (out) writeFileSync(out, `${JSON.stringify({ ...outcome, message: sanitize(outcome.message), findings: outcome.findings.map((f) => ({ ...f, file: sanitize(f.file, 200), reason: sanitize(f.reason) })), comment }, null, 2)}\n`);
  return exitCode(outcome);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2), process.env).then(
    (code) => {
      process.exitCode = code;
    },
    (error: Error) => {
      // Our own messages and git's: a provider's are scrubbed where they are made.
      console.error(`test-review: ${sanitize(error.message)}`);
      process.exitCode = 2;
    },
  );
}
