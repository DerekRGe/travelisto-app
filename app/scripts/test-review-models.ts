/**
 * New models for the test review (roadmap V.13). It reads the provider's model list, compares it with every id it has seen
 * before, and opens the issue "New models for the test review" (or adds to the open one) with each new model of a family in
 * test-review/models.json. It never changes which model reviews: that takes a pull request. From app/:
 *
 *   node scripts/test-review-models.ts [--provider gemini|copilot] [--list <file>] [--seen <file>] [--save <file>] [--dry-run]
 *   node scripts/test-review-models.ts fetch <out> [--provider <p>] [--list <file>]   only read the list, and write it to <out>
 *   node scripts/test-review-models.ts previous <dir>                                the workflow only: the last run's record
 *
 * --list is a saved list used in place of the live one: Gemini's answer (`{"models": [...]}`), `[{"id", "vendor"}]`, or ids
 * on their own lines or separated by commas. --seen is the record of an earlier run, --save where to write the new one; with
 * no record for the provider the run is its first: it records and opens nothing. --dry-run prints the issue text, asks `gh`
 * nothing and writes nothing. The provider defaults to TEST_REVIEW_PROVIDER. Exit 0: done. 2: it could not.
 *
 * Where each live list comes from (documentation read on 2026-12-30):
 *   gemini    GET /v1beta/models, paged with pageToken, the key in the x-goog-api-key header.
 *             https://aistudio.google.com/api-reference/models/list-models and https://aistudio.google.com/docs/api-key
 *   copilot   the data behind GitHub's "supported models" page, a public file read with no token:
 *             data/tables/copilot/model-release-status.yml in github/docs (COPILOT_MODELS_URL). GitHub documents no way for a
 *             Copilot Requests token to list models (the CLI reference has only the interactive `/model` picker, and
 *             api.githubcopilot.com/models is undocumented). So this is what Copilot offers in general, not what one plan has:
 *             a plan may lack a model or have it switched off. The file holds names, so an id is derived from each one
 *             ("Gemini 4 Hydrogen" is gemini-4-hydrogen): check it with `/model`. Its release statuses are free text (all
 *             "GA" on that day); one saying closing down, retired or deprecated is left out. A file that is missing or not of
 *             that shape fails the run, so it is never taken for "no new models". --list still replaces it.
 *             https://docs.github.com/en/copilot/reference/ai-models/supported-models
 *
 * A family is matched by the vendor the list reports, else by how its ids begin (PREFIXES). An id is a provider's text, so
 * one that is not plainly an id is counted and dropped, never printed. Plain `node` runs this file before anything is
 * installed, so it and what it imports use only Node's own modules.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { unknownFlag, wantsHelp } from "./cli-flags.ts";
import { readConfig } from "./test-review-core.ts";
import { KEY_VARIABLE, type ProviderName, redact } from "./test-review-providers.ts";

export const ISSUE_TITLE = "New models for the test review";
/** Who the workflow's token opens issues as, in gh's words. No person's login can hold a slash. */
export const REPORTER = "app/github-actions";
export const WORKFLOW = "test-review-models.yml";
/** The workflow step that passes only once the record is uploaded: how a later run finds the run that holds it. */
export const RECORD_STEP = "The list is recorded";
export const ARTIFACT = "test-review-models-seen";
const RUNS_READ = 50;
const LIST_MAX = 40;
const PAGES_MAX = 20;
const GEMINI_MODELS_URL = "https://generativelanguage.googleapis.com/v1beta/models";
export const COPILOT_MODELS_URL = "https://raw.githubusercontent.com/github/docs/main/data/tables/copilot/model-release-status.yml";

/** How each family's ids begin, for a list that names no vendor. */
export const PREFIXES: Record<string, RegExp> = { google: /^(gemini|gemma)-/, openai: /^(gpt-|o\d)/, anthropic: /^claude-/, xai: /^grok-/ };
export const MODEL_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export type Model = { id: string; vendor?: string };
export type Listing = { models: Model[]; rejected: number };
export type Seen = Partial<Record<ProviderName, string[]>>;
export type Found = { id: string; family: string };
type Gh = (args: string[], input?: string) => { ok: boolean; out: string };

type Entry = { id?: unknown; name?: unknown; vendor?: unknown; supportedGenerationMethods?: unknown };

/** The entries of a saved or live list, whichever of the accepted shapes it has. */
function entries(text: string): unknown[] {
  const bare = text.trim();
  if (!bare.startsWith("{") && !bare.startsWith("[")) return bare.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
  const parsed = JSON.parse(bare) as unknown;
  const all = Array.isArray(parsed) ? parsed : ((parsed as { models?: unknown; data?: unknown }).models ?? (parsed as { data?: unknown }).data);
  if (!Array.isArray(all)) throw new Error("the list holds no array of models");
  return all;
}

export function parseList(text: string): Listing {
  const models = new Map<string, Model>();
  let rejected = 0;
  for (const raw of entries(text)) {
    const e = (typeof raw === "string" ? { id: raw } : (raw ?? {})) as Entry;
    // Gemini says what each model can do: one that cannot generate (an embedding model) cannot review.
    if (Array.isArray(e.supportedGenerationMethods) && !e.supportedGenerationMethods.includes("generateContent")) continue;
    const named = typeof e.id === "string" ? e.id : typeof e.name === "string" ? e.name.replace(/^models\//, "") : "";
    if (!MODEL_ID.test(named)) rejected++;
    else models.set(named, { id: named, ...(typeof e.vendor === "string" ? { vendor: e.vendor } : {}) });
  }
  if (models.size === 0) throw new Error(`the list holds no model id (${rejected} entries did not look like one)`);
  return { models: [...models.values()].sort((a, b) => a.id.localeCompare(b.id)), rejected };
}

export function familyOf(model: Model, families: string[]): string | undefined {
  const vendor = model.vendor?.toLowerCase();
  if (vendor) return families.find((f) => vendor.includes(f));
  return families.find((f) => PREFIXES[f]?.test(model.id));
}

/** The new models of a known family. None on a provider's first run: there is nothing to compare with. */
export function newModels(listing: Listing, seen: Seen, provider: ProviderName, families: string[]): Found[] {
  const before = seen[provider];
  if (!before) return [];
  const known = new Set(before);
  return listing.models.flatMap((m) => {
    const family = known.has(m.id) ? undefined : familyOf(m, families);
    return family ? [{ id: m.id, family }] : [];
  });
}

/** Every id ever seen, so a model that leaves a list and comes back is not announced twice. */
export const record = (listing: Listing, seen: Seen, provider: ProviderName): Seen => ({
  ...seen,
  [provider]: [...new Set([...(seen[provider] ?? []), ...listing.models.map((m) => m.id)])].sort(),
});

export function issueText(found: Found[], provider: ProviderName, day: string): string {
  const shown = found.slice(0, LIST_MAX);
  return [
    `**${day}**, new in the ${provider} model list:`,
    ...shown.map((m) => `- \`${m.id}\` (${m.family})`),
    ...(found.length > shown.length ? [`- and ${found.length - shown.length} more: see the run`] : []),
    ...(provider === "copilot"
      ? ["", "This is what GitHub's documentation says Copilot offers in general: your plan may not include a model, or may have it switched off. Each id is derived from the documented name, so check it with `/model` in the Copilot CLI before the benchmark."]
      : []),
    "",
    `To try a candidate, from \`app/\`, with \`TEST_REVIEW_PROVIDER=${provider}\` and \`${KEY_VARIABLE[provider]}\` set (each run is a paid call per benchmark case):`,
    "",
    "```",
    `npm run test-review -- --benchmark --model ${shown[0]?.id ?? "<id>"}`,
    "npm run test-review -- --benchmark    # the current model, to compare",
    "```",
    "",
    "A candidate is taken only if it catches at least as many and its cost is acceptable, in a pull request that changes `test-review/models.json` and records the decision in `docs/decisions.md`. Its cost reads `unknown` until its price is in that file.",
  ].join("\n");
}

export const ISSUE_INTRO = "A monthly job (`.github/workflows/test-review-models.yml`) lists the models the test review could use. Nothing is switched by itself.";

/** Opens the issue or adds to the open one, never to one a person opened with the same title: on a public repository anyone can. */
export function fileIssue(gh: Gh, text: string): "opened" | "added" {
  const found = gh(["issue", "list", "--state", "open", "--search", `"${ISSUE_TITLE}" in:title author:${REPORTER}`, "--json", "number,title,author", "--limit", "20"]);
  if (!found.ok) throw new Error(`could not list the open issues: ${found.out}`);
  const open = (JSON.parse(found.out || "[]") as { number: number; title: string; author: { login: string } }[]).filter((i) => i.title === ISSUE_TITLE && i.author.login === REPORTER).sort((a, b) => a.number - b.number)[0];
  const made = open ? gh(["issue", "comment", String(open.number), "--body-file", "-"], text) : gh(["issue", "create", "--title", ISSUE_TITLE, "--body-file", "-"], `${ISSUE_INTRO}\n\n${text}`);
  if (!made.ok) throw new Error(`could not write the issue: ${made.out}`);
  return open ? "added" : "opened";
}

/**
 * Downloads the last record into `dir`. False when no run has made one. It throws when GitHub cannot be read, or when a run
 * made a record that can no longer be had (an artifact lasts 90 days at most): starting over would hide every model since.
 */
export function downloadRecord(gh: Gh, repo: string, dir: string): boolean {
  const ask = (args: string[]): string => {
    const r = gh(args);
    if (!r.ok) throw new Error(`could not read the earlier runs: ${r.out}`);
    return r.out;
  };
  const ids = ask(["api", `repos/${repo}/actions/workflows/${WORKFLOW}/runs?status=success&per_page=${RUNS_READ}`, "--jq", ".workflow_runs[].id"]).split("\n").filter(Boolean);
  for (const id of ids) {
    const steps = JSON.parse(ask(["api", `repos/${repo}/actions/runs/${id}/jobs`, "--jq", "[.jobs[].steps[]?]"])) as { name: string; conclusion: string | null }[];
    if (!steps.some((s) => s.name === RECORD_STEP && s.conclusion === "success")) continue;
    const got = gh(["run", "download", id, "--repo", repo, "--name", ARTIFACT, "--dir", dir]);
    if (!got.ok) throw new Error(`run ${id} recorded the models seen, and that record cannot be downloaded (${got.out.split("\n")[0]}). Run the workflow by hand with "fresh" ticked to record today's list and start from it.`);
    return true;
  }
  return false;
}

/**
 * The `name`, `provider`, `release_status` entries of GitHub's file, and nothing else: no YAML library is installed where this
 * runs, and any other line means the file is no longer what this reads.
 */
export function parseCopilotTable(text: string): { name: string; provider: string; release_status: string }[] {
  const entries: Record<string, string>[] = [];
  const wrong = (why: string): never => {
    throw new Error(`${COPILOT_MODELS_URL} is not the list this reads (${why}). Until the script is fixed, run the workflow by hand with the model ids in the "list" input.`);
  };
  for (const [n, line] of text.split("\n").entries()) {
    if (/^\s*(#.*)?$/.test(line)) continue;
    const m = /^(- | {2})(name|provider|release_status): +(?:'([^']*)'|"([^"\\]*)"|([^'"#[\]{}|>&*!][^#]*?)) *(?:#.*)?$/.exec(line.trimEnd());
    if (!m) wrong(`line ${n + 1}`);
    else {
      const [, lead, key, single, double, plain] = m;
      if (lead === "- ") entries.push({});
      const entry = entries.at(-1);
      if (!entry || key in entry) wrong(`line ${n + 1}`);
      else entry[key] = (single ?? double ?? plain ?? "").trim();
    }
  }
  if (entries.length === 0) wrong("no entries");
  for (const [i, e] of entries.entries()) if (!e.name || !e.provider || !e.release_status) wrong(`entry ${i + 1} lacks a name, a provider or a release_status`);
  return entries as { name: string; provider: string; release_status: string }[];
}

/** The id `/model` most likely uses for a documented name. A name that gives no plain id is counted as left out. */
export const idOf = (name: string): string => name.toLowerCase().replace(/\(preview\)/g, "").replace(/[()]/g, "").trim().replace(/\s+/g, "-");

async function copilotList(fetcher: typeof fetch): Promise<string> {
  let status: number;
  let text: string;
  try {
    // No headers: a public file, and no token of any kind goes to it.
    const response = await fetcher(COPILOT_MODELS_URL, { redirect: "error", signal: AbortSignal.timeout(60_000) });
    status = response.status;
    text = await response.text();
  } catch (error) {
    throw new Error(`could not read ${COPILOT_MODELS_URL}: ${(error as Error).message.slice(0, 300)}. Run the workflow by hand with the model ids in the "list" input.`);
  }
  if (status !== 200) throw new Error(`${COPILOT_MODELS_URL} answered ${status}. Run the workflow by hand with the model ids in the "list" input.`);
  const offered = parseCopilotTable(text).filter((e) => !/closing|retir|deprecat/i.test(e.release_status));
  return JSON.stringify({ models: offered.map((e) => ({ id: idOf(e.name), vendor: e.provider })) });
}

/** The provider's live list, as JSON that parseList reads. */
export async function liveList(provider: ProviderName, env: NodeJS.ProcessEnv, fetcher: typeof fetch = fetch): Promise<string> {
  if (provider === "copilot") return copilotList(fetcher);
  const key = env[KEY_VARIABLE.gemini];
  if (!key) throw new Error(`${KEY_VARIABLE.gemini} is not set`);
  const models: unknown[] = [];
  let token = "";
  for (let page = 0; page < PAGES_MAX; page++) {
    let status: number;
    let body: { models?: unknown[]; nextPageToken?: string; error?: { message?: string } };
    try {
      const response = await fetcher(`${GEMINI_MODELS_URL}?pageSize=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`, { headers: { "x-goog-api-key": key }, redirect: "error", signal: AbortSignal.timeout(60_000) });
      status = response.status;
      body = (await response.json()) as typeof body;
    } catch (error) {
      throw new Error(`the Gemini model list request failed: ${redact((error as Error).message, key).slice(0, 300)}`);
    }
    if (status !== 200) throw new Error(`Gemini answered ${status}: ${redact(String(body.error?.message ?? "no message"), key).replace(/\s+/g, " ").slice(0, 300)}`);
    models.push(...(body.models ?? []));
    token = body.nextPageToken ?? "";
    if (!token) return JSON.stringify({ models });
  }
  throw new Error(`the Gemini model list did not end after ${PAGES_MAX} pages`);
}

const realGh: Gh = (args, input) => {
  // GH_REPO names the repository for gh whatever folder the step runs in.
  const r = spawnSync("gh", args, { encoding: "utf8", input, env: { ...process.env, GH_REPO: process.env.GH_REPO ?? process.env.GITHUB_REPOSITORY } });
  return { ok: r.status === 0, out: (r.status === 0 ? r.stdout : r.stderr || String(r.error ?? "")).trim() };
};

const USAGE = "usage: test-review-models [--provider gemini|copilot] [--list <file>] [--seen <file>] [--save <file>] [--dry-run] | fetch <out> | previous <dir>";

export async function main(argv: string[], env: NodeJS.ProcessEnv, { log = console.log, gh = realGh, fetcher }: { log?: (line: string) => void; gh?: Gh; fetcher?: typeof fetch } = {}): Promise<number> {
  if (wantsHelp(argv)) {
    log(USAGE);
    return 0;
  }
  const bad = unknownFlag(argv, { value: ["provider", "list", "seen", "save"], bare: ["dry-run"] });
  if (bad) {
    log(`test-review-models: unknown flag ${bad}\n${USAGE}`);
    return 2;
  }
  const flag = (name: string): string | undefined => {
    const at = argv.indexOf(`--${name}`);
    return at < 0 ? undefined : argv[at + 1];
  };

  if (argv[0] === "previous") {
    if (!argv[1] || !env.GITHUB_REPOSITORY) {
      log(USAGE);
      return 2;
    }
    log(downloadRecord(gh, env.GITHUB_REPOSITORY, argv[1]) ? "The last record is downloaded." : "No run has recorded a list yet: this one is the first.");
    return 0;
  }

  const provider = flag("provider") ?? env.TEST_REVIEW_PROVIDER;
  if (provider !== "gemini" && provider !== "copilot") {
    log(`test-review-models: name the provider with --provider or TEST_REVIEW_PROVIDER (gemini or copilot).\n${USAGE}`);
    return 2;
  }
  const out = argv[0] === "fetch" ? argv[1] : undefined;
  if ((argv[0] === "fetch" && !out) || (argv[0] && argv[0] !== "fetch" && !argv[0].startsWith("--"))) {
    log(USAGE);
    return 2;
  }
  const file = flag("list");
  const listing = parseList(file ? readFileSync(file, "utf8") : await liveList(provider, env, fetcher));
  log(`${listing.models.length} models in the ${provider} list${listing.rejected ? `; ${listing.rejected} entries did not look like a model id and were left out` : ""}.`);
  if (out) {
    writeFileSync(out, `${JSON.stringify({ models: listing.models })}\n`);
    return 0;
  }

  const seenFile = flag("seen");
  // A record that is there and cannot be read throws: it is never taken for a first run.
  const seen = seenFile && existsSync(seenFile) ? (JSON.parse(readFileSync(seenFile, "utf8")) as { seen: Seen }).seen : {};
  const dryRun = argv.includes("--dry-run");
  if (!seen[provider]) log(`No earlier ${provider} list: this run records it and opens nothing.`);
  else {
    const families = readConfig().families.map((f) => f.family);
    const found = newModels(listing, seen, provider, families);
    if (found.length === 0) log("No new model of a family in test-review/models.json.");
    else {
      const text = issueText(found, provider, new Date().toISOString().slice(0, 10));
      if (dryRun) log(`Dry run: the issue "${ISSUE_TITLE}" would get:\n\n${text}`);
      else log(`${fileIssue(gh, text) === "opened" ? "Opened" : "Added to"} the issue "${ISSUE_TITLE}": ${found.map((m) => m.id).join(", ")}.`);
    }
  }
  // After the issue: a run that could not write it leaves the record as it was, and the next one finds the models again.
  const save = flag("save");
  if (save && !dryRun) writeFileSync(save, `${JSON.stringify({ seen: record(listing, seen, provider) }, null, 2)}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2), process.env).then(
    (code) => {
      process.exitCode = code;
    },
    (error: Error) => {
      // Our own messages, gh's and Node's: the provider's are scrubbed of the key where they are made.
      console.error(`test-review-models: ${error.message}`);
      process.exitCode = 2;
    },
  );
}
