/**
 * Translates a trip's PUBLISHED plan into Spanish (roadmap 3.8). The sibling of scripts/translate-content.ts, which translates the files
 * a deploy builds: the same pipeline (scripts/i18n/), but the plan, the glossary, the hand-fixed wording and the translation cache are
 * read from the trip through the Trip API, and the translated files are stored beside the version they translate.
 *
 *   npm run translate-published -- [--trip <address or id>] [--lang es-MX] [--minutes 8] [--limit N] [--assistant claude|chatgpt] [--model <name>] [--retry-failed]
 *
 *   --trip <address|id>   the trip's address (https://...), or its id together with --url / TRIP_API_URL (the address is what selects the trip).
 *                         Left out (or empty): the trip of the run saved by `agent claim` (scripts/run-claim.ts), with that run's token
 *   --as <email>          local development only (a http://localhost address): sign in as this owner instead of using a token
 *
 * Signs in like the other command-line tools: TRIAGE_TOKEN from the environment (never an argument), and the Cloudflare Access service
 * token (CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET) when Access sits in front. The model is the assistant's own
 * command line on the owner's subscription, run here, never in the Worker: Claude Code, or Codex with `--assistant chatgpt` or
 * ASSISTANT=chatgpt in the environment. --model is a name that command line knows (unset: sonnet for Claude, Codex's own default).
 *
 * Same guarantees as the deploy's script: protected facts go to the model as placeholders and come back from the source, every answer,
 * cached row and hand-fixed line is checked when it is used, anything not translated in time or failing the checks stays English, and the
 * next run carries on from the cache. A file is only stored for the version that was current when the run began; if a newer version is
 * published meanwhile the run stops with the cache kept. Exit code: 0 done (even with segments left in English), 1 nothing stored
 * because of what the engine said, 2 usage or a request that failed.
 */
import { familyJson } from "../src/shared/family-plan";
import type { ContentBundle } from "../src/shared/schema";
import { installTripSettings, parseTripSettings, tripSettings } from "../src/shared/trip-settings";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { withClaim } from "./run-claim";
import { applyOverrides, toTranslate, usableCached } from "./i18n/pipeline";
import { type ApiConfig, ApiError, headersFor } from "./import/api";
import { assistantCaller, FAILED_LANG, failureCount, failureText, LANG, type ModelCall, pickAssistant, PROMPT_VERSION, runBatches, systemPrompt } from "./i18n/run";
import { applyTranslations, collect } from "./i18n/segments";
import { glossaryFor, tripGlossaryPath } from "./i18n/glossary";

const FILES = ["content", "pages", "private"] as const;
const CACHE_CHUNK = 400;

export interface Args {
  trip: string;
  url?: string;
  lang: string;
  minutes: number;
  limit: number;
  assistant?: string;
  model?: string;
  concurrency: number;
  retryFailed: boolean;
  as?: string;
}

const VALUE_FLAGS = new Set(["trip", "url", "lang", "minutes", "limit", "assistant", "model", "concurrency", "as"]);

export function parseArgs(argv: string[]): Args {
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`Unexpected argument ${a}`);
    const name = a.slice(2);
    if (name === "retry-failed") flags.set(name, true);
    else if (VALUE_FLAGS.has(name)) {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`--${name} needs a value`);
      flags.set(name, v);
    } else if (name === "token") throw new Error("Tokens are read from the environment (TRIAGE_TOKEN), never from an argument.");
    else throw new Error(`Unknown option ${a}`);
  }
  const s = (k: string) => (typeof flags.get(k) === "string" ? (flags.get(k) as string) : undefined);
  const num = (k: string, fallback: number) => {
    const v = s(k);
    if (v === undefined) return fallback;
    if (!/^\d+$/.test(v) || Number(v) < 1) throw new Error(`--${k} is a whole number of at least 1`);
    return Number(v);
  };
  const trip = s("trip") ?? ""; // empty: the claimed run's trip (run() says so when there is none)
  const lang = s("lang") ?? LANG;
  if (lang !== LANG) throw new Error(`Only ${LANG} has a translator (its prompt and glossary) so far`);
  const args: Args = { trip, url: s("url"), lang, minutes: num("minutes", 8), limit: num("limit", 100000), assistant: s("assistant"), model: s("model"), concurrency: num("concurrency", 4), retryFailed: flags.get("retry-failed") === true, as: s("as") };
  if (args.as && !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(/^https?:\/\//.test(trip) ? trip : (args.url ?? ""))) throw new Error("--as is for local development only (a http://localhost address)");
  return args;
}

export interface Deps {
  env: Record<string, string | undefined>;
  fetch: typeof fetch;
  out: (line: string) => void;
  /** Milliseconds since the epoch. */
  now: () => number;
  /** The model: the assistant's command line unless a test passes its own. Built from the trip's country and glossary, once they are known. */
  model?: (system: string, model?: string) => ModelCall;
}

/** The routes of worker/plan/translated.ts: the triage token's, or the owner's own when signed in with `--as`. */
function client(cfg: ApiConfig) {
  const root = cfg.as ? "/api/plan" : "/api/triage/plan";
  async function call(method: string, p: string, body?: unknown): Promise<Response> {
    const res = await cfg.fetch(cfg.base + root + p, { method, headers: { ...headersFor(cfg, "plan"), ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!res.ok) {
      const text = await res.text();
      let message = text.slice(0, 300);
      try {
        message = (JSON.parse(text) as { error?: string }).error ?? message;
      } catch {
        /* not JSON */
      }
      throw new ApiError(`${method} ${root.replace("/api/", "")}${p.split("?")[0]} -> ${res.status}: ${message}`, res.status);
    }
    return res;
  }
  return {
    published: async () => (await call("GET", "/published")).json() as Promise<{ version: number; generatedAt: string | null; langs: Record<string, { complete: boolean }> }>,
    settings: async () => (await call("GET", "/published/settings")).json(),
    file: async (name: string) => (await call("GET", `/published/files/${name}`)).json() as Promise<unknown>,
    notes: async () => ((await (await call("GET", "/draft")).json()) as { source: { notes: { path: string; body: string }[] } }).source.notes,
    cache: async (lang: string) => ((await (await call("GET", `/translations?lang=${encodeURIComponent(lang)}`)).json()) as { rows: { hash: string; text: string }[] }).rows,
    saveCache: (lang: string, rows: { hash: string; text: string }[]) => call("PUT", "/translations", { lang, rows }),
    putFile: (version: number, lang: string, name: string, text: string, untranslated: number) =>
      cfg.fetch(`${cfg.base}${root}/published/${version}/lang/${lang}/${name}`, { method: "PUT", headers: { ...headersFor(cfg, "plan"), "content-type": "application/json", "x-untranslated": String(untranslated) }, body: text }),
  };
}

export async function run(argv: string[], deps: Deps): Promise<number> {
  const args = parseArgs(argv);
  const assistant = pickAssistant(args.assistant, deps.env);
  const named = /^https?:\/\//.test(args.trip) ? args.trip : args.url;
  // A run claimed in an earlier shell fills in the trip and the token, but only for the trip named here (withClaim ignores another trip's).
  const env = withClaim(named ? { ...deps.env, TRIP_API_URL: named } : deps.env);
  if (!args.trip && !named && !env.TRIP_API_URL) throw new Error("usage: translate-published [--trip <address or id>] [--lang es-MX] [--minutes 8] [--limit N] (no claimed run is saved: run `npm run -s agent -- claim <trip>` first, or name the trip; see the top of scripts/translate-published.ts)");
  // A saved claim does not say which trip's id it is for, so it is never the address of a trip named by its id: that could be another trip.
  const from = named ?? (args.trip ? deps.env.TRIP_API_URL : env.TRIP_API_URL);
  if (!from) throw new Error(`The address of the trip "${args.trip}" is missing: add --url https://<the trip's address>, set TRIP_API_URL, or give the address itself to --trip. Nothing was sent.`);
  const address = from.replace(/\/+$/, "");
  const api = client({ base: address, env, fetch: deps.fetch, as: args.as });
  const say = (line: string) => deps.out(`[translate] ${line}`);
  const deadline = deps.now() + args.minutes * 60_000;

  // ---- what is published, and under which settings ----
  let state: Awaited<ReturnType<typeof api.published>>;
  try {
    state = await api.published();
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      say("nothing is published yet: nothing to translate");
      return 1;
    }
    throw e;
  }
  installTripSettings(parseTripSettings(await api.settings()));
  if (!(tripSettings().languages as readonly string[]).includes(args.lang)) {
    say(`${args.lang} is not one of the trip's languages: nothing to translate`);
    return 0;
  }
  say(`version ${state.version} is published; ${args.lang} is ${state.langs[args.lang]?.complete ? "complete" : "not complete"}`);

  // ---- the English files of that version, the glossary and the hand-fixed wording, the cache ----
  const bundles: Record<string, unknown> = {};
  for (const f of FILES) bundles[f] = await api.file(f);
  const notes = await api.notes();
  // Every trip gets the engine's starter glossary; the trip's own note, when it has one, adds its terms after it. A trip made with the
  // setup form has no note until its kickoff (or `plan note`) writes one: it is translated with the starter alone.
  const glossaryNote = notes.find((n) => n.path === tripGlossaryPath(args.lang))?.body;
  const glossary = glossaryFor(args.lang, glossaryNote);
  if (!glossaryNote?.trim()) say(`the plan has no note ${tripGlossaryPath(args.lang)}: translating with the engine's starter glossary alone`);
  let overrides: Record<string, string> = {};
  const overridesNote = notes.find((n) => n.path === `i18n/overrides.${args.lang}.json`)?.body;
  if (overridesNote) {
    try {
      overrides = JSON.parse(overridesNote) as Record<string, string>;
    } catch {
      say(`i18n/overrides.${args.lang}.json is not valid JSON: its lines are ignored this run`);
    }
  }
  let cache = new Map<string, string>();
  let failures = new Map<string, number>();
  try {
    cache = new Map((await api.cache(args.lang)).map((r) => [r.hash, r.text]));
    failures = new Map((await api.cache(FAILED_LANG)).map((r) => [r.hash, failureCount(r.text)]));
  } catch (e) {
    say(`cache not available, starting empty: ${(e as Error).message.split("\n")[0]}`);
  }

  const segments = collect(Object.values(bundles), PROMPT_VERSION);
  const { done, refused } = usableCached(segments, cache);
  for (const r of refused.slice(0, 20)) say(`  cached row refused ${r}`);
  const plan = toTranslate(segments, done, failures, args.retryFailed);
  const todo = plan.todo.slice(0, args.limit);
  say(`${segments.length} segments, ${done.size} cached, ${refused.length} cached rows refused, ${todo.length} to translate (up to ${args.minutes} min, ${assistant}${args.model ? `, model ${args.model}` : ""})`);
  if (plan.givenUp.length) say(`${plan.givenUp.length} left in English: their answers failed the checks before (fix by hand in the note i18n/overrides.${args.lang}.json, or run with --retry-failed)`);

  // ---- translate what is missing ----
  const call = todo.length ? (deps.model ?? ((system, model) => assistantCaller(assistant, system, model)))(systemPrompt(tripSettings().country, glossary), args.model) : async () => ({});
  const { fresh, rejected, failed } = await runBatches(todo, done, { call, deadline, concurrency: args.concurrency, log: say });
  for (const r of rejected.slice(0, 20)) say(`  rejected ${r}`);

  // ---- the cache, written back (a failure here costs only the next run's time) ----
  const freshFailures = new Map<string, number>();
  for (const h of new Set(failed)) freshFailures.set(h, (failures.get(h) ?? 0) + 1);
  try {
    for (const [lang, rows] of [
      [args.lang, [...fresh].map(([hash, text]) => ({ hash, text }))],
      [FAILED_LANG, [...freshFailures].map(([hash, n]) => ({ hash, text: failureText(n) }))],
    ] as const)
      for (let i = 0; i < rows.length; i += CACHE_CHUNK) await api.saveCache(lang, rows.slice(i, i + CACHE_CHUNK));
    if (fresh.size) say(`cached ${fresh.size} new segments`);
  } catch (e) {
    say(`couldn't save the cache (the translations are still used this time): ${(e as Error).message.split("\n")[0]}`);
  }

  // ---- hand-fixed wording wins over the machine's ----
  for (const r of applyOverrides(done, segments, overrides)) say(`override refused ${r}`);
  const missing = segments.filter((s) => !done.has(s.hash)).length;

  // ---- the translated files, stored beside the version they translate ----
  const out: Record<string, string> = {};
  for (const [name, bundle] of Object.entries(bundles)) out[name] = JSON.stringify(applyTranslations(bundle, PROMPT_VERSION, done));
  // Family members' copy, cut down from the translated plan. One that fails the family contract is never stored: the version's checked
  // English family file is stored in its place, which is what family readers would be served anyway. Leaving the file out instead kept
  // the version in the work queue (worker/plan/translated.ts translationsWaiting counts a missing file), and every run, answering from
  // the cache, failed the same way. Its lines are counted as left in English, so the language does not read as complete.
  let familyLeft: number | undefined;
  try {
    out.family = familyJson(JSON.parse(out.content) as ContentBundle);
  } catch (e) {
    say(`the Spanish family file breaks the family contract, so the English one is stored for it: ${(e as Error).message.split("\n")[0]}`);
    try {
      const englishFamily = await api.file("family");
      out.family = JSON.stringify(englishFamily);
      familyLeft = Math.max(1, collect([englishFamily], PROMPT_VERSION).length);
    } catch (e2) {
      say(`the English family file could not be read, so no family file is stored: ${(e2 as Error).message.split("\n")[0]}`);
    }
  }
  let exit = 0;
  for (const [name, text] of Object.entries(out)) {
    const res = await api.putFile(state.version, args.lang, name, text, name === "family" && familyLeft !== undefined ? familyLeft : missing);
    if (res.ok) continue;
    const message = ((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`;
    say(`${name}.json was not stored: ${message}`);
    exit = res.status === 409 ? 1 : 2;
    if (res.status === 409) break; // a newer version is published: the rest would be refused the same way
  }
  say(`${exit === 0 ? "stored" : "stopped"} for version ${state.version}: ${segments.length - missing}/${segments.length} segments in Spanish, ${missing} still English, ${rejected.length} rejected this run`);
  return exit;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(process.argv.slice(2), { env: process.env, fetch, out: (l) => console.log(l), now: () => Date.now() }).then(
    (code) => process.exit(code),
    (e) => {
      console.error(e instanceof Error ? e.message : String(e));
      process.exit(2);
    },
  );
}
