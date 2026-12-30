/**
 * The deny-list and allow-list of the trip-neutral check (scripts/trip-neutral.ts), as data.
 *
 * AGENTS.md rule 3: nothing about one trip is written into the engine. The rules say what must not appear in the code, the
 * interface text, the tests or the fixture: the people, places, countries and storage keys of real trips. The repository is
 * public, so a list of real people and places in it would be the leak the check exists to stop (roadmap O.16). This file
 * holds only the rules, their fixes and generic patterns; the real words are in a git-ignored private file on the machine that
 * runs the check (PRIVATE_RULES_FILE, below), which adds to the rules by id. Without that file the rules still run, with
 * the words this file names.
 *
 * It also names every currency code (the "currency" rule, roadmap D.3): a trip's currencies are its data, so a real code in the
 * engine's code (app/src, app/worker; tests and JSON data aside) is a currency written into the engine.
 *
 * Adding a trip's names: put them in the private file, under a rule's id (or a new id), and run `npx tsx scripts/trip-neutral.ts`.
 * It lists every hit as file:line with the fix.
 */
import fs from "node:fs";
import path from "node:path";

export type DenyRule = {
  /** Short name shown in the report. */
  id: string;
  /** Words matched anywhere in a line, case-insensitively, inside identifiers and encoded text too ("zorbaFlimtown", "%3Aflimtown"). A space also matches a hyphen or underscore. */
  words: string[];
  /** Words short or common enough to sit inside other words ("china" in "machinable"): matched whole-word only. */
  wholeWords?: string[];
  /** Extra regular-expression sources, matched case-insensitively, for what a word list cannot say. */
  patterns?: string[];
  /** How to fix a hit. */
  fix: string;
  /** Match the words exactly as written (a currency code is upper case: "all" is a word, "ALL" a code). */
  caseSensitive?: boolean;
  /** Only files under these paths (relative to the repository root); every scanned file when left out. */
  onlyUnder?: string[];
  /** Files the rule leaves alone, as a regular-expression source matched against the path (tests, data). */
  exceptPaths?: string;
};

/**
 * Every ISO 4217 code the runtime knows, but SQL's ALL (the Albanian lek's code is also a keyword the Worker writes). A real code
 * in the engine's code is a currency written into the engine (roadmap D.3): a trip's currencies are its data.
 */
const CURRENCY_CODES = ((Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("currency") ?? []).filter((c) => /^[A-Z]{3}$/.test(c) && c !== "ALL");

/**
 * The rules as they are in git. The rules about real trips (person, country, place, home-city, other-trip) name no word here:
 * their words are in the private file. `one-trip-words` keeps phrases that fit no trip's interface text but name nobody.
 */
export const BASE_DENY: DenyRule[] = [
  {
    id: "person",
    words: [],
    fix: "Use the fixture's travelers (Alex, Blair, Casey: fixtureSettings().travelers), a role word (\"the trip owner\"), or the name read from trip data. A person's name never goes into the engine.",
  },
  {
    id: "country",
    words: [],
    fix: "Read the country, storage prefix or name from tripSettings() (country, storagePrefix, name). In a test use fixtureSettings() or a made-up name.",
  },
  {
    id: "place",
    words: [],
    fix: "A place belongs to one trip's plan data. Read it from the plan or tripSettings().weatherCities; in a test use the fixture's towns (Lisbon, Sintra, Porto).",
  },
  {
    id: "home-city",
    words: [],
    fix: "A traveler's home city belongs to one trip's plan data. A place's time zone is settings.cityZones; whether a leg is abroad comes from map.countryBounds. In a test use an invented place (Faraway).",
  },
  {
    id: "other-trip",
    words: [],
    fix: "Another real trip's fact. The script and map features are behind settings (localScript, map.app): test them with explicit settings and invented names.",
  },
  {
    id: "one-trip-words",
    words: ["flat white", "country bakeries", "family rooms", "family room"],
    fix: "The engine's interface text says what a page is for, for any trip (\"Places to eat, city by city\"); one trip's food, rooms or group belong in that trip's data. Reword the line so it fits every trip, in both languages.",
  },
  {
    id: "currency",
    words: [],
    wholeWords: CURRENCY_CODES,
    caseSensitive: true,
    onlyUnder: ["app/src/", "app/worker/"],
    // Tests, the tests' helpers and data (JSON, and src/shared/data/: the country-to-currency table) may name real currencies.
    exceptPaths: "\\.test\\.tsx?$|^app/src/test/|^app/src/shared/data/|\\.json$",
    fix: "A currency belongs to a trip (roadmap D.3): read the trip's from its settings (tripCurrencies(), money.localCurrency, money.target) or its data, and a currency's symbol or name from src/shared/currencies.ts. In a comment or an example, write a made-up code such as XAB. Only tests and data (JSON files, src/shared/data/) name real ones.",
  },
];

/**
 * What may still match, each with a reason. An entry allows the `match` text (case-insensitive) in files whose
 * path (relative to the repository root) is `file` exactly, or starts with it when `file` ends in "/".
 * Keep this short: every entry is a hole in the check.
 */
export type Allow = { file: string; match: string; reason: string };

export const BASE_ALLOW: Allow[] = [];

/**
 * The private rules file, git-ignored (.gitignore): `{ "rules": [{ "id", "words"?, "wholeWords"?, "patterns"? }], "allow"?: Allow[] }`.
 * A rule whose id is one of BASE_DENY's adds its words to that rule; a new id is a rule of its own. Read from, in order: the path in
 * TRIP_NEUTRAL_PRIVATE, this folder, and the same folder in the main checkout when this is a git worktree (a worktree has no
 * ignored files of its own).
 */
export const PRIVATE_RULES_FILE = "app/scripts/trip-neutral.private.json";

export type PrivateRules = { rules: Array<Pick<DenyRule, "id" | "wholeWords" | "patterns"> & { words?: string[] }>; allow?: Allow[] };

/** The main checkout's root when `root` is a git worktree (its `.git` is a file naming the worktree's folder), else undefined. */
export function mainCheckoutOf(root: string): string | undefined {
  const dotGit = path.join(root, ".git");
  if (!fs.existsSync(dotGit) || !fs.statSync(dotGit).isFile()) return undefined;
  const gitdir = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, "utf8"))?.[1]?.trim();
  if (!gitdir) return undefined;
  const worktreeGit = path.resolve(root, gitdir);
  const commondir = path.join(worktreeGit, "commondir");
  if (!fs.existsSync(commondir)) return undefined;
  const common = path.resolve(worktreeGit, fs.readFileSync(commondir, "utf8").trim());
  return path.basename(common) === ".git" ? path.dirname(common) : undefined;
}

/** Where the private rules are read from, or undefined when there are none on this machine. */
export function privateRulesPath(root: string = path.resolve(import.meta.dirname, "..", ".."), env: NodeJS.ProcessEnv = process.env): string | undefined {
  // An explicit override is authoritative: one that cannot be read fails, it never falls back to another file (a check that quietly used other words would mislead).
  const explicit = env.TRIP_NEUTRAL_PRIVATE;
  if (explicit) {
    if (!fs.existsSync(explicit) || !fs.statSync(explicit).isFile()) throw new Error(`TRIP_NEUTRAL_PRIVATE is set to ${explicit}, which is not a readable file. Fix the path or unset it to use ${PRIVATE_RULES_FILE}.`);
    return explicit;
  }
  const main = mainCheckoutOf(root);
  const candidates = [path.join(root, PRIVATE_RULES_FILE), main && path.join(main, PRIVATE_RULES_FILE)];
  return candidates.find((p): p is string => !!p && fs.existsSync(p));
}

/** Read and check a private rules file. A malformed one fails loudly: a check that silently lost its words would pass everything. */
export function readPrivateRules(file: string): PrivateRules {
  const data = JSON.parse(fs.readFileSync(file, "utf8")) as PrivateRules;
  const strings = (v: unknown) => v === undefined || (Array.isArray(v) && v.every((x) => typeof x === "string"));
  const ok =
    Array.isArray(data?.rules) &&
    data.rules.every((r) => typeof r?.id === "string" && strings(r.words) && strings(r.wholeWords) && strings(r.patterns)) &&
    (data.allow === undefined || (Array.isArray(data.allow) && data.allow.every((a) => typeof a?.file === "string" && typeof a.match === "string" && typeof a.reason === "string")));
  if (!ok) throw new Error(`${file}: expected { "rules": [{ "id": string, "words"?: string[], "wholeWords"?: string[], "patterns"?: string[] }], "allow"?: [{ "file", "match", "reason" }] }`);
  return data;
}

/** The base rules with the private ones added by id. */
export function withPrivateRules(base: DenyRule[], extra: PrivateRules | undefined): DenyRule[] {
  if (!extra) return base;
  const out: DenyRule[] = base.map((r) => ({ ...r, words: [...r.words], wholeWords: r.wholeWords && [...r.wholeWords], patterns: r.patterns && [...r.patterns] }));
  for (const p of extra.rules) {
    let rule = out.find((r) => r.id === p.id);
    if (!rule) {
      rule = { id: p.id, words: [], fix: "A real trip's word from the private rules file. Read it from the trip's data, or use the fixture's made-up names in a test." };
      out.push(rule);
    }
    rule.words.push(...(p.words ?? []));
    if (p.wholeWords?.length) rule.wholeWords = [...(rule.wholeWords ?? []), ...p.wholeWords];
    if (p.patterns?.length) rule.patterns = [...(rule.patterns ?? []), ...p.patterns];
  }
  return out;
}

const PRIVATE_PATH = privateRulesPath();
const PRIVATE = PRIVATE_PATH ? readPrivateRules(PRIVATE_PATH) : undefined;

/** Whether this machine's check has the private words (the report says so: without them it catches only the generic rules). */
export const PRIVATE_RULES_IN_USE = PRIVATE_PATH;

/** The rules the check runs: the base rules plus this machine's private words. */
export const DENY: DenyRule[] = withPrivateRules(BASE_DENY, PRIVATE);

/** The allowances: the base ones plus the private file's (an allowance for a private word belongs beside the word). */
export const ALLOW: Allow[] = [...BASE_ALLOW, ...(PRIVATE?.allow ?? [])];

/**
 * Files the scan skips. The deny-list itself must name the words, and so must its private file. The airport table (scripts/airports.ts)
 * is generated from a world dataset: it names every city with scheduled flights, the old trips' among them, and no trip chooses what is in it.
 */
export const SKIP_FILES = ["app/scripts/trip-neutral.rules.ts", PRIVATE_RULES_FILE, "app/scripts/deployment-neutral.rules.ts", "app/scripts/deployment-neutral.test.ts", "app/src/lib/airports.data.json"];

/** Folders that are never scanned: dependencies, builds and generated output. */
export const SKIP_DIRS = ["node_modules", "dist", ".wrangler", ".e2e", "coverage", "playwright-report", "test-results", ".git", "app/public/content"];

/** What is scanned: paths relative to the repository root. A folder is walked; a file is read. */
export const SCAN_ROOTS = ["app/src", "app/worker", "app/scripts", "app/e2e", "app/public", "app/index.html", "app/migrations", "fixtures", "test-review", ".github", "docs", "ci", ".claude/agents", ".claude/hooks", ".claude/skills", ".claude/settings.json", "README.md", "AGENTS.md", "CLAUDE.md", "CONTRIBUTING.md", "PRODUCT.md", "DESIGN.md"];
/** Plus the files directly inside app/ (configs, package.json, .dev.vars.example), except these. */
export const SKIP_TOP_LEVEL = ["package-lock.json"];

/** File extensions read as text. Anything else (images, fonts) is skipped. */
export const TEXT_EXT = /\.(ts|tsx|js|mjs|cjs|json|jsonc|md|csv|sql|yml|yaml|html|css|svg|sh|py|txt|example|nvmrc|gitignore)$/i;
