/**
 * Set up a self-hosted copy in one command (roadmap O.21a, decided 2026-12-17): `npm run setup` from `app/`.
 *
 *   npm run setup                         asks what it cannot guess, then does every step
 *   npm run setup -- --yes --config answers.json     no questions: every answer from flags, the environment or the file
 *
 * Steps, in order. Each one looks at what already exists and skips what is done, so it can be run again after a failure or
 * to finish a half-done setup:
 *   1. node       the Node version in .nvmrc; installs the packages when node_modules is missing
 *   2. login      Wrangler is signed in (`wrangler whoami`), else runs `wrangler login`; picks the account when there are several
 *   3. answers    the few answers it cannot guess: the portal's hostname, the sign-in email sender, the first owner, the photo rule,
 *                 and which assistant is used, if any. Kept (no secrets) in the git-ignored .setup/state.json for the next run
 *   4. config     writes the git-ignored wrangler.deploy.jsonc from wrangler.example.jsonc (or updates the one there)
 *   5. resources  the D1 database and the two R2 buckets, named from a prefix; an existing one of that name is reused
 *   6. migrate    `npm run db:migrate:remote` with WRANGLER_CONFIG (applies only what is new); its long tables are shown only when it fails
 *   7. deploy     `npm run deploy` with WRANGLER_CONFIG; skipped when this commit and this configuration are already deployed and
 *                 the Worker is still on Cloudflare (`wrangler deployments list`)
 *   8. secrets    every secret the Worker has not got: the random ones are made here (never asked, never printed), the Resend key is
 *                 asked right after step 4, so nobody has to wait for the build to type it; the operator's own tokens are copied to the git-ignored app/.triage.env (mode 600). Tokens belong to one
 *                 deployment (account and Worker): a second deployment from the same checkout gets fresh ones, and the first's are
 *                 set aside in app/.setup/operator/ until setup runs for it again
 *   9. owner      the first owner's account with platform.admin and trips.create (`npm run accounts -- owner`), no trip yet; done
 *                 once per database and address, so a new prefix or a recreated database gets its owner again
 *  10. next       prints what it cannot do: the Custom Domain, the Resend domain check, and where to sign in
 *
 * Flags (each has an environment variable, and each answer can come from the --config JSON file under the name in brackets):
 *   --prefix <name>          [prefix]       SETUP_PREFIX        names the Worker, `<prefix>-db`, `<prefix>-files` and `<prefix>-files-copy` (default travelisto)
 *   --location <hint>        [location]     SETUP_LOCATION      weur|eeur|enam|wnam|apac|oc: where the database lives (default enam)
 *   --portal-host <host>     [portalHost]   SETUP_PORTAL_HOST   the portal's hostname, e.g. trips.example.com
 *   --cookie-domain <domain> [cookieDomain] SETUP_COOKIE_DOMAIN default: the portal's hostname without its first label
 *   --sign-in-from <from>    [signInFrom]   SETUP_SIGN_IN_FROM  default: Travelisto <signin@mail.<cookie domain>>
 *   --owner-email <email>    [ownerEmail]   SETUP_OWNER_EMAIL   the first owner
 *   --owner-name <name>      [ownerName]    SETUP_OWNER_NAME    default: the address's local part
 *   --photo-rule open|credited [photoRule]  SETUP_PHOTO_RULE    default open (docs/hosting/configuration.md)
 *   --assistant <name>       [assistant]    SETUP_ASSISTANT     no|claude|chatgpt|gemini (default no; gemini is untried). One that is
 *                            chosen gets its AGENT_TOKEN. --routine, SETUP_ROUTINE=yes and [routine] still mean claude; --no-routine means no
 *   --account-id <id>        [accountId]    CLOUDFLARE_ACCOUNT_ID  the Cloudflare account, when the login sees several
 *   --wrangler-config <file>                WRANGLER_CONFIG     default wrangler.deploy.jsonc
 *   --redeploy               deploy even when this commit is already deployed
 *   --skip-checks            build without the lint and the unit tests (`npm run build:fast`, which still runs the type check), then deploy
 *   --yes, -y                ask nothing: a missing answer stops with the flag that gives it
 *   --allow-tracked-config   write a configuration git tracks (the upstream maintainer's wrangler.jsonc is refused without it)
 * Secrets come from the environment or a hidden prompt, never from a flag or the --config file: RESEND_API_KEY, and optionally
 * GEMINI_API_KEY or OPENAI_API_KEY (the assistant's image key: written to app/.triage.env only, never to the Worker).
 *
 * Every command is started without a shell, and a secret only ever travels on a child's standard input. Every effect goes through
 * `Deps`, so scripts/setup.test.ts runs the whole thing against a stand-in Wrangler and touches no account.
 */
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { applyEdits, findNodeAtLocation, type JSONPath, type Node as JsonNode, modify, type ParseError, parseTree, printParseErrorCode } from "jsonc-parser";
import { type Assistant, ASSISTANTS, NO_ASSISTANT } from "../src/shared/assistants";

// ---- answers --------------------------------------------------------------------------------------------------------------------

export const LOCATIONS = ["weur", "eeur", "enam", "wnam", "apac", "oc"] as const;
export type Location = (typeof LOCATIONS)[number];
/** The Worker's placement region for each D1 location hint: run the Worker next to its database (wrangler.example.jsonc explains why). */
export const PLACEMENT: Record<Location, string> = {
  weur: "aws:eu-central-1",
  eeur: "aws:eu-central-1",
  enam: "aws:us-east-1",
  wnam: "aws:us-west-2",
  apac: "aws:ap-southeast-1",
  oc: "aws:ap-southeast-2",
};

export interface Answers {
  prefix: string;
  location: Location;
  portalHost: string;
  cookieDomain: string;
  signInFrom: string;
  ownerEmail: string;
  ownerName: string;
  photoRule: "open" | "credited";
  /** Which AI runs the assistant, or none. */
  assistant: Assistant | "no";
  accountId?: string;
}
type Key = keyof Answers;

const HOST = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const EMAIL = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i;

interface Question {
  key: Key;
  flag: string;
  env: string;
  ask: string;
  /** The default, from the answers already given; undefined = it must be answered. */
  guess?: (a: Partial<Answers>) => string | undefined;
  /** An error message, or null when the value is good. */
  check: (v: string, a: Partial<Answers>) => string | null;
}

const CHOICES = ["no", ...ASSISTANTS] as const;

export const QUESTIONS: Question[] = [
  {
    key: "prefix",
    flag: "--prefix",
    env: "SETUP_PREFIX",
    ask: "A short name for this copy; it names the Worker, the database and the bucket",
    guess: () => "travelisto",
    check: (v) =>
      !/^[a-z][a-z0-9-]{1,30}[a-z0-9]$/.test(v)
        ? "3 to 32 lower-case letters, digits and hyphens, starting with a letter"
        : v.startsWith("trip-engine")
          ? "trip-engine-* names are the upstream maintainer's own resources: choose another prefix"
          : null,
  },
  {
    key: "location",
    flag: "--location",
    env: "SETUP_LOCATION",
    ask: `Where most of your travelers are, for the database (${LOCATIONS.join(", ")})`,
    guess: () => "enam",
    check: (v) => ((LOCATIONS as readonly string[]).includes(v) ? null : `one of ${LOCATIONS.join(", ")}`),
  },
  {
    key: "portalHost",
    flag: "--portal-host",
    env: "SETUP_PORTAL_HOST",
    ask: "The portal's hostname, under a domain on your Cloudflare account (e.g. trips.example.com)",
    check: (v) => (HOST.test(v) && v.split(".").length >= 3 ? null : "a hostname with at least three labels, such as trips.example.com"),
  },
  {
    key: "cookieDomain",
    flag: "--cookie-domain",
    env: "SETUP_COOKIE_DOMAIN",
    ask: "The parent domain the sign-in covers (the portal and every trip's address are under it)",
    guess: (a) => a.portalHost?.split(".").slice(1).join("."),
    check: (v, a) => (!HOST.test(v) ? "a domain such as example.com" : a.portalHost && !a.portalHost.endsWith(`.${v}`) ? `the portal's hostname (${a.portalHost}) must be under it` : null),
  },
  {
    key: "signInFrom",
    flag: "--sign-in-from",
    env: "SETUP_SIGN_IN_FROM",
    ask: "The From of the sign-in emails, on a domain you will verify in Resend",
    guess: (a) => (a.cookieDomain ? `Travelisto <signin@mail.${a.cookieDomain}>` : undefined),
    check: (v) => (EMAIL.test(v.match(/<([^>]+)>\s*$/)?.[1] ?? v) ? null : 'an address, or "Name <address>"'),
  },
  {
    key: "ownerEmail",
    flag: "--owner-email",
    env: "SETUP_OWNER_EMAIL",
    ask: "The first owner's email address (yours): the account that signs in first and makes trips",
    check: (v) => (EMAIL.test(v) ? null : "an email address"),
  },
  {
    key: "ownerName",
    flag: "--owner-name",
    env: "SETUP_OWNER_NAME",
    ask: "The first owner's name, as the app shows it",
    guess: (a) => a.ownerEmail?.split("@")[0],
    check: (v) => (v.trim() && v.trim().length <= 60 ? null : "1 to 60 characters"),
  },
  {
    key: "photoRule",
    flag: "--photo-rule",
    env: "SETUP_PHOTO_RULE",
    ask: "Which place photos to store: open (uploads and openly licensed) or credited (also photos found online, with credit; a legal choice you take on)",
    guess: () => "open",
    check: (v) => (v === "open" || v === "credited" ? null : "open or credited"),
  },
  {
    key: "assistant",
    flag: "--assistant",
    env: "SETUP_ASSISTANT",
    ask: "Which AI assistant will you run, if any? no, claude (a Claude subscription), chatgpt, or gemini (untried)",
    guess: () => "no",
    check: (v) => ((CHOICES as readonly string[]).includes(v) ? null : `one of ${CHOICES.join(", ")}`),
  },
];

/** `routine` (yes or no) is the older way to say `assistant` (claude or no): scripts, answers files and saved answers still use it. */
type GivenKey = Key | "routine";
const ANSWER_KEYS = new Set<string>([...QUESTIONS.map((q) => q.key), "accountId", "routine"]);

// ---- arguments ----------------------------------------------------------------------------------------------------------------

export interface Options {
  yes: boolean;
  configFile?: string;
  wranglerConfig?: string;
  allowTrackedConfig: boolean;
  redeploy: boolean;
  skipChecks: boolean;
  help: boolean;
  given: Partial<Record<GivenKey, string>>;
}

export function parseArgs(argv: string[]): Options {
  const o: Options = { yes: false, allowTrackedConfig: false, redeploy: false, skipChecks: false, help: false, given: {} };
  const byFlag = new Map(QUESTIONS.map((q) => [q.flag, q.key]));
  byFlag.set("--account-id", "accountId");
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--yes" || a === "-y") o.yes = true;
    else if (a === "--help" || a === "-h") o.help = true;
    else if (a === "--allow-tracked-config") o.allowTrackedConfig = true;
    else if (a === "--redeploy") o.redeploy = true;
    else if (a === "--skip-checks") o.skipChecks = true;
    else if (a === "--routine") o.given.routine = "yes";
    else if (a === "--no-routine") o.given.routine = "no";
    else if (a === "--config") o.configFile = value();
    else if (a === "--wrangler-config") o.wranglerConfig = value();
    else if (byFlag.has(a)) o.given[byFlag.get(a) as Key] = value();
    else if (/key|token|secret/i.test(a)) throw new Error(`${a}: a secret is never a flag (it would stay in your shell history). Set it in the environment, or let setup ask for it.`);
    else throw new Error(`Unknown option ${a} (npm run setup -- --help)`);
  }
  return o;
}

/** The answers in a --config file: JSON, the answer names only. A secret there is refused: it belongs in the environment. */
export function readAnswersFile(text: string): Partial<Record<GivenKey, string>> {
  const data = JSON.parse(text) as Record<string, unknown>;
  const out: Partial<Record<GivenKey, string>> = {};
  for (const [k, v] of Object.entries(data)) {
    if (!ANSWER_KEYS.has(k)) throw new Error(`--config: unknown answer "${k}" (known: ${[...ANSWER_KEYS].join(", ")}). Secrets come from the environment, never from this file.`);
    out[k as GivenKey] = typeof v === "boolean" ? (v ? "yes" : "no") : String(v);
  }
  return out;
}

// ---- effects --------------------------------------------------------------------------------------------------------------------

export interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
}
export interface RunOpts {
  /** Written to the child's standard input: how a secret reaches wrangler. */
  input?: string;
  env?: Record<string, string>;
  /** The child shares this terminal (a login, a build): its output is the person's to read, and nothing is captured. */
  interactive?: boolean;
}
export type Runner = (cmd: string, args: string[], opts?: RunOpts) => RunResult;

export interface Io {
  log(line: string): void;
  /** Ask; `secret` hides what is typed. Only called when `interactive`. */
  ask(question: string, opts?: { secret?: boolean }): Promise<string>;
  interactive: boolean;
}

export interface Deps {
  run: Runner;
  io: Io;
  /** `app/`. */
  appDir: string;
  env: NodeJS.ProcessEnv;
  nodeVersion: string;
  /** Random bytes as base64url: the generated secrets. */
  random(bytes: number): string;
}

export class SetupError extends Error {}

// ---- files -------------------------------------------------------------------------------------------------------------------

export interface State {
  /** `routine` is what a run before `assistant` saved. */
  answers: Partial<Answers> & { routine?: boolean };
  d1Id?: string;
  /** `<commit>:<configuration hash>` of the last deploy that finished. */
  deployed?: string;
  /** `<database id>:<owner email>` of the last owner step that finished. */
  ownerDone?: string;
}

export const STATE_FILE = join(".setup", "state.json");
export const OPERATOR_ENV = ".triage.env";
/** Holds the process id of the setup run at work in this checkout. */
export const LOCK_FILE = join(".setup", "lock");

/** A made-up id the example carries; the real one replaces it once the database exists. */
const EXAMPLE_D1_ID = "11111111-2222-4333-8444-555555555555";

/** The configuration's syntax tree; a file that is not valid JSONC stops setup before anything is written. */
function parseConfig(text: string): JsonNode {
  const errors: ParseError[] = [];
  const tree = parseTree(text, errors, { allowTrailingComma: true, disallowComments: false });
  if (!tree || errors.length)
    throw new SetupError(
      `The configuration is not valid JSONC (${errors[0] ? `${printParseErrorCode(errors[0].error)} at character ${errors[0].offset}` : "empty"}). Fix it, or move it aside and run setup again.`,
    );
  return tree;
}

/** The top-level `account_id` a configuration names, if any: Wrangler uses it ahead of CLOUDFLARE_ACCOUNT_ID. */
export function configAccountId(text: string): string | undefined {
  const node = findNodeAtLocation(parseConfig(text), ["account_id"]);
  return node && typeof node.value === "string" && node.value.trim() ? node.value.trim() : undefined;
}

/**
 * The deployment's configuration: `base` (wrangler.example.jsonc, or the file already there) with its names, database id, region and
 * `vars` set. A JSONC-aware edit (jsonc-parser), so comments, the person's own keys and any value with quotes in it survive a re-run;
 * each fixed key it changes must already be in `base`.
 */
export function renderConfig(base: string, c: { workerName: string; dbName: string; dbId: string; bucketName: string; region: string; vars: Record<string, string> }): string {
  let out = base;
  const options = { formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" } };
  const missing = (what: string) => new SetupError(`The configuration has no ${what} to set. Start again from wrangler.example.jsonc: move your file aside and run setup again.`);
  const set = (path: JSONPath, value: string) => {
    out = applyEdits(out, modify(out, path, value, options));
  };
  const setExisting = (path: JSONPath, value: string, what: string) => {
    if (!findNodeAtLocation(parseConfig(out), path)) throw missing(what);
    set(path, value);
  };
  /** The index of the entry in a binding list (`d1_databases`, `r2_buckets`) whose `binding` is `binding`. */
  const entry = (list: string, binding: string): number => {
    const node = findNodeAtLocation(parseConfig(out), [list]);
    const i = node?.type === "array" ? (node.children ?? []).findIndex((n) => findNodeAtLocation(n, ["binding"])?.value === binding) : -1;
    if (i < 0) throw missing(`${list} entry with "binding": "${binding}"`);
    return i;
  };
  setExisting(["name"], c.workerName, '"name"');
  const db = entry("d1_databases", "DB");
  setExisting(["d1_databases", db, "database_name"], c.dbName, '"database_name"');
  setExisting(["d1_databases", db, "database_id"], c.dbId, '"database_id"');
  setExisting(["r2_buckets", entry("r2_buckets", "FILES"), "bucket_name"], c.bucketName, '"bucket_name"');
  // A configuration from before the second bucket has no entry for it, and stays without one: its owner adds it when they want it.
  const copy = (findNodeAtLocation(parseConfig(out), ["r2_buckets"])?.children ?? []).findIndex((n) => findNodeAtLocation(n, ["binding"])?.value === "FILES_COPY");
  if (copy >= 0) setExisting(["r2_buckets", copy, "bucket_name"], `${c.bucketName}-copy`, '"bucket_name"');
  setExisting(["placement", "region"], c.region, '"placement.region"');
  if (findNodeAtLocation(parseConfig(out), ["vars"])?.type !== "object") throw missing('"vars"');
  for (const [key, value] of Object.entries(c.vars)) set(["vars", key], value);
  parseConfig(out);
  return out;
}

/** KEY=value lines, as scripts/triage-client.ts reads app/.triage.env. */
export function parseEnvFile(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) out.set(m[1], m[2].replace(/^(['"])(.*)\1$/, "$2"));
  }
  return out;
}

/** `text` with each key set: an existing line is replaced in place, a new key is added at the end. */
export function upsertEnvFile(text: string, values: Record<string, string>): string {
  const left = new Map(Object.entries(values));
  const lines = text
    .split(/\r?\n/)
    .filter((l, i, all) => !(i === all.length - 1 && l === ""))
    .map((l) => {
      const k = l.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=/)?.[1];
      if (k && left.has(k)) {
        const v = left.get(k) as string;
        left.delete(k);
        return `${k}=${v}`;
      }
      return l;
    });
  for (const [k, v] of left) lines.push(`${k}=${v}`);
  return `${lines.join("\n")}\n`;
}

/** `text` without the lines that set any of `keys`. */
export function removeEnvKeys(text: string, keys: Iterable<string>): string {
  const drop = new Set(keys);
  const kept = text.split(/\r?\n/).filter((l, i, all) => !(i === all.length - 1 && l === "") && !drop.has(l.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=/)?.[1] ?? ""));
  return kept.length ? `${kept.join("\n")}\n` : "";
}

/** The JSON a wrangler command printed after any progress lines: from the first line that opens an array or an object. */
export function wranglerJson(stdout: string): unknown {
  const lines = stdout.split("\n");
  const start = lines.findIndex((l) => /^\s*[[{]/.test(l));
  if (start < 0) throw new SetupError(`wrangler printed no JSON. Its output began: ${stdout.slice(0, 200)}`);
  return JSON.parse(lines.slice(start).join("\n"));
}

// ---- the secrets ----------------------------------------------------------------------------------------------------------------

/** Made here, never asked: long random values. `local` = also copied to app/.triage.env under that name, for the operator's tools. */
export const GENERATED: { name: string; bytes: number; local?: string; when?: (a: Answers) => boolean }[] = [
  { name: "BETTER_AUTH_SECRET", bytes: 48 },
  { name: "TRIAGE_TOKEN", bytes: 32, local: "TRIAGE_TOKEN" },
  { name: "ADMIN_TOKEN", bytes: 32, local: "TRIP_ADMIN_TOKEN" },
  { name: "LOG_ACTOR_KEY", bytes: 32 },
  { name: "AGENT_TOKEN", bytes: 32, local: "AGENT_TOKEN", when: (a) => a.assistant !== "no" },
];

// ---- the steps --------------------------------------------------------------------------------------------------------------------

export interface Ctx {
  deps: Deps;
  opts: Options;
  state: State;
  answers: Answers;
  /** The deployment's configuration, relative to app/. */
  configFile: string;
  /** For every wrangler and npm child: the chosen account, no metrics. */
  childEnv: Record<string, string>;
  /** "No assistant" was never chosen, only assumed, and the configuration says nothing: it is left so, or a Claude wired by hand would stop. */
  assistantAssumed: boolean;
}

const wrangler = (deps: Deps) => join(deps.appDir, "node_modules", ".bin", process.platform === "win32" ? "wrangler.cmd" : "wrangler");
const npm = () => (process.platform === "win32" ? "npm.cmd" : "npm");

function saveState(c: { deps: Deps; state: State }) {
  const file = join(c.deps.appDir, STATE_FILE);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(c.state, null, 2)}\n`);
}

export function loadState(appDir: string): State {
  const file = join(appDir, STATE_FILE);
  if (!existsSync(file)) return { answers: {} };
  try {
    return JSON.parse(readFileSync(file, "utf8")) as State;
  } catch {
    return { answers: {} };
  }
}

/**
 * Refuses a file git tracks, or one git would not ignore: what setup writes holds a deployment's ids, the owner's address or a
 * secret, and none of it may reach a commit. Outside a git checkout (a downloaded archive) there is nothing to protect.
 */
export function mustBeIgnored(deps: Deps, rel: string, allowTracked = false): void {
  const inRepo = deps.run("git", ["rev-parse", "--is-inside-work-tree"], {}).status === 0;
  if (!inRepo) return;
  const tracked = deps.run("git", ["ls-files", "--error-unmatch", rel], {}).status === 0;
  if (tracked && !allowTracked)
    throw new SetupError(
      `${rel} is tracked by git: it is the upstream maintainer's own configuration, not yours. Setup writes your own to the git-ignored wrangler.deploy.jsonc; leave --wrangler-config out.`,
    );
  if (!tracked && deps.run("git", ["check-ignore", "-q", rel], {}).status !== 0) throw new SetupError(`${rel} is not git-ignored, and setup only writes there what must never be committed. Add it to app/.gitignore first.`);
}

export function stepNode(deps: Deps): void {
  const want = readFileSync(join(deps.appDir, ".nvmrc"), "utf8").trim().replace(/^v/, "");
  const have = deps.nodeVersion.replace(/^v/, "");
  if (want.split(".")[0] !== have.split(".")[0])
    throw new SetupError(`This is Node ${have}; the app needs Node ${want} (app/.nvmrc). With nvm: nvm install && nvm use, then run setup again.`);
  if (!existsSync(join(deps.appDir, "node_modules", ".bin", "wrangler"))) {
    deps.io.log("Installing the packages (npm ci)...");
    if (deps.run(npm(), ["ci"], { interactive: true }).status !== 0) throw new SetupError("npm ci failed: read its message above, fix it and run setup again.");
  }
  deps.io.log(`  node: ${have}`);
}

/** Signed in, or signs in; returns the accounts the login sees. */
export async function stepLogin(deps: Deps, opts: Options): Promise<{ id: string; name: string }[]> {
  const whoami = () => deps.run(wrangler(deps), ["whoami", "--json"], { env: { WRANGLER_SEND_METRICS: "false" } });
  let r = whoami();
  if (r.status !== 0) {
    if (!deps.io.interactive || opts.yes) throw new SetupError("Wrangler is not signed in. Run `npx wrangler login` (or set CLOUDFLARE_API_TOKEN), then run setup again.");
    deps.io.log("Signing in to Cloudflare: a browser window opens.");
    if (deps.run(wrangler(deps), ["login"], { interactive: true }).status !== 0) throw new SetupError("wrangler login did not finish. Run setup again to retry.");
    r = whoami();
    if (r.status !== 0) throw new SetupError("Still not signed in after wrangler login. Run `npx wrangler whoami` to see why.");
  }
  const who = wranglerJson(r.stdout) as { accounts?: { id: string; name: string }[] };
  deps.io.log("  login: signed in");
  return who.accounts ?? [];
}

const OF_ROUTINE: Record<string, string> = { yes: "claude", no: "no" };

/**
 * The assistant named on this run (flag, then environment, then --config file), under its own name or the older `routine` one; undefined
 * when neither is given. The two names saying different things is refused: setup cannot tell which one is meant.
 */
function givenAssistant(deps: Deps, opts: Options, file: Partial<Record<GivenKey, string>>): string | undefined {
  const sources = [
    { newer: ["--assistant", opts.given.assistant], older: [opts.given.routine === "no" ? "--no-routine" : "--routine", opts.given.routine] },
    { newer: ["SETUP_ASSISTANT", deps.env.SETUP_ASSISTANT], older: ["SETUP_ROUTINE", deps.env.SETUP_ROUTINE] },
    { newer: ['"assistant" in the --config file', file.assistant], older: ['"routine" in the --config file', file.routine] },
  ].map(({ newer: [newName, newValue], older: [oldName, oldValue] }) => {
    const older = oldValue?.trim() || undefined;
    if (older && !OF_ROUTINE[older]) throw new SetupError(`${oldName} ${older}: yes or no.`);
    return { newName, newer: newValue?.trim().toLowerCase() || undefined, oldName, older: older ? OF_ROUTINE[older] : undefined };
  });
  for (const a of sources)
    for (const b of sources)
      if (a.newer && b.older && a.newer !== b.older) throw new SetupError(`${b.oldName} means ${b.older}, but ${a.newName} says ${a.newer}: they disagree. Leave one of them out.`);
  for (const s of sources) if (s.newer ?? s.older) return s.newer ?? s.older;
  return undefined;
}

/**
 * The assistant already chosen: what the deployment's configuration says (a host may have set `ASSISTANT` there by hand), else the last
 * run's answer.
 */
function priorAssistant(state: State, configured: string | undefined): string | undefined {
  const set = configured?.trim().toLowerCase();
  const inFile = set === NO_ASSISTANT ? "no" : ASSISTANTS.find((a) => a === set);
  return inFile ?? state.answers.assistant ?? (state.answers.routine === undefined ? undefined : state.answers.routine ? "claude" : "no");
}

/** Every answer: flag, then environment, then --config file, then the last run's, then a question (or the default with --yes). */
export async function stepAnswers(
  deps: Deps,
  opts: Options,
  state: State,
  file: Partial<Record<GivenKey, string>>,
  accounts: { id: string; name: string }[],
  configured?: string,
): Promise<Answers> {
  const a: Partial<Answers> = {};
  const setAnswer = (k: Key, v: string) => {
    (a as Record<string, unknown>)[k] = v.trim();
  };
  const ask = !opts.yes && deps.io.interactive;
  for (const q of QUESTIONS) {
    const prior = state.answers[q.key];
    const given =
      q.key === "assistant"
        ? (givenAssistant(deps, opts, file) ?? priorAssistant(state, configured))
        : (opts.given[q.key] ?? (deps.env[q.env]?.trim() || undefined) ?? file[q.key] ?? (prior === undefined ? undefined : String(prior)));
    let v = given === undefined ? undefined : q.key === "portalHost" || q.key === "cookieDomain" || q.key === "ownerEmail" ? given.toLowerCase() : given;
    if (v === undefined) {
      const guess = q.guess?.(a);
      if (ask) {
        for (;;) {
          const typed = (await deps.io.ask(`${q.ask}${guess ? ` [${guess}]` : ""}: `)).trim();
          const candidate = typed || guess || "";
          const answer = q.key === "assistant" ? candidate.toLowerCase().replace(/^n$/, "no") : candidate;
          const err = answer ? q.check(answer, a) : "an answer is needed";
          if (!err) {
            v = answer;
            break;
          }
          deps.io.log(`  ${err}`);
        }
      } else if (guess) v = guess;
      else throw new SetupError(`No answer for "${q.ask}". Give it with ${q.flag} <value>, ${q.env}=<value>, or "${q.key}" in the --config file.`);
    }
    const err = q.check(v, a);
    if (err) throw new SetupError(`${q.flag} ${v}: ${err}.`);
    setAnswer(q.key, v);
  }
  const id = opts.given.accountId ?? (deps.env.CLOUDFLARE_ACCOUNT_ID?.trim() || undefined) ?? file.accountId ?? state.answers.accountId;
  if (id) {
    if (accounts.length && !accounts.some((x) => x.id === id)) throw new SetupError(`The signed-in login cannot see account ${id}. \`npx wrangler whoami\` lists the ones it can.`);
    a.accountId = id;
  } else if (accounts.length > 1) {
    if (!ask) throw new SetupError(`This login sees ${accounts.length} Cloudflare accounts. Choose one with --account-id <id> (\`npx wrangler whoami\` lists them).`);
    accounts.forEach((x, i) => deps.io.log(`  ${i + 1}. ${x.name} (${x.id})`));
    for (;;) {
      const n = Number((await deps.io.ask("Which Cloudflare account? (number): ")).trim());
      if (Number.isInteger(n) && n >= 1 && n <= accounts.length) {
        a.accountId = accounts[n - 1].id;
        break;
      }
    }
  } else if (accounts.length === 1) a.accountId = accounts[0].id;
  return a as Answers;
}

export const names = (a: Answers) => ({ workerName: a.prefix, dbName: `${a.prefix}-db`, bucketName: `${a.prefix}-files` });

export function configVars(a: Answers): Record<string, string> {
  // Claude is what an unset ASSISTANT means, so it is not written. "No assistant" is written, or it would read as Claude.
  const assistant: Record<string, string> = a.assistant === "claude" ? {} : { ASSISTANT: a.assistant === "no" ? NO_ASSISTANT : a.assistant };
  return { COOKIE_DOMAIN: a.cookieDomain, PORTAL_HOST: a.portalHost, SIGN_IN_FROM: a.signInFrom, PHOTO_RULE: a.photoRule, D1_QUERY_LIMIT: "1000", ...assistant };
}

/** The `ASSISTANT` variable a configuration sets, if any. */
export function configAssistant(text: string): string | undefined {
  const node = findNodeAtLocation(parseConfig(text), ["vars", "ASSISTANT"]);
  return node && typeof node.value === "string" ? node.value : undefined;
}

/** `text` without its `ASSISTANT` variable, unless that already says Claude. */
function withoutOtherAssistant(text: string): string {
  const set = configAssistant(text);
  if (set === undefined || set === "claude") return text;
  return applyEdits(text, modify(text, ["vars", "ASSISTANT"], undefined, { formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" } }));
}

/** Writes the configuration with what is known now (a made-up database id until the database exists). */
export function stepConfig(c: Ctx): void {
  const file = join(c.deps.appDir, c.configFile);
  const base = existsSync(file) ? readFileSync(file, "utf8") : readFileSync(join(c.deps.appDir, "wrangler.example.jsonc"), "utf8");
  // Wrangler takes the file's account_id ahead of CLOUDFLARE_ACCOUNT_ID, so a file naming another account would send every
  // create, migration, deploy and secret there. Stop before anything remote is written.
  const fileAccount = configAccountId(base);
  if (fileAccount && c.answers.accountId && fileAccount !== c.answers.accountId)
    throw new SetupError(
      `${c.configFile} names account_id ${fileAccount}, but setup is working on account ${c.answers.accountId}, and Wrangler would use the file's. Remove that account_id line (or set it to ${c.answers.accountId}), or run setup with --account-id ${fileAccount}, then run setup again.`,
    );
  const { ASSISTANT, ...rest } = configVars(c.answers);
  const vars: Record<string, string> = ASSISTANT && !c.assistantAssumed ? { ...rest, ASSISTANT } : rest;
  const text = renderConfig(ASSISTANT ? base : withoutOtherAssistant(base), { ...names(c.answers), dbId: c.state.d1Id ?? EXAMPLE_D1_ID, region: PLACEMENT[c.answers.location], vars });
  if (!existsSync(file) || readFileSync(file, "utf8") !== text) writeFileSync(file, text);
  c.deps.io.log(`  config: ${c.configFile}`);
}

const cf = (c: Ctx, args: string[], opts: RunOpts = {}) => c.deps.run(wrangler(c.deps), [...args, "--config", c.configFile], { ...opts, env: { ...c.childEnv, ...opts.env } });

function databases(c: Ctx): { uuid: string; name: string }[] {
  const r = cf(c, ["d1", "list", "--json"]);
  if (r.status !== 0) throw new SetupError(`wrangler d1 list failed: ${r.stderr.trim().slice(0, 400)}`);
  return (wranglerJson(r.stdout) as { uuid?: string; id?: string; name: string }[]).map((d) => ({ uuid: d.uuid ?? d.id ?? "", name: d.name }));
}

export function stepResources(c: Ctx): void {
  const n = names(c.answers);
  let db = databases(c).find((d) => d.name === n.dbName);
  if (db) c.deps.io.log(`  database: ${n.dbName} exists, reused`);
  else {
    const made = cf(c, ["d1", "create", n.dbName, "--location", c.answers.location]);
    if (made.status !== 0) throw new SetupError(`Creating the database ${n.dbName} failed: ${made.stderr.trim().slice(0, 400)}`);
    db = databases(c).find((d) => d.name === n.dbName);
    if (!db) throw new SetupError(`The database ${n.dbName} was created but is not listed yet. Run setup again in a minute.`);
    c.deps.io.log(`  database: ${n.dbName} created`);
  }
  if (c.state.d1Id !== db.uuid) {
    c.state.d1Id = db.uuid;
    saveState(c);
    stepConfig(c);
  }
  const hasCopy = /"FILES_COPY"/.test(readFileSync(join(c.deps.appDir, c.configFile), "utf8"));
  for (const bucket of [n.bucketName, ...(hasCopy ? [`${n.bucketName}-copy`] : [])]) {
    if (cf(c, ["r2", "bucket", "info", bucket]).status === 0) {
      c.deps.io.log(`  bucket: ${bucket} exists, reused`);
      continue;
    }
    const made = cf(c, ["r2", "bucket", "create", bucket, "--location", c.answers.location]);
    if (made.status !== 0)
      throw new SetupError(
        `Creating the bucket ${bucket} failed: ${made.stderr.trim().slice(0, 400)}\nR2 has to be switched on for the account once (Cloudflare dashboard, R2: it asks for a payment method; a small copy stays in the free amounts). Then run setup again.`,
      );
    c.deps.io.log(`  bucket: ${bucket} created`);
  }
}

export function stepMigrate(c: Ctx): void {
  // Captured, not shown: Wrangler prints its whole table again after every migration (about 21,000 lines for a new database), and in a
  // terminal it stops for a yes or no. Running setup is the yes.
  c.deps.io.log("  migrations: applying what is new (about a minute for a new database)...");
  const r = c.deps.run(npm(), ["run", "db:migrate:remote"], { env: { ...c.childEnv, WRANGLER_CONFIG: c.configFile, CI: "1" } });
  if (r.status !== 0) {
    // Without the table's own lines, which would push the error out of what is shown. Only the table names the migration that failed
    // (Wrangler's error does not): it is the first one listed that no table marks as applied.
    const listed = [...r.stdout.matchAll(/│\s*(\S+\.sql)\s*│(.*)/g)];
    const applied = new Set(listed.filter((m) => m[2].includes("✅")).map((m) => m[1]));
    const failed = listed.find((m) => !applied.has(m[1]))?.[1];
    const said = `${r.stdout}\n${r.stderr}`.split("\n").filter((l) => l.trim() && !/^\s*[┌├└│]/.test(l));
    throw new SetupError(`Applying the migrations failed${failed ? ` at ${failed}` : ""}. Wrangler said:\n${said.slice(-20).join("\n")}\nThe migrations already applied stay applied: fix the cause and run setup again.`);
  }
  const count = r.stdout.match(/About to apply (\d+) migration/)?.[1];
  c.deps.io.log(`  migrations: ${count ? `${count} applied` : "nothing new"}`);
}

export function stepDeploy(c: Ctx): void {
  const commit = c.deps.run("git", ["rev-parse", "HEAD"], {});
  const config = readFileSync(join(c.deps.appDir, c.configFile), "utf8");
  const mark = `${commit.status === 0 ? commit.stdout.trim() : "no-git"}:${createHash("sha256").update(config).digest("hex").slice(0, 16)}`;
  if (c.state.deployed === mark && !c.opts.redeploy) {
    // The local mark says so; the Worker must still be there too (it may have been deleted in the dashboard since).
    if (cf(c, ["deployments", "list", "--json"]).status === 0) {
      c.deps.io.log("  deploy: this commit and configuration are already deployed (--redeploy to deploy again)");
      return;
    }
    c.deps.io.log("  deploy: the Worker is not on Cloudflare any more; deploying it again");
  }
  const env = { ...c.childEnv, WRANGLER_CONFIG: c.configFile };
  c.deps.io.log(c.opts.skipChecks ? "  deploy: building (lint and unit tests skipped) and uploading..." : "  deploy: building (type check, lint and unit tests first: a few minutes) and uploading...");
  const ok = c.opts.skipChecks
    ? c.deps.run(npm(), ["run", "build:fast"], { env, interactive: true }).status === 0 && c.deps.run(wrangler(c.deps), ["deploy"], { env, interactive: true }).status === 0
    : c.deps.run(npm(), ["run", "deploy"], { env, interactive: true }).status === 0;
  if (!ok)
    throw new SetupError(
      "The deploy stopped. If one of its checks failed, read the message above: your copy is not broken. Fix the cause and run setup again, or run it with --skip-checks when you know why a check fails and accept it.",
    );
  c.state.deployed = mark;
  saveState(c);
}

/** `text` with every secret value replaced, for printing a child's error message. */
const scrub = (text: string, values: string[]) => values.reduce((t, v) => (v ? t.split(v).join("[secret]") : t), text);

/** Which deployment a token belongs to: the account and the Worker. Tokens are never shared between two deployments. */
export const deploymentKey = (a: Answers) => `${a.accountId ?? "default-account"}--${names(a).workerName}`;
/** The line in app/.triage.env that says whose tokens it holds. */
export const DEPLOYMENT_MARK = "SETUP_DEPLOYMENT";
/** The app/.triage.env keys that belong to one deployment; other keys there (an image key, the operator's own settings) are shared. */
const DEPLOYMENT_KEYS = [...GENERATED.flatMap((g) => (g.local ? [g.local] : [])), "PORTAL_URL", DEPLOYMENT_MARK];
/** Generated values on their way to one deployment's Worker (written before `secret bulk`, removed once they are there and copied). */
export const pendingFile = (a: Answers) => join(".setup", "pending", `${deploymentKey(a)}.env`);
/** Another deployment's operator values, set aside when app/.triage.env switches to this one, and put back when it switches back. */
export const setAsideFile = (key: string) => join(".setup", "operator", `${key}.env`);

function writePrivate(deps: Deps, rel: string, text: string): void {
  mustBeIgnored(deps, rel);
  const file = join(deps.appDir, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, { mode: 0o600 });
  chmodSync(file, 0o600);
}
const readIf = (deps: Deps, rel: string) => (existsSync(join(deps.appDir, rel)) ? readFileSync(join(deps.appDir, rel), "utf8") : "");

/**
 * app/.triage.env's text for this deployment. When it holds another deployment's operator values (its mark, or with no mark a
 * different PORTAL_URL), those are set aside under .setup/operator/ and this deployment's own set-aside values, if any, come back.
 */
function operatorEnvFor(c: Ctx): { text: string; switched: string | null } {
  const key = deploymentKey(c.answers);
  const text = readIf(c.deps, OPERATOR_ENV);
  const env = parseEnvFile(text);
  const portal = env.get("PORTAL_URL");
  const owner = env.get(DEPLOYMENT_MARK) ?? (portal && portal !== `https://${c.answers.portalHost}` ? `earlier-${portal.replace(/^https?:\/\//, "").replace(/[^a-z0-9.-]/gi, "_")}` : key);
  if (owner === key) return { text, switched: null };
  const theirs = DEPLOYMENT_KEYS.filter((k) => env.has(k));
  if (theirs.length) writePrivate(c.deps, setAsideFile(owner), upsertEnvFile(readIf(c.deps, setAsideFile(owner)), Object.fromEntries(theirs.map((k) => [k, env.get(k) as string]))));
  const mine = parseEnvFile(readIf(c.deps, setAsideFile(key)));
  return { text: upsertEnvFile(removeEnvKeys(text, DEPLOYMENT_KEYS), Object.fromEntries(mine)), switched: owner };
}

/**
 * The Resend key, asked before the long steps so nobody waits for the build to type it. Kept in memory only, and sent with the other
 * secrets. Not asked when the Worker has one; a Worker that is not there yet (the first run) has none.
 */
export async function stepResendKey(c: Ctx): Promise<string | undefined> {
  const given = c.deps.env.RESEND_API_KEY?.trim();
  if (given) return given;
  if (!c.deps.io.interactive || c.opts.yes) return undefined;
  const listed = cf(c, ["secret", "list", "--format", "json"]);
  if (listed.status === 0 && (wranglerJson(listed.stdout) as { name: string }[]).some((s) => s.name === "RESEND_API_KEY")) return undefined;
  return (await c.deps.io.ask("Resend API key (sending only; nothing shows as you type, Enter to set it later): ", { secret: true })).trim() || undefined;
}

/** Returns the names of the secrets the Worker already had. */
export async function stepSecrets(c: Ctx, resendKey?: string): Promise<Set<string>> {
  const listed = cf(c, ["secret", "list", "--format", "json"]);
  if (listed.status !== 0) throw new SetupError(`wrangler secret list failed: ${listed.stderr.trim().slice(0, 400)}`);
  const have = new Set((wranglerJson(listed.stdout) as { name: string }[]).map((s) => s.name));
  const key = deploymentKey(c.answers);
  const localFile = join(c.deps.appDir, OPERATOR_ENV);
  const operator = operatorEnvFor(c);
  const local = parseEnvFile(operator.text);
  const pendingRel = pendingFile(c.answers);
  const pending = parseEnvFile(readIf(c.deps, pendingRel));
  const put: Record<string, string> = {};
  const toLocal: Record<string, string> = {};
  for (const g of GENERATED) {
    if (g.when && !g.when(c.answers)) continue;
    if (have.has(g.name)) {
      // Sent by an earlier run that stopped before it copied the value: the copy catches up.
      const sent = pending.get(g.name);
      if (g.local && sent && local.get(g.local) !== sent) toLocal[g.local] = sent;
      continue;
    }
    // Only a value this same deployment's earlier run made and did not get to send is sent again, so the copy and the Worker agree.
    // Never a value from app/.triage.env: that may be another deployment's token.
    const value = pending.get(g.name) || c.deps.random(g.bytes);
    put[g.name] = value;
    if (g.local) toLocal[g.local] = value;
  }
  if (local.get(DEPLOYMENT_MARK) !== key) toLocal[DEPLOYMENT_MARK] = key;
  if (!have.has("RESEND_API_KEY")) {
    if (resendKey) put.RESEND_API_KEY = resendKey;
    else c.deps.io.log("  RESEND_API_KEY: not set. Sign-in cannot send codes until it is: run `npm run setup` again and type it when asked (with --yes, put RESEND_API_KEY in the environment).");
  }
  // The assistant's image key lives in its own environment only, never in the Worker (docs/hosting/self-hosting.md, optional extras).
  for (const k of ["GEMINI_API_KEY", "OPENAI_API_KEY"]) {
    const v = c.deps.env[k]?.trim();
    if (v && local.get(k) !== v) toLocal[k] = v;
  }
  if (toLocal.OPENAI_API_KEY && !toLocal.GEMINI_API_KEY) toLocal.IMAGE_PROVIDER = "openai";
  if (local.get("PORTAL_URL") !== `https://${c.answers.portalHost}`) toLocal.PORTAL_URL = `https://${c.answers.portalHost}`;

  const setting = Object.keys(put);
  const generated = Object.fromEntries(Object.entries(put).filter(([k]) => GENERATED.some((g) => g.name === k)));
  // Kept before they are sent: a run that stops after this sends the same values next time, to this deployment only.
  if (Object.keys(generated).length) writePrivate(c.deps, pendingRel, upsertEnvFile(readIf(c.deps, pendingRel), generated));
  if (setting.length) {
    const r = cf(c, ["secret", "bulk"], { input: JSON.stringify(put) });
    if (r.status !== 0) throw new SetupError(`Setting the secrets failed: ${scrub(`${r.stderr}\n${r.stdout}`, Object.values(put)).trim().slice(0, 400)}`);
  }
  if (Object.keys(toLocal).length || operator.switched) {
    mustBeIgnored(c.deps, OPERATOR_ENV);
    writeFileSync(localFile, upsertEnvFile(operator.text, toLocal), { mode: 0o600 });
    chmodSync(localFile, 0o600);
  }
  if (existsSync(join(c.deps.appDir, pendingRel))) rmSync(join(c.deps.appDir, pendingRel));
  if (operator.switched) {
    if (existsSync(join(c.deps.appDir, setAsideFile(key)))) rmSync(join(c.deps.appDir, setAsideFile(key)));
    c.deps.io.log(`  app/${OPERATOR_ENV} held another deployment's tokens (${operator.switched}): they are kept in app/${setAsideFile(operator.switched)} and come back when setup runs for it again`);
  }
  if (!setting.length) {
    c.deps.io.log("  secrets: all set already");
    return have;
  }
  c.deps.io.log(`  secrets: set ${setting.join(", ")}${have.size ? `; already there: ${[...have].sort().join(", ")}` : ""}`);
  const copied = Object.keys(toLocal).filter((k) => GENERATED.some((g) => g.local === k));
  if (copied.length) c.deps.io.log(`  your copy of ${copied.join(", ")} is in app/${OPERATOR_ENV} (git-ignored, readable by you only); keep it in a password manager too`);
  return have;
}

/** What the owner step's done-mark names: the database it wrote to and the address, so a new prefix or a recreated database makes the owner again. */
export const ownerMark = (c: Ctx) => `${c.state.d1Id ?? "no-database"}:${c.answers.ownerEmail}`;

export function stepOwner(c: Ctx): void {
  if (c.state.ownerDone === ownerMark(c)) {
    c.deps.io.log(`  owner: ${c.answers.ownerEmail} done earlier`);
    return;
  }
  const env = { ...c.childEnv, WRANGLER_CONFIG: c.configFile };
  const r = c.deps.run(npm(), ["run", "accounts", "--", "owner", c.answers.ownerEmail, "--name", c.answers.ownerName, "--remote"], { env, interactive: true });
  if (r.status !== 0) throw new SetupError("Making the first owner failed: read the message above, then run setup again.");
  c.state.ownerDone = ownerMark(c);
  saveState(c);
}

const ASSISTANT_STEP: Record<Assistant, (a: Answers) => string> = {
  claude: () => "The Claude Code routine: put AGENT_TOKEN and PORTAL_URL from app/.triage.env in the routine's environment (docs/development/routine-prompt.md).",
  chatgpt: (a) =>
    `ChatGPT: in its scheduled task's environment, set ASSISTANT=chatgpt and PORTAL_URL (from app/.triage.env), and add AGENT_TOKEN as an HTTP secret allowed for ${a.portalHost} only. Never paste the token in a chat (docs/development/routine-prompt.md, "On ChatGPT"). Nothing wakes it: it runs on its own schedule. Running the trip skills there is still being shown.`,
  gemini: () => "Gemini: untried. AGENT_TOKEN and PORTAL_URL are in app/.triage.env. Nothing wakes it: it would run on its own schedule.",
};

/** The secrets that let an assistant in: its token, and what wakes Claude. Setup never deletes one by itself. */
const ASSISTANT_SECRETS = ["AGENT_TOKEN", "ROUTINE_FIRE_URL", "ROUTINE_FIRE_TOKEN"];

/** `value` as one word of a POSIX shell command. */
const shellWord = (value: string): string => (/^[A-Za-z0-9_./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`);

/** What to say when no assistant was chosen but the Worker still holds an earlier one's secrets. */
function leftoverSteps(a: Answers, secrets: ReadonlySet<string>, configFile: string, assumed: boolean): string[] {
  // The account is named as setup's own commands name it (childEnv).
  const account = a.accountId ? `CLOUDFLARE_ACCOUNT_ID=${shellWord(a.accountId)} ` : "";
  const left = a.assistant === "no" ? ASSISTANT_SECRETS.filter((n) => secrets.has(n)) : [];
  if (!left.length) return [];
  if (assumed) return ["Setup was never told which assistant you run, and the Worker holds an assistant's secrets, so it was left as it is: Claude, if you set that up by hand. Say which with `npm run setup -- --assistant claude`, or turn it off with `--assistant no`."];
  return [
    "You chose no assistant, so nothing wakes one. The Worker keeps the secrets of one set up earlier, and with AGENT_TOKEN it can still work on your trips. To stop that, run from app/:",
    ...left.map((n) => `  ${account}npx wrangler secret delete ${n} --config ${shellWord(configFile)}`),
  ];
}

export function nextSteps(a: Answers, workerName: string, secrets: ReadonlySet<string>, configFile: string, assistantAssumed = false): string[] {
  const mailDomain = (a.signInFrom.match(/<([^>]+)>\s*$/)?.[1] ?? a.signInFrom).split("@")[1];
  return [
    "",
    "Done. What setup cannot do for you (skip what you have done already):",
    `  1. Attach the portal's address. Cloudflare dashboard: Workers & Pages, ${workerName}, Settings, Domains & Routes, Add, Custom domain: ${a.portalHost}`,
    `     (the domain it is under must be on this Cloudflare account). Each trip's address is attached the same way when the trip is made (docs/hosting/trip-addresses.md).`,
    `  2. In Resend, add and verify the sending domain ${mailDomain}: "Sign in to Cloudflare" there adds the DNS records for you, or add them by hand. Wait for "verified".`,
    `  3. Check it: https://${a.portalHost}/api/health answers once the address is attached. A certificate or "unsupported protocol" error in the first minutes is Cloudflare still issuing the certificate: wait and reload.`,
    `  4. Sign in at https://${a.portalHost} as ${a.ownerEmail} with the emailed code, and make your first trip there (New trip).`,
    ...(a.assistant === "no" ? [] : [`  5. ${ASSISTANT_STEP[a.assistant](a)}`]),
    ...leftoverSteps(a, secrets, configFile, assistantAssumed),
    "Run `npm run setup` again at any time: it skips what is done. Optional extras (notifications, booking emails, the sign-in check): docs/hosting/self-hosting.md, \"Optional extras\".",
  ];
}

/**
 * One setup run at a time in a checkout; returns the release. Two runs share the configuration and the state files, so a second run for
 * another deployment could swap the configuration under the first, which would then migrate or send its secrets to the wrong Worker.
 * A lock left by a run that was stopped (its process is gone) is taken over.
 */
export function takeLock(appDir: string): () => void {
  const file = join(appDir, LOCK_FILE);
  mkdirSync(dirname(file), { recursive: true });
  const write = () => writeFileSync(file, `${process.pid}\n`, { flag: "wx" });
  const running = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "EPERM";
    }
  };
  try {
    write();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    const pid = Number(readFileSync(file, "utf8").trim());
    if (Number.isInteger(pid) && pid > 0 && running(pid))
      throw new SetupError(`Another setup is running in this folder (process ${pid}). Wait for it to finish. If none is, delete app/${LOCK_FILE} and run setup again.`);
    rmSync(file, { force: true });
    write();
  }
  return () => rmSync(file, { force: true });
}

export async function setup(argv: string[], deps: Deps): Promise<number> {
  const opts = parseArgs(argv);
  if (opts.help) {
    const src = readFileSync(fileURLToPath(import.meta.url), "utf8");
    deps.io.log(src.slice(src.indexOf("/**") + 3, src.indexOf("*/")).replace(/^ \* ?/gm, ""));
    return 0;
  }
  const configFile = relative(deps.appDir, resolve(deps.appDir, opts.wranglerConfig ?? (deps.env.WRANGLER_CONFIG?.trim() || "wrangler.deploy.jsonc")));
  if (basename(configFile) === "wrangler.jsonc" && dirname(configFile) === "." && !opts.allowTrackedConfig)
    throw new SetupError("wrangler.jsonc is the upstream maintainer's own deployment. Setup writes yours to wrangler.deploy.jsonc: leave --wrangler-config and WRANGLER_CONFIG unset, or name another git-ignored file.");
  if (configFile.startsWith("..")) throw new SetupError("--wrangler-config must be a file inside app/.");
  mustBeIgnored(deps, configFile, opts.allowTrackedConfig);
  mustBeIgnored(deps, STATE_FILE);
  const release = takeLock(deps.appDir);
  try {
    return await runSteps(opts, configFile, deps);
  } finally {
    release();
  }
}

async function runSteps(opts: Options, configFile: string, deps: Deps): Promise<number> {
  const file = opts.configFile ? readAnswersFile(readFileSync(resolve(deps.env.INIT_CWD ?? deps.appDir, opts.configFile), "utf8")) : {};

  deps.io.log("1. Node");
  stepNode(deps);
  deps.io.log("2. Cloudflare login");
  const accounts = await stepLogin(deps, opts);
  deps.io.log("3. Answers");
  const state = loadState(deps.appDir);
  const configPath = join(deps.appDir, configFile);
  const configured = existsSync(configPath) ? configAssistant(readFileSync(configPath, "utf8")) : undefined;
  const chosenNow = givenAssistant(deps, opts, file) !== undefined || (!opts.yes && deps.io.interactive && priorAssistant(state, configured) === undefined);
  const answers = await stepAnswers(deps, opts, state, file, accounts, configured);
  const assistantAssumed = answers.assistant === "no" && !chosenNow && existsSync(configPath) && configured?.trim().toLowerCase() !== NO_ASSISTANT;
  state.answers = answers;
  const childEnv: Record<string, string> = { WRANGLER_SEND_METRICS: "false", ...(answers.accountId ? { CLOUDFLARE_ACCOUNT_ID: answers.accountId } : {}) };
  const c: Ctx = { deps, opts, state, answers, configFile, childEnv, assistantAssumed };
  saveState(c);
  deps.io.log("4. Configuration");
  stepConfig(c);
  const resendKey = await stepResendKey(c);
  deps.io.log("5. Database and bucket");
  stepResources(c);
  deps.io.log("6. Migrations");
  stepMigrate(c);
  deps.io.log("7. Deploy");
  stepDeploy(c);
  deps.io.log("8. Secrets");
  const secrets = await stepSecrets(c, resendKey);
  deps.io.log("9. First owner");
  stepOwner(c);
  for (const line of nextSteps(answers, names(answers).workerName, secrets, configFile, assistantAssumed)) deps.io.log(line);
  return 0;
}

// ---- the real effects -------------------------------------------------------------------------------------------------------------

export const realRunner =
  (appDir: string): Runner =>
  (cmd, args, opts = {}) => {
    const r = spawnSync(cmd, args, {
      cwd: appDir,
      env: { ...process.env, ...opts.env },
      encoding: "utf8",
      input: opts.input,
      // Node's 1 MB would kill the migrations of a new database, whose output is about 2 MB (stepMigrate).
      maxBuffer: 64 * 1024 * 1024,
      stdio: opts.interactive ? "inherit" : [opts.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      shell: process.platform === "win32" && cmd.endsWith(".cmd"),
    });
    return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  };

/** Questions on the terminal; a secret's typing is not echoed. */
export function terminalIo(): Io {
  let muted = false;
  const out = new Writable({
    write(chunk, _enc, done) {
      if (!muted) process.stdout.write(chunk);
      done();
    },
  });
  return {
    interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    log: (line) => process.stdout.write(`${line}\n`),
    async ask(question, o = {}) {
      const rl = createInterface({ input: process.stdin, output: out, terminal: true });
      try {
        process.stdout.write(question);
        muted = Boolean(o.secret);
        const answer = await rl.question("");
        if (o.secret) process.stdout.write("\n");
        return answer;
      } finally {
        muted = false;
        rl.close();
      }
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const appDir = resolve(import.meta.dirname, "..");
  setup(process.argv.slice(2), { run: realRunner(appDir), io: terminalIo(), appDir, env: process.env, nodeVersion: process.version, random: (n) => randomBytes(n).toString("base64url") }).then(
    (code) => process.exit(code),
    (e) => {
      process.stderr.write(`\nSetup stopped: ${e instanceof Error ? e.message : String(e)}\n`);
      process.exit(e instanceof SetupError ? 1 : 2);
    },
  );
}
