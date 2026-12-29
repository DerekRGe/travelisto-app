/**
 * Translations of a published plan version (roadmap 3.8). A translated copy of a version's file lives beside it in R2
 * (`plan/v<N>/<lang>/<file>.json`, worker/plan/published.ts reads it) and belongs to that version alone: a new publish starts with
 * English again until the translator has run for it. The translating itself happens outside the Worker, on the owner's Claude Code
 * subscription (scripts/translate-published.ts); the Worker holds no model key and makes no model call. These routes are what that
 * command, and later the phase 5 routine, reach the trip through:
 *
 *   GET /plan/published                              { version, generatedAt, langs: { "<lang>": { complete, files, untranslated } } }, 404 when nothing is published
 *   GET /plan/published/settings                     the trip's settings (country, languages, currencies): what the translator runs under
 *   GET /plan/published/files/:name                 the current version's ENGLISH file (content, pages, private, family)
 *   PUT /plan/published/:version/lang/:lang/:name    store one translated file (create or replace); 409 when :version is not the current one
 *   GET /plan/translations?lang=es-MX[:failed]       the translation cache: { rows: [{ hash, text }] }  (table content_translations)
 *   PUT /plan/translations                           { lang, rows: [{ hash, text }] }: add to the cache
 *   (the plan's notes, with the glossary and the hand-fixed wording, are in GET /plan/draft)
 *
 * Who: the triage token at `/api/triage/plan/...`, or the trip's owner at `/api/plan/...` (these files include the travelers' private
 * part). A trip's database is a Durable Object that `wrangler d1` cannot reach, so the translation cache goes through these routes too.
 */
import { LANGS } from "../../src/shared/api";
import { familyProblems } from "../../src/shared/family-plan";
import { isAdmin } from "../auth";
import { now as nowIso } from "../db";
import type { App, Ctx, Env } from "../env";
import { BodyTooLarge, err, readAtMost } from "../http";
import { hasFiles, tripFiles } from "../files";
import { log } from "../log";
import { tripSettings } from "../../src/shared/trip-settings";
import { tripData } from "../trip-context";
import { isTranslationLang, PLAN_FILE_NAMES, type PlanFileName, planFile, publishedPlan, publishedVersion, translatedFileKey, versionFileKey } from "./published";

/** What one translated file may weigh: the English plan is a few hundred kilobytes. */
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_CACHE_BODY_BYTES = 4 * 1024 * 1024;
const MAX_CACHE_ROWS = 500;
const MAX_CACHE_TEXT = 40_000;
const noStore = { "cache-control": "no-store" };

const nameOf = (v: string): PlanFileName | null => ((PLAN_FILE_NAMES as readonly string[]).includes(v) ? (v as PlanFileName) : null);
const TRANSLATION_LANGS = LANGS.filter((l) => l !== "en");

/** Both ways in: the triage token's `/triage/plan/...`, and the owner's `/plan/...`. Anyone else is refused. */
const route = (app: App, method: "GET" | "PUT", path: string, handler: (c: Ctx) => Response | Promise<Response>) =>
  app.on(method, [`/plan${path}`, `/triage/plan${path}`], (c) => (!c.req.path.startsWith("/api/triage/") && !isAdmin(c) ? err(c, 403, "Only the trip owner can reach the plan's translations") : handler(c)));

const objectOf = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Why a translated file may not be stored beside the English one, or null. The English file is the contract. */
function mismatch(name: PlanFileName, english: unknown, translated: unknown): string | null {
  if (name === "pages") {
    if (!Array.isArray(translated) || !Array.isArray(english)) return "pages.json is a list of pages";
    return translated.length === english.length ? null : `pages.json has ${translated.length} pages, the English one ${english.length}`;
  }
  if (!objectOf(translated) || !objectOf(english)) return `${name}.json is an object`;
  if (translated.generatedAt !== english.generatedAt) return "generatedAt is not the English file's: this is a translation of another plan";
  return null;
}

/**
 * The trip's languages (besides English) that have no translation of the current version yet: the routine's translation work
 * (roadmap 5.4, the work queue). A language with every file stored counts as done even if some lines stayed English: running
 * again would not change that, and the owner can run it by hand. Nothing published, or no file storage: none.
 */
export async function translationsWaiting(env: Env): Promise<number> {
  if (!hasFiles(env)) return 0;
  const version = await publishedVersion();
  if (version === null) return 0;
  const store = tripFiles(env);
  let waiting = 0;
  for (const lang of tripSettings().languages.filter((l) => l !== "en" && isTranslationLang(l))) {
    const heads = await Promise.all(PLAN_FILE_NAMES.map((n) => store.head(translatedFileKey(version, lang, n))));
    if (heads.some((h) => !h)) waiting++;
  }
  return waiting;
}

export function registerTranslatedRoutes(app: App) {
  route(app, "GET", "/published", async (c) => {
    const version = await publishedVersion();
    if (version === null) return err(c, 404, "Nothing is published yet");
    const row = await tripData().prepare("SELECT published_at FROM plan_versions WHERE version=?").bind(version).first<{ published_at: string }>();
    const langs: Record<string, { complete: boolean; files: PlanFileName[]; untranslated: number | null }> = {};
    if (hasFiles(c.env)) {
      const store = tripFiles(c.env);
      for (const lang of TRANSLATION_LANGS) {
        const heads = await Promise.all(PLAN_FILE_NAMES.map(async (n) => [n, await store.head(translatedFileKey(version, lang, n))] as const));
        const files = heads.filter(([, h]) => h).map(([n]) => n);
        const left = heads.reduce<number | null>((sum, [, h]) => (h?.customMetadata?.untranslated === undefined ? sum : (sum ?? 0) + Number(h.customMetadata.untranslated)), null);
        langs[lang] = { complete: files.length === PLAN_FILE_NAMES.length && (left ?? 0) === 0, files, untranslated: left };
      }
    }
    return c.json({ version, generatedAt: row?.published_at ?? null, langs }, 200, noStore);
  });

  // The trip's settings (its country, its languages, its currencies): what the translator's checks and prompt run under. The session route
  // `/api/trip/settings` is for signed-in people; the translator holds a token.
  route(app, "GET", "/published/settings", (c) => c.json(tripSettings(), 200, noStore));

  route(app, "GET", "/published/files/:name", async (c) => {
    const name = nameOf(c.req.param("name") ?? "");
    if (!name) return err(c, 404, `The files are ${PLAN_FILE_NAMES.join(", ")}`);
    if ((await publishedVersion()) === null) return err(c, 404, "Nothing is published yet"); // planFile would answer the deployment's file
    const res = await planFile(c.env, new URL(c.req.url).origin, name);
    if (!res.ok) return res;
    return new Response(res.body, { headers: { "content-type": "application/json; charset=utf-8", "x-plan-version": res.headers.get("x-plan-version") ?? "", ...noStore } });
  });

  route(app, "PUT", "/published/:version/lang/:lang/:name", async (c) => {
    const lang = c.req.param("lang") ?? "";
    const name = nameOf(c.req.param("name") ?? "");
    if (!isTranslationLang(lang)) return err(c, 400, `The languages are ${TRANSLATION_LANGS.join(", ")}`);
    if (!name) return err(c, 400, `The files are ${PLAN_FILE_NAMES.join(", ")}`);
    const asked = Number(c.req.param("version"));
    const current = await publishedVersion();
    if (current === null) return err(c, 404, "Nothing is published yet");
    // A slow translator must never write onto a newer plan.
    if (asked !== current) {
      log.warn("plan.translation_refused", { reason: "stale_version", lang, file: name });
      return c.json({ error: `Version ${c.req.param("version")} is not the current one (version ${current}). Fetch the plan again and translate that`, current }, 409);
    }
    if (!hasFiles(c.env)) return err(c, 503, "File storage isn't set up yet");

    const declared = Number(c.req.header("content-length") ?? 0);
    let text: string;
    if (Number.isFinite(declared) && declared > MAX_FILE_BYTES) {
      log.warn("plan.translation_refused", { reason: "too_large", lang, file: name });
      return err(c, 413, "The translated file is too large");
    }
    try {
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(await readAtMost(c.req.raw.body, MAX_FILE_BYTES));
    } catch (e) {
      if (e instanceof BodyTooLarge) {
        log.warn("plan.translation_refused", { reason: "too_large", lang, file: name });
        return err(c, 413, "The translated file is too large");
      }
      return err(c, 400, "The body is not UTF-8 text");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      log.warn("plan.translation_refused", { reason: "not_json", lang, file: name });
      return err(c, 400, "The body is not JSON");
    }

    const store = tripFiles(c.env);
    const englishObject = await store.get(versionFileKey(current, (await publishedPlan())?.files ?? null, name));
    if (!englishObject) return err(c, 503, "The English file of this version cannot be read");
    const wrong = mismatch(name, JSON.parse(await englishObject.text()), parsed);
    if (wrong) {
      log.warn("plan.translation_refused", { reason: "mismatch", lang, file: name });
      return err(c, 400, wrong);
    }
    if (name === "family") {
      const problems = familyProblems(parsed);
      if (problems.length) {
        log.warn("plan.translation_refused", { reason: "family_contract", lang, file: name });
        return c.json({ error: `The family file breaks the family contract (${problems.length}): ${problems.slice(0, 5).join("; ")}`, problems }, 400);
      }
    }

    const left = c.req.header("x-untranslated");
    const customMetadata = left !== undefined && /^\d{1,9}$/.test(left) ? { untranslated: left } : undefined;
    await store.put(translatedFileKey(current, lang, name), text, { httpMetadata: { contentType: "application/json; charset=utf-8" }, customMetadata });
    const bytes = new TextEncoder().encode(text).byteLength;
    log.info("plan.translation_stored", { version: current, lang, file: name, bytes });
    return c.json({ stored: true, version: current, lang, file: name, bytes });
  });

  // ---------- the translation cache (table content_translations; the same rows the deploy's script kept in D1) ----------

  /** `es-MX`, or `es-MX:failed` (the count of answers that failed the checks, per segment). */
  const cacheLang = (v: string | undefined) => {
    const base = (v ?? "").replace(/:failed$/, "");
    return isTranslationLang(base) ? (v as string) : null;
  };

  route(app, "GET", "/translations", async (c) => {
    const lang = cacheLang(c.req.query("lang"));
    if (!lang) return err(c, 400, `lang is one of ${TRANSLATION_LANGS.join(", ")}, with :failed for the failed-answer counts`);
    const rows = (await tripData().prepare("SELECT hash, text FROM content_translations WHERE lang=?").bind(lang).all<{ hash: string; text: string }>()).results ?? [];
    return c.json({ rows }, 200, noStore);
  });

  route(app, "PUT", "/translations", async (c) => {
    let body: unknown;
    try {
      body = JSON.parse(new TextDecoder().decode(await readAtMost(c.req.raw.body, MAX_CACHE_BODY_BYTES)));
    } catch (e) {
      return e instanceof BodyTooLarge ? err(c, 413, "Too many rows at once") : err(c, 400, "Invalid JSON body");
    }
    const lang = objectOf(body) ? cacheLang(typeof body.lang === "string" ? body.lang : undefined) : null;
    const rows = objectOf(body) && Array.isArray(body.rows) ? body.rows : null;
    if (!lang || !rows) return err(c, 400, "Send { lang, rows: [{ hash, text }] }");
    if (rows.length > MAX_CACHE_ROWS) return err(c, 413, `At most ${MAX_CACHE_ROWS} rows at once`);
    const valid = rows.every((r) => objectOf(r) && typeof r.hash === "string" && /^[0-9a-f]{32}$/.test(r.hash) && typeof r.text === "string" && r.text.length <= MAX_CACHE_TEXT);
    if (!valid) return err(c, 400, `Each row is { hash: 32 hex characters, text: at most ${MAX_CACHE_TEXT} characters }`);
    const at = nowIso();
    const db = tripData();
    if (rows.length) await db.batch((rows as { hash: string; text: string }[]).map((r) => db.prepare("INSERT OR REPLACE INTO content_translations (hash, lang, text, created_at) VALUES (?, ?, ?, ?)").bind(r.hash, lang, r.text, at)));
    return c.json({ stored: rows.length });
  });
}
