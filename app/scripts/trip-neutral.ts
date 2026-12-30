/**
 * The trip-neutral check (AGENTS.md rule 3): nothing about one trip is written into the engine.
 *
 *   npx tsx scripts/trip-neutral.ts           list every hit as file:line, exit 1 if there is any
 *   npx tsx scripts/trip-neutral.ts --report  the same, but always exit 0 (a baseline count)
 *
 * It scans the code, the interface text, the tests, the fixture trips, the workflows, every doc and what is tracked under .claude/ for
 * the words in scripts/trip-neutral.rules.ts and its git-ignored private file (people, places, storage keys and countries of real
 * trips: the repository is public, so the real words stay on the machine that runs the check). `npm test` runs it (scripts/trip-neutral.test.ts), so the check job fails on a hit. It also runs the trip skills' own
 * checks (scripts/trip-skills.ts: no money amounts, each file short, every reference file reachable).
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { checkTripSkills, FILE_LIMIT, formatSkillProblems, tripSkillFiles, tripSkillSizes } from "./trip-skills";
import {
  type Allow,
  ALLOW,
  DENY,
  type DenyRule,
  PRIVATE_RULES_FILE,
  PRIVATE_RULES_IN_USE,
  SCAN_ROOTS,
  SKIP_DIRS,
  SKIP_FILES,
  SKIP_TOP_LEVEL,
  TEXT_EXT,
} from "./trip-neutral.rules";

/** The repository root (`app/..`). */
export const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");

export type Hit = { file: string; line: number; rule: string; text: string; fix: string };

const escape = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "[ _-]?");

/**
 * One regular expression per rule: `words` match anywhere (so a name inside an identifier or encoded text is found),
 * `wholeWords` only as whole words, then the extra patterns.
 */
export function ruleRegex(rule: DenyRule): RegExp {
  const whole = (rule.wholeWords ?? []).map((w) => `(?<![\\p{L}\\p{N}_])${escape(w)}(?![\\p{L}\\p{N}_])`);
  const parts = [...rule.words.map(escape), ...whole, ...(rule.patterns ?? [])];
  // A rule with no words on this machine (its words are in the private file, which is not here) matches nothing.
  return new RegExp(parts.length ? parts.join("|") : "(?!)", rule.caseSensitive ? "gu" : "giu");
}

const underAny = (rel: string, list: string[]) => list.some((d) => rel === d || rel.startsWith(`${d}/`) || rel.split("/").includes(d));

function* walk(root: string, rel: string): Generator<string> {
  const abs = path.join(root, rel);
  if (!fs.existsSync(abs) || underAny(rel, SKIP_DIRS)) return;
  const st = fs.statSync(abs);
  if (st.isFile()) {
    yield rel;
    return;
  }
  for (const e of fs.readdirSync(abs).sort()) yield* walk(root, `${rel}/${e}`);
}

/** Every file the check reads, relative to `root`. */
export function scannedFiles(root: string = REPO_ROOT, privateFile: string | undefined = PRIVATE_RULES_IN_USE): string[] {
  const files: string[] = [];
  for (const r of SCAN_ROOTS) files.push(...walk(root, r));
  const appDir = path.join(root, "app");
  for (const e of fs.readdirSync(appDir).sort()) {
    // The Worker tests' copy of wrangler.jsonc (worker/test-harness.ts): it lives a moment, often while this scan runs.
    if (e.startsWith(".wrangler-test-")) continue;
    if (fs.statSync(path.join(appDir, e)).isFile() && !SKIP_TOP_LEVEL.includes(e)) files.push(`app/${e}`);
  }
  files.push(...tripSkillFiles(root).files);
  // The private file actually loaded names the words, so it is never scanned, wherever TRIP_NEUTRAL_PRIVATE put it.
  const loaded = privateFile && path.resolve(privateFile);
  return [...new Set(files)].filter((f) => TEXT_EXT.test(f) && !SKIP_FILES.includes(f) && path.resolve(root, f) !== loaded);
}

/** Whether a rule reads this file at all: its folders (all when it names none), less the paths it leaves alone. */
export const ruleApplies = (rule: DenyRule, file: string) =>
  (!rule.onlyUnder || rule.onlyUnder.some((d) => file.startsWith(d))) && !(rule.exceptPaths && new RegExp(rule.exceptPaths).test(file));

const allowed = (allow: Allow[], file: string, matched: string) =>
  allow.some((a) => (a.file === file || (a.file.endsWith("/") && file.startsWith(a.file))) && a.match.toLowerCase() === matched.toLowerCase());

/** Scan `files` (relative to `root`) and return every hit that is not allowed. */
export function scan(root: string = REPO_ROOT, files: string[] = scannedFiles(root), rules: DenyRule[] = DENY, allow: Allow[] = ALLOW): Hit[] {
  const compiled = rules.map((r) => ({ rule: r, re: ruleRegex(r) }));
  const hits: Hit[] = [];
  for (const file of files) {
    const lines = fs.readFileSync(path.join(root, file), "utf8").split("\n");
    lines.forEach((text, i) => {
      for (const { rule, re } of compiled) {
        if (!ruleApplies(rule, file)) continue;
        re.lastIndex = 0;
        for (const m of text.matchAll(re)) {
          if (allowed(allow, file, m[0])) continue;
          hits.push({ file, line: i + 1, rule: rule.id, text: text.trim().slice(0, 140), fix: rule.fix });
          break;
        }
      }
    });
  }
  return hits;
}

/** The report a failing run prints: each hit as file:line, then each rule's fix once. */
export function formatHits(hits: Hit[]): string {
  const out = hits.map((h) => `${h.file}:${h.line}  [${h.rule}]  ${h.text}`);
  const fixes = [...new Map(hits.map((h) => [h.rule, h.fix])).entries()].map(([id, fix]) => `  [${id}] ${fix}`);
  return `${out.join("\n")}\n\n${hits.length} trip-specific word(s) in the engine (AGENTS.md rule 3). How to fix:\n${fixes.join("\n")}\nA genuinely generic use may be allowed with a reason: for a word from the private rules file, in that file's "allow" list (never in a tracked file); for a generic rule, in BASE_ALLOW in scripts/trip-neutral.rules.ts.`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const hits = scan();
  const byRule = new Map<string, number>();
  for (const h of hits) byRule.set(h.rule, (byRule.get(h.rule) ?? 0) + 1);
  if (hits.length) console.log(formatHits(hits));
  console.log(`\ntrip-neutral: ${hits.length} hit(s) in ${new Set(hits.map((h) => h.file)).size} file(s) of ${scannedFiles().length} scanned ${JSON.stringify(Object.fromEntries(byRule))}`);
  console.log(
    PRIVATE_RULES_IN_USE
      ? `private rules: ${path.relative(process.cwd(), PRIVATE_RULES_IN_USE)}`
      : `private rules: none on this machine (${PRIVATE_RULES_FILE}), so real trips' names are not checked here`,
  );
  const skills = checkTripSkills(REPO_ROOT);
  if (skills.length) console.log(`\n${formatSkillProblems(skills)}`);
  console.log(`trip skills: ${skills.length} problem(s) in ${tripSkillFiles(REPO_ROOT).skills.length} skill(s)`);
  // Sizes, to watch a skill grow: SKILL.md is read on every run (limit per file), a folder's total is reported only.
  for (const s of tripSkillSizes(REPO_ROOT)) console.log(`  ${s.skill.padEnd(24)} SKILL.md ${String(s.entry).padStart(6)} B of ${FILE_LIMIT}   folder ${String(s.total).padStart(6)} B in ${s.files} file(s)`);
  if ((hits.length || skills.length) && !process.argv.includes("--report")) process.exit(1);
}
