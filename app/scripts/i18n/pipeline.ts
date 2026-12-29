/**
 * The steps of translate-content.ts that decide what gets published, apart from the CLI around
 * them. Whatever comes from the model, the cache or an override goes through checkTranslation.
 */
import type { Segment } from "./segments";
import { factsDiff } from "../../src/shared/facts";
import { checkTranslation, type Protected, protectSegment, restoreSegment } from "./trusted";

const brief = (s: Segment) => s.text.slice(0, 80).replace(/\s+/g, " ");
/** Why an answer was refused; for a changed fact, which one: the sentence alone does not say what the check compared. */
const because = (why: string, s: Segment, out: string) => (why === "protected facts changed" ? `${why} (${factsDiff(s.text, out) || "the same facts, on another line"})` : why);

/** Cache hits that are still good. Refused rows are re-translated and overwritten. */
export function usableCached(segments: Segment[], cache: Map<string, string>) {
  const done = new Map<string, string>();
  const refused: string[] = [];
  for (const s of segments) {
    const hit = cache.get(s.hash);
    if (hit === undefined) continue;
    const r = checkTranslation(s.text, hit, s.html);
    if ("text" in r) done.set(s.hash, hit);
    else refused.push(`${r.why}: ${brief(s)}`);
  }
  return { done, refused };
}

/** Hand-fixed translations win over the machine's, if they pass the same check. Returns what was refused. */
export function applyOverrides(done: Map<string, string>, segments: Segment[], overrides: Record<string, string>): string[] {
  const bySource = new Map(segments.map((s) => [s.hash, s]));
  const refused: string[] = [];
  for (const [h, text] of Object.entries(overrides)) {
    const s = bySource.get(h);
    if (!s) continue;
    const r = checkTranslation(s.text, text, s.html);
    if ("text" in r) done.set(h, text);
    else refused.push(`${r.why}: ${brief(s)}`);
  }
  return refused;
}

/** Sends one batch with its facts as placeholders and keeps the answers that survive restoring and checking. */
export async function translateBatch(batch: Segment[], call: (wires: Protected[]) => Promise<Record<string, string>>) {
  const wires = batch.map((s) => protectSegment(s.text, s.html));
  const answer = await call(wires);
  const accepted = new Map<string, string>();
  const rejected: string[] = [];
  const failed: string[] = [];
  batch.forEach((s, i) => {
    const out = answer[String(i)];
    const restored = typeof out === "string" ? restoreSegment(out, wires[i], s.html) : { why: "missing" };
    const checked = "text" in restored ? checkTranslation(s.text, restored.text, s.html) : restored;
    if ("why" in checked) {
      rejected.push(`${because(checked.why, s, "text" in restored ? restored.text : "")}: ${brief(s)}`);
      failed.push(s.hash);
    }
    // Stored with the facts restored, the same shape as every older cache row.
    else accepted.set(s.hash, (restored as { text: string }).text);
  });
  return { accepted, rejected, failed };
}

/** How many answers that fail the checks a segment gets before it is left in English. */
export const MAX_TRIES = 2;

/**
 * What to send this run. A segment whose answers failed the checks MAX_TRIES times is left out: the model gives the
 * same kind of answer again, so every deploy would pay for it and wait on it for nothing. It stays English until its
 * English changes (a new hash), the prompt version is bumped, someone fixes it by hand in i18n/overrides.es-MX.json,
 * or a run asks for them again (`retry`).
 */
export function toTranslate(segments: Segment[], done: Map<string, string>, failures: Map<string, number>, retry = false) {
  const todo: Segment[] = [];
  const givenUp: Segment[] = [];
  for (const s of segments) {
    if (done.has(s.hash)) continue;
    if (!retry && (failures.get(s.hash) ?? 0) >= MAX_TRIES) givenUp.push(s);
    else todo.push(s);
  }
  return { todo, givenUp };
}
