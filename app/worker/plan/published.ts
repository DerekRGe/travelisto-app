/**
 * The plan people read (roadmap 3.2): the PUBLISHED version of the trip's plan, or, for a trip that has never published, the plan
 * files of the deployment (today's behaviour). The tables (`plan_*`) are the draft; publishing builds the four files from them
 * (src/shared/plan/build.ts) and stores them in R2 under the trip's prefix (worker/files.ts adds `trips/<trip id>/`), at the keys the
 * version's row lists: `plan/v<N>/a-<attempt>/<file>.json` since roadmap H.8 (`attemptFileKey`), `plan/v<N>/<file>.json` before it.
 *
 * `planFile` is the ONE function the Worker reads those four files through: the asset gate, /api/plan/private, the target catalogue,
 * the proposals and the notifications. A trip with a published version never reads the deployment's files, even when R2 fails (then
 * 503, never another plan). The current number is one small read of the trip's own database per request scope, never an R2 listing.
 */
import { type Lang, LANGS } from "../../src/shared/api";
import { deployedAsset } from "../deployed";
import type { Env } from "../env";
import { hasFiles, tripFiles } from "../files";
import { log } from "../log";
import { forgetLoaded, loadOnce, tripData } from "../trip-context";

export const PLAN_FILE_NAMES = ["content", "pages", "private", "family"] as const;
export type PlanFileName = (typeof PLAN_FILE_NAMES)[number];

/** The draft a version was built from, kept beside its four files (roadmap 3.4) so the version can be restored. Never served to readers. */
export const PLAN_SOURCE = "source" as const;
/**
 * Where a version's file was kept before roadmap H.8, and where a copy of each still goes once the version is recorded (so a Worker from
 * before H.8, rolled back to, still reads every version). A reader never builds this itself for a recorded version: it follows the key the
 * version's row lists (`versionFileKey`), which is this one for a version published before H.8.
 */
export const planFileKey = (version: number, name: PlanFileName | typeof PLAN_SOURCE) => `plan/v${version}/${name}.json`;
/**
 * Where ONE publish attempt writes its files (roadmap H.8): a folder of its own under the version, named by its lease id, written "create
 * only" and never overwritten. Two attempts at one number (one whose lease ran out, and the one that took it over) never touch each other's
 * files, and the version's row, recorded only by the attempt that still holds the lease, says which attempt's files the version is.
 */
export const attemptFileKey = (version: number, attempt: string, name: PlanFileName | typeof PLAN_SOURCE) => `plan/v${version}/a-${attempt}/${name}.json`;

/**
 * The key of a recorded version's file: the one its `plan_versions.files` lists (`{ <name>: { key, bytes } }`), or the fixed key of a version
 * whose row lists none (published before versions listed their keys). A listed key outside the version's folder is not followed.
 */
export function versionFileKey(version: number, files: string | Record<string, unknown> | null, name: PlanFileName | typeof PLAN_SOURCE): string {
  let listed: unknown;
  try {
    listed = (typeof files === "string" ? (JSON.parse(files) as Record<string, unknown>) : (files ?? {}))[name];
  } catch {
    listed = undefined;
  }
  const key = listed && typeof listed === "object" ? (listed as { key?: unknown }).key : undefined;
  return typeof key === "string" && key.startsWith(`plan/v${version}/`) && key.endsWith(`/${name}.json`) ? key : planFileKey(version, name);
}
/** One validator per file and version: a reload after a publish sees a different one, and the same version is answered 304. */
export const planEtag = (version: number, name: PlanFileName) => `"plan-v${version}-${name}"`;

/** A translation of a version's file (roadmap 3.8) lives beside it, and is never read by another version. */
export const translatedFileKey = (version: number, lang: Lang, name: PlanFileName) => `plan/v${version}/${lang}/${name}.json`;
/** Differs from the English file's, and from an earlier translation of the same file (the translator may improve it): the object's own tag is in it. */
const translatedEtag = (version: number, lang: Lang, name: PlanFileName, objectEtag: string) => `"plan-v${version}-${lang}-${name}-${objectEtag}"`;
/** A language a published version can carry a translation in: one the app knows, other than English. */
export const isTranslationLang = (lang: string | undefined): lang is Lang => !!lang && lang !== "en" && (LANGS as readonly string[]).includes(lang);

const VERSION = "plan:published-version";

/** The newest published version of this trip's plan, with the file keys its row lists, or null when it has none (it then serves the deployment's files). */
export function publishedPlan(): Promise<{ version: number; files: string } | null> {
  return loadOnce(VERSION, async () => {
    const row = await tripData().prepare("SELECT version, files FROM plan_versions ORDER BY version DESC LIMIT 1").first<{ version: number; files: string }>();
    return row ? { version: Number(row.version), files: row.files } : null;
  });
}
/** The number of the newest published version, or null. */
export const publishedVersion = async (): Promise<number | null> => (await publishedPlan())?.version ?? null;
/** After this scope's own publish: the next read learns the new number. */
export const forgetPublishedVersion = () => forgetLoaded(VERSION);

const unavailable = () => new Response("The plan isn't available", { status: 503, headers: { "cache-control": "no-store" } });
const isJson = (r: Response) => r.ok && (r.headers.get("content-type") ?? "").includes("json");

/**
 * One of the four plan files, as a Response (`ok` and `json()` as with `deployedAsset`). A trip with a published version: that version's
 * file from R2, tagged with its ETag, never the deployment's; for a language, the translated file stored for that version (worker/plan/translated.ts)
 * when there is one, else that version's English file (the app falls back to English by itself). A trip without one: the deployment's file, the translated copy first when `lang` names one.
 */
export async function planFile(env: Env, origin: string, name: PlanFileName, { lang }: { lang?: string } = {}): Promise<Response> {
  const published = await publishedPlan();
  if (published === null) {
    if (lang && lang !== "en") {
      const translated = await deployedAsset(env, origin, `/content/${lang}/${name}.json`);
      if (isJson(translated)) return translated;
    }
    return deployedAsset(env, origin, `/content/${name}.json`);
  }
  const { version } = published;
  try {
    if (!hasFiles(env)) throw new Error("File storage isn't set up");
    const store = tripFiles(env);
    // A translated file of THIS version when one was stored, else this version's English file: one read when there is none to find
    // beside it (no listing), and never another version's translation or the deployment's.
    const translated = isTranslationLang(lang) ? await store.get(translatedFileKey(version, lang, name)) : null;
    const object = translated ?? (await store.get(versionFileKey(version, published.files, name)));
    if (!object) throw new Error(`plan/v${version}/${name}.json is missing`);
    return new Response(object.body, {
      headers: {
        "content-type": "application/json; charset=utf-8",
        etag: translated && isTranslationLang(lang) ? translatedEtag(version, lang, name, object.etag) : planEtag(version, name),
        "cache-control": "private, no-cache",
        "x-plan-version": String(version),
        ...(translated ? { "content-language": lang } : {}),
      },
    });
  } catch (e) {
    log.error("plan.read_failed", e, { file: name });
    return unavailable();
  }
}

/** 304 when the caller already holds this version (`If-None-Match`); else the response as it is. Only for answers `planFile` tagged. */
export function revalidated(req: Request, res: Response): Response {
  const etag = res.headers.get("etag");
  if (!etag || !res.ok) return res;
  const held = (req.headers.get("if-none-match") ?? "").split(",").map((t) => t.trim().replace(/^W\//, ""));
  if (!held.includes(etag) && !held.includes("*")) return res;
  void res.body?.cancel();
  return new Response(null, { status: 304, headers: { etag, "cache-control": res.headers.get("cache-control") ?? "private, no-cache" } });
}
