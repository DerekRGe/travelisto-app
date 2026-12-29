/**
 * Pure helpers for translating the built plan bundles (docs/spanish-plan.md, phase 3).
 *
 * A bundle is walked as plain JSON. Strings under TEXT_KEYS are translated whole; strings under
 * HTML_KEYS are split into their top-level blocks (a paragraph, a list, a table, a heading), so a
 * one-word edit re-translates one block. Everything else (ids, slugs, dates, prices, urls,
 * Chinese names, statuses) is copied as is.
 */
import { createHash } from "node:crypto";
import { parseFragment, serializeOuter } from "parse5";
import { checkTranslation, escapeText } from "./trusted";

/** Readable plain-text fields of plan rows, day files and page metadata. */
export const TEXT_KEYS = new Set([
  "title",
  "summary",
  "text", // page headings and checklist tasks
  "name_en",
  "notes",
  "pros",
  "cons",
  "reason",
  "heights_note",
  "item",
  "room_type",
  "metro",
  "area",
  "beds",
  "dietary_notes",
  "dishes",
  "cuisine",
  "weather",
  "weather_note",
  "from_place",
  "to_place",
  "what",
  "duration",
  "smoking",
  "price_local_pp",
  "travel",
  "provider",
  "class",
  // Prepare tasks and tips (data/prep-*.csv) and guide summaries
  "why",
  "steps",
  "body",
  "tldr",
]);
export const HTML_KEYS = new Set(["html", "overviewHtml", "summaryHtml"]);

export interface Segment {
  hash: string;
  text: string;
  html: boolean;
}

/** Bump when the prompt or glossary changes in a way that should re-translate everything. */
export const hashOf = (text: string, salt: string) => createHash("sha256").update(`${salt}\n${text}`).digest("hex").slice(0, 32);

/** Worth sending: has letters, and isn't only Chinese, a number, a date or a url. */
export function translatable(s: string): boolean {
  const v = s.replace(/<[^>]*>/g, " ").trim();
  if (!/[A-Za-z]{2,}/.test(v)) return false;
  if (/^https?:\/\/\S+$/.test(v)) return false;
  return true;
}

/** Top-level blocks of an HTML fragment, each serialized as it came. Whitespace between them is kept as its own piece. */
export function splitHtml(html: string): string[] {
  const frag = parseFragment(html);
  return frag.childNodes.map((n) => ("tagName" in n ? serializeOuter(n) : "value" in n ? escapeText(String(n.value)) : `<!--${(n as { data: string }).data}-->`));
}

type Visit = (text: string, html: boolean) => string;

/** Rebuilds `value` with every translatable string passed through `visit` (which returns its replacement). */
export function mapBundle(value: unknown, visit: Visit, key?: string): unknown {
  if (Array.isArray(value)) return value.map((v) => mapBundle(v, visit, key));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapBundle(v, visit, k)]));
  }
  if (typeof value !== "string" || !key) return value;
  if (HTML_KEYS.has(key)) return splitHtml(value).map((block) => (translatable(block) ? visit(block, true) : block)).join("");
  if (TEXT_KEYS.has(key) && translatable(value)) return visit(value, false);
  return value;
}

/** Every distinct segment in the bundles, in first-seen order. */
export function collect(bundles: unknown[], salt: string): Segment[] {
  const seen = new Map<string, Segment>();
  for (const b of bundles)
    mapBundle(b, (text, html) => {
      const hash = hashOf(text, salt);
      if (!seen.has(hash)) seen.set(hash, { hash, text, html });
      return text;
    });
  return [...seen.values()];
}

/**
 * The bundle in the target language. A segment without a translation, or whose translation doesn't
 * pass checkTranslation here at the last step, stays English, wherever the translation came from.
 */
export function applyTranslations(bundle: unknown, salt: string, done: Map<string, string>): unknown {
  return mapBundle(bundle, (text, html) => {
    const candidate = done.get(hashOf(text, salt));
    if (candidate === undefined) return text;
    const r = checkTranslation(text, candidate, html);
    return "text" in r ? r.text : text;
  });
}

// ---------------------------------------------------------------- checks
/**
 * Why a translation can't be used, or null when it's fine. See checkTranslation (trusted.ts): it
 * must have the same tags, attributes and comments, every Chinese run and every protected fact.
 */
export function problem(source: string, out: string, html: boolean): string | null {
  const r = checkTranslation(source, out, html);
  return "why" in r ? r.why : null;
}
