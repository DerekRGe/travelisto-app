/**
 * Translates the built plan into Mexican Spanish (docs/spanish-plan.md, phase 3).
 *
 *   npx tsx scripts/translate-content.ts --dir dist/client/content --cache d1 --minutes 8
 *   npx tsx scripts/translate-content.ts --cache file --limit 20     # local try-out (i18n/.cache.es-MX.json)
 *
 * Reads content.json, pages.json and private.json from --dir (default public/content) and writes
 * <dir>/es-MX/*.json. Only segments not in the cache are sent, through the assistant's command
 * line on the trip owner's subscription, with no API key: Claude Code (`claude -p`, signed in with CLAUDE_CODE_OAUTH_TOKEN in CI), or Codex
 * with `--assistant chatgpt` or ASSISTANT=chatgpt.
 * Protected facts (times, dates, prices, flight numbers…) go to the model as placeholders and come
 * back from the source. Every answer, cached row and override is checked when it's used, and HTML is
 * rebuilt from the English tree (i18n/trusted.ts); a bad one stays English.
 *
 * A segment whose answers failed the checks twice is not sent again (it would fail the same way on every deploy):
 * it stays English until its English changes, or `--retry-failed` asks again, or an override fixes it.
 *
 * It never fails the build: anything not translated in time (--minutes) or that fails stays English,
 * and the next deploy carries on from the cache. Hand-fixed wording in i18n/overrides.es-MX.json wins.
 */
import "./use-trip-settings"; // first: installs the plan folder's trip.json before the modules below are evaluated
import { tripSettings } from "../src/shared/trip-settings";
import { familyJson } from "../src/shared/family-plan";
import type { ContentBundle } from "../src/shared/schema";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyTranslations, collect } from "./i18n/segments";
import { applyOverrides, toTranslate, usableCached } from "./i18n/pipeline";
import { assistantCaller, FAILED_LANG, failureCount, failureText, LANG, pickAssistant, PROMPT_VERSION, runBatches, systemPrompt } from "./i18n/run";
import { glossaryFor, tripGlossaryPath } from "./i18n/glossary";
import { FIXTURE_ROOT } from "./content-root";

const APP = path.resolve(import.meta.dirname, "..");
// Unlike the build, the translation step reads i18n/ from TRIP_CONTENT_ROOT only (it ignores TRIP_REPO, which tests point at a partial copy).
const REPO = process.env.TRIP_CONTENT_ROOT ? path.resolve(process.env.TRIP_CONTENT_ROOT) : FIXTURE_ROOT;
const FILES = ["content", "pages", "private"] as const;

const arg = (name: string, fallback?: string) => {
  const i = process.argv.indexOf(`--${name}`);
  if (i > 0 && (process.argv[i + 1] === undefined || process.argv[i + 1].startsWith("--"))) throw new Error(`--${name} needs a value`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const DIR = path.resolve(APP, arg("dir", "public/content")!);
const CACHE = arg("cache", "file") as "d1" | "file" | "none";
const MINUTES = Number(arg("minutes", "8"));
const LIMIT = Number(arg("limit", "100000"));
const ASSISTANT = pickAssistant(arg("assistant"), process.env);
const MODEL = arg("model");
const CONCURRENCY = Number(arg("concurrency", "4"));
/** Also merge a local cache file into D1 (seeding it after a long local run). */
const IMPORT_FILE = process.argv.includes("--import-file");
/** Send the segments that were given up on once more (after changing the checks, or to see if the model does better). */
const RETRY_FAILED = process.argv.includes("--retry-failed");
const deadline = Date.now() + MINUTES * 60_000;
const log = (...a: unknown[]) => console.log("[translate]", ...a);

// An English-only trip has nothing to translate: succeed at once so no CI step has to be conditional.
// (TRANSLATE_ALWAYS=1 skips this, for the tests of the translation step itself.)
if (!(tripSettings().languages as readonly string[]).includes(LANG) && !process.env.TRANSLATE_ALWAYS) {
  log(`${LANG} is not in LANGUAGES: nothing to translate`);
  process.exit(0);
}

// ---------------------------------------------------------------- cache
const CACHE_FILE = path.join(REPO, "i18n", `.cache.${LANG}.json`);
const FAILED_FILE = path.join(REPO, "i18n", `.cache.${LANG}.failed.json`);
const wrangler = (args: string[]) => execFileSync("npx", ["wrangler", ...args], { cwd: APP, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });

function loadCache(): { cache: Map<string, string>; failures: Map<string, number> } {
  const cache = new Map<string, string>();
  const failures = new Map<string, number>();
  try {
    if (CACHE === "file") {
      for (const [h, text] of Object.entries(JSON.parse(fs.readFileSync(CACHE_FILE, "utf8")) as Record<string, string>)) cache.set(h, text);
      if (fs.existsSync(FAILED_FILE)) for (const [h, n] of Object.entries(JSON.parse(fs.readFileSync(FAILED_FILE, "utf8")) as Record<string, unknown>)) failures.set(h, failureCount(String(n)));
    }
    if (CACHE === "d1") {
      const out = wrangler(["d1", "execute", "DB", "--remote", "--json", "--command", `SELECT hash, lang, text FROM content_translations WHERE lang IN ('${LANG}','${FAILED_LANG}')`]);
      const rows = (JSON.parse(out) as { results: { hash: string; lang: string; text: string }[] }[])[0]?.results ?? [];
      for (const r of rows) {
        if (r.lang === LANG) cache.set(r.hash, r.text);
        else failures.set(r.hash, failureCount(r.text));
      }
    }
  } catch (e) {
    log("cache not available, starting empty:", (e as Error).message.split("\n")[0]);
  }
  return { cache, failures };
}

/** Count this run's failed answers, so a segment that keeps failing stops being sent (toTranslate). */
function saveFailures(failures: Map<string, number>, failed: string[]) {
  if (!failed.length) return;
  for (const h of new Set(failed)) failures.set(h, (failures.get(h) ?? 0) + 1);
  try {
    if (CACHE === "file") {
      fs.mkdirSync(path.dirname(FAILED_FILE), { recursive: true });
      fs.writeFileSync(FAILED_FILE, JSON.stringify(Object.fromEntries([...failures].map(([h, n]) => [h, failureText(n)]))));
    } else if (CACHE === "d1") {
      const at = new Date().toISOString();
      const file = path.join(os.tmpdir(), `translation-failures-${process.pid}.sql`);
      fs.writeFileSync(file, [...new Set(failed)].map((h) => `INSERT OR REPLACE INTO content_translations (hash,lang,text,created_at) VALUES (${sql(h)},${sql(FAILED_LANG)},${sql(failureText(failures.get(h) ?? 0))},${sql(at)});`).join("\n"));
      wrangler(["d1", "execute", "DB", "--remote", "--yes", "--file", file]);
      fs.rmSync(file);
    }
  } catch (e) {
    log("couldn't record the failed segments (they'll be tried again next time):", (e as Error).message.split("\n")[0]);
  }
}

const sql = (s: string) => `'${s.replace(/'/g, "''")}'`;
function saveCache(all: Map<string, string>, fresh: Map<string, string>) {
  if (!fresh.size) return;
  try {
    if (CACHE === "file") {
      fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
      fs.writeFileSync(CACHE_FILE, JSON.stringify(Object.fromEntries(all)));
    } else if (CACHE === "d1") {
      const at = new Date().toISOString();
      const file = path.join(os.tmpdir(), `translations-${process.pid}.sql`);
      fs.writeFileSync(
        file,
        [...fresh].map(([h, t]) => `INSERT OR REPLACE INTO content_translations (hash,lang,text,created_at) VALUES (${sql(h)},${sql(LANG)},${sql(t)},${sql(at)});`).join("\n"),
      );
      wrangler(["d1", "execute", "DB", "--remote", "--yes", "--file", file]);
      fs.rmSync(file);
    }
    log(`cached ${fresh.size} new segments`);
  } catch (e) {
    log("couldn't save the cache (the translations are still used this time):", (e as Error).message.split("\n")[0]);
  }
}

// ---------------------------------------------------------------- the model
// The engine's starter glossary, then the plan folder's own terms when it has them (as for a published trip: scripts/i18n/glossary.ts).
const tripNoteFile = path.join(REPO, tripGlossaryPath(LANG));
const glossary = glossaryFor(LANG, fs.existsSync(tripNoteFile) ? fs.readFileSync(tripNoteFile, "utf8") : undefined);

// ---------------------------------------------------------------- main
async function main() {
  // A family file left by an earlier run must not outlive a run that rejects or never reaches the gate.
  fs.rmSync(path.join(DIR, LANG, "family.json"), { force: true });
  const bundles = Object.fromEntries(
    FILES.filter((f) => fs.existsSync(path.join(DIR, `${f}.json`))).map((f) => [f, JSON.parse(fs.readFileSync(path.join(DIR, `${f}.json`), "utf8")) as unknown]),
  );
  if (!Object.keys(bundles).length) throw new Error(`no bundles in ${DIR} (run npm run content first)`);

  const segments = collect(Object.values(bundles), PROMPT_VERSION);
  const { cache, failures } = loadCache();
  const imported = new Map<string, string>();
  if (IMPORT_FILE && CACHE === "d1" && fs.existsSync(CACHE_FILE))
    for (const [h, text] of Object.entries(JSON.parse(fs.readFileSync(CACHE_FILE, "utf8")) as Record<string, string>))
      if (!cache.has(h)) imported.set(h, text);
  for (const [h, text] of imported) cache.set(h, text);
  const { done, refused } = usableCached(segments, cache);
  for (const r of refused.slice(0, 20)) log("  cached row refused", r);
  const plan = toTranslate(segments, done, failures, RETRY_FAILED);
  const todo = plan.todo.slice(0, LIMIT);
  log(`${segments.length} segments, ${done.size} cached, ${refused.length} cached rows refused, ${todo.length} to translate (up to ${MINUTES} min, ${ASSISTANT}${MODEL ? `, model ${MODEL}` : ""})`);
  if (plan.givenUp.length) log(`${plan.givenUp.length} left in English: their answers failed the checks before (fix by hand in i18n/overrides.${LANG}.json, or run with --retry-failed)`);

  const { fresh: ran, rejected, failed } = await runBatches(todo, done, {
    // Only when there is something to send: an assistant that cannot translate still gets what the cache has.
    call: todo.length ? assistantCaller(ASSISTANT, systemPrompt(tripSettings().country, glossary), MODEL) : async () => ({}),
    deadline,
    concurrency: CONCURRENCY,
    log,
    // A long local run keeps what it has if it's stopped part way.
    afterBatch: (finished, soFar) => {
      if (CACHE === "file" && finished % 5 === 0) saveCache(new Map([...cache, ...imported, ...soFar]), soFar);
    },
  });
  const fresh = new Map<string, string>([...imported, ...ran]);

  const all = new Map([...cache, ...fresh]);
  saveCache(all, fresh);
  saveFailures(failures, failed);

  // Hand-fixed translations (by segment hash) win over the machine's.
  const overridesFile = path.join(REPO, "i18n", `overrides.${LANG}.json`);
  if (fs.existsSync(overridesFile))
    for (const r of applyOverrides(done, segments, JSON.parse(fs.readFileSync(overridesFile, "utf8")) as Record<string, string>)) log("override refused", r);

  const outDir = path.join(DIR, LANG);
  fs.mkdirSync(outDir, { recursive: true });
  for (const [name, bundle] of Object.entries(bundles)) fs.writeFileSync(path.join(outDir, `${name}.json`), JSON.stringify(applyTranslations(bundle, PROMPT_VERSION, done)));
  // Family members' copy, cut down from the translated plan (worker/assets.ts). A file that fails the
  // family contract throws here and isn't written, so they get the checked English one instead.
  if (bundles.content) fs.writeFileSync(path.join(outDir, "family.json"), familyJson(JSON.parse(fs.readFileSync(path.join(outDir, "content.json"), "utf8")) as ContentBundle));
  const missing = segments.filter((s) => !done.has(s.hash)).length;
  log(`wrote ${outDir}: ${segments.length - missing}/${segments.length} segments in Spanish, ${missing} still English, ${rejected.length} rejected this run`);
  for (const r of rejected.slice(0, 20)) log("  rejected", r);
}

main().catch((e) => {
  // Never block a deploy over translation: the app falls back to English.
  log("skipped:", (e as Error).message);
});

