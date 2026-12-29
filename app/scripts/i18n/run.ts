/**
 * The steps of the Spanish translation that both commands share (scripts/translate-content.ts for the deploy's built plan,
 * scripts/translate-published.ts for a trip's published versions): the prompt, the Claude Code CLI call, the batching and the
 * loop that sends batches until the clock runs out. What decides whether an answer is kept stays in ./pipeline.ts.
 *
 * The model is only ever reached through the Claude Code CLI (`claude -p`, the trip owner's subscription): there is no API key
 * and no model call in the Worker. A caller passes its own `call` to `runBatches`, which is how the tests replace the model.
 */
import { spawn } from "node:child_process";
import os from "node:os";
import { translateBatch } from "./pipeline";
import type { Segment } from "./segments";
import type { Protected } from "./trusted";

export const LANG = "es-MX";
/**
 * Part of every segment's hash: bump it to re-translate everything (prompt or glossary rewrite).
 * Not needed for the checks in i18n/trusted.ts: old rows are re-checked when consumed, and only the
 * ones that fail are sent again.
 */
export const PROMPT_VERSION = "es-MX-1";
/** Rows in the same cache that count failed answers per segment: text is the count. No translation is ever read from them. */
export const FAILED_LANG = `${LANG}:failed`;
export const BATCH_CHARS = 9000;

export type ModelCall = (wires: Protected[]) => Promise<Record<string, string>>;

export const systemPrompt = (country: string, glossary: string) => `You translate a family's ${country} trip plan from English into Mexican Spanish for relatives who read only Spanish.

Rules:
- Mexican Spanish, informal tú (ustedes for the group). Natural and plain, like the English. Keep it the same length or shorter.
- Input is JSON: {"segments": [{"id": "...", "text": "..."}]}. Reply with ONLY a JSON object mapping each id to its translation: {"<id>": "<translation>"}. No commentary, no code fences.
- Some segments are HTML. Keep every tag, attribute and attribute value exactly as it is (ids, href, data-task-id, checkboxes); translate only the human-readable text between tags.
- Tokens like {{F0}} stand for protected facts (times, dates, prices, flight and train numbers, phone numbers, URLs). Keep every token exactly once, exactly as written, and move it where the sentence needs it. Never translate, renumber, respace or drop one.
- Write each number the way the English does: a number in words stays in words ("Fifty yuan" → "Cincuenta yuanes"), digits stay digits.
- Never change: names in a local language and their diacritics, HTML comments (<!-- … -->), ISO dates (2027-02-09), times (14:30), prices and currency symbols (€, $, £), numbers, flight numbers (AB214, XY270), URLs, emoji, and the names of people, hotels, restaurants, shops, apps and brands (Trip.com, Google Maps, Uber).
- Place names stay as written in English.
- Place names that are given in two languages keep both as written ("Mount Test / Local Name").
- Dish and food names: keep the name as written, and add a few Spanish words only if the English did.
- Abbreviations: TBD → por definir, approx./~ stay.
- Follow this glossary:

${glossary}`;

/** The model call through the Claude Code CLI, outside the repo so no CLAUDE.md or project settings load; no tools are needed. */
export function claudeCaller(system: string, model: string): ModelCall {
  return (wires) => {
    const input = JSON.stringify({ segments: wires.map((w, i) => ({ id: String(i), text: w.wire })) });
    return new Promise((resolve, reject) => {
      const child = spawn("claude", ["-p", "--model", model, "--output-format", "json", "--tools", "", "--no-session-persistence", "--system-prompt", system, "Translate these segments."], {
        cwd: os.tmpdir(),
        stdio: ["pipe", "pipe", "pipe"],
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (err += d));
      const timer = setTimeout(() => child.kill("SIGTERM"), 6 * 60_000);
      child.on("close", (code) => {
        clearTimeout(timer);
        try {
          if (code !== 0) throw new Error(`claude exited ${code}: ${(err || out).slice(0, 300)}`);
          const envelope = JSON.parse(out) as { result?: string; is_error?: boolean };
          if (envelope.is_error || typeof envelope.result !== "string") throw new Error(`claude error: ${out.slice(0, 300)}`);
          const body = envelope.result.trim().replace(/^```(?:json)?\s*/, "").replace(/```\s*$/, "");
          resolve(JSON.parse(body) as Record<string, string>);
        } catch (e) {
          reject(e);
        }
      });
      child.stdin.end(input);
    });
  };
}

function batches(segs: Segment[]): Segment[][] {
  const out: Segment[][] = [];
  let cur: Segment[] = [];
  let size = 0;
  for (const s of segs) {
    if (cur.length && size + s.text.length > BATCH_CHARS) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(s);
    size += s.text.length;
  }
  if (cur.length) out.push(cur);
  return out;
}

export interface RunOptions {
  call: ModelCall;
  deadline: number;
  concurrency: number;
  log: (line: string) => void;
  /** After each finished batch, with how many batches are done and everything translated so far this run. */
  afterBatch?: (finished: number, fresh: Map<string, string>) => void;
}

/**
 * Sends `todo` in batches until the deadline. Accepted answers are added to `done` (and returned in `fresh`); answers that failed the
 * checks are returned for the failure count. A batch whose call throws is skipped; three in a row with nothing translated stop the run
 * (not signed in, or out of usage).
 */
export async function runBatches(todo: Segment[], done: Map<string, string>, opts: RunOptions) {
  const fresh = new Map<string, string>();
  const rejected: string[] = [];
  const failed: string[] = [];
  const queue = batches(todo);
  const total = queue.length;
  let batchFailures = 0;
  let finished = 0;
  const worker = async () => {
    for (let b = queue.shift(); b; b = queue.shift()) {
      if (Date.now() > opts.deadline) return;
      try {
        const { accepted, rejected: bad, failed: badHashes } = await translateBatch(b, opts.call);
        rejected.push(...bad);
        failed.push(...badHashes);
        for (const [h, t] of accepted) {
          done.set(h, t);
          fresh.set(h, t);
        }
        finished++;
        opts.log(`batch ${finished}/${total} done (${fresh.size} new so far)`);
        opts.afterBatch?.(finished, fresh);
      } catch (e) {
        batchFailures++;
        opts.log(`batch failed: ${(e as Error).message.split("\n")[0]}`);
        if (batchFailures >= 3 && !fresh.size) queue.length = 0;
      }
    }
  };
  await Promise.all(Array.from({ length: opts.concurrency }, worker));
  return { fresh, rejected, failed };
}
