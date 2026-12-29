/**
 * Checks on the trip skills (`.claude/skills/trip-*`, roadmap 5.2), beside the trip-neutral word list (scripts/trip-neutral.ts):
 *
 *   - no money amount with a currency ("$500", "NZ$", "300 EUR"): a threshold or a price belongs to the trip's profile or plan;
 *   - each file short: SKILL.md is read on every run, and the old triage skill grew to tens of kilobytes of one trip's history.
 *     The limit is per file, not per folder (decided 2026-12-09, issue 83): a run reads SKILL.md, then only the reference
 *     files its work needs, so a skill grows by adding a reference file, never by shortening sentences to fit a total;
 *   - each reference file is named in its SKILL.md (a run finds a file only through SKILL.md), and every pointer to a
 *     reference file, and to a section of it, leads somewhere;
 *   - each SKILL.md has front matter with its `name` (the folder's) and a `description`.
 *
 * `npm run trip-neutral` runs them with the word list; scripts/trip-skills.test.ts runs them in `npm test`.
 */
import fs from "node:fs";
import path from "node:path";

/** Where the trip skills live, relative to the repository root, and the prefix that sets them apart from the dev skills. */
export const SKILLS_DIR = ".claude/skills";
export const TRIP_PREFIX = "trip-";
/** Largest file in a trip skill, in bytes: SKILL.md, and each reference file. A folder's total is reported, never refused. */
export const FILE_LIMIT = 10_000;
/** The folder a skill's reference files live in, as SKILL.md and other skills name them (`references/<name>.md`). */
export const REFERENCES_DIR = "references";

export type SkillProblem = { file: string; line?: number; rule: "money" | "size" | "front-matter" | "reference"; text: string; fix: string };

const CODES = "USD|EUR|GBP|NZD|AUD|CAD|CNY|RMB|JPY|CHF|HKD|SGD|THB|MXN|INR|KRW|VND|IDR|MYR|ZAR|BRL|SEK|NOK|DKK";
/** A money amount with a currency, in any of the usual forms. */
export const MONEY: RegExp[] = [
  /[$€£¥₩₹]\s?\d/u, // $500, € 30
  /(?<![\p{L}\p{N}_])[A-Z]{1,3}[$¥](?![{\w])/u, // NZ$, A$, US$, CN¥ (capitals only, so not a shell ${VAR} or a regex)
  new RegExp(`\\d[\\d,.]*\\s?(?:${CODES}|dollars?|euros?|pounds?|yuan|yen|bucks)(?![\\p{L}\\p{N}_])`, "iu"), // 300 EUR, 50 dollars
  new RegExp(`(?<![\\p{L}\\p{N}_])(?:${CODES})\\s?\\d`, "u"), // EUR 300
];
const moneyIn = (line: string) => MONEY.map((re) => line.match(re)?.[0]).find(Boolean);

const MONEY_FIX =
  "A trip skill names no amount of money: read the threshold for a big change from the trip's profile (`npm run agent -- context`, profile), a price from the plan, and write the rule in words (\"over the profile's money threshold\").";
const SIZE_FIX = `Do not shorten sentences to fit: split the file. Move one kind of work to its own reference file (\`${REFERENCES_DIR}/<kind>.md\` in the skill's folder, each file at most ${FILE_LIMIT} bytes) and name it in SKILL.md beside the step that needs it, saying when to read it. Anything about one trip goes to that trip's profile or plan. See docs/development/trip-skills.md.`;
const REFERENCE_FIX = `A run finds a reference file only through SKILL.md. Name each one there by its path (\`${REFERENCES_DIR}/<name>.md\`) beside the step that needs it; write a pointer from another skill as \`trip-<skill>\` → \`${REFERENCES_DIR}/<name>.md\`, "<section>"; and when a file or a section is moved or renamed, update every pointer to it. See docs/development/trip-skills.md.`;

/** A pointer to a reference file: an optional skill before it (\`trip-x\` → or a path ending trip-x/), the file, an optional "Section" after it. */
const POINTER = new RegExp(`(?:\`(${TRIP_PREFIX}[a-z-]+)\`\\s*→\\s*\`?|(${TRIP_PREFIX}[a-z-]+)/|(?<![\\w/-]))(${REFERENCES_DIR}/[\\w.-]+\\.md|reference\\.md)\`?(?:,\\s*((?:"[^"\\n]+"(?:\\s*(?:,|and)\\s*)?)+))?`, "g");
const headingsOf = (text: string) => new Set([...text.matchAll(/^#{1,6}\s+(.+?)\s*$/gm)].map((m) => m[1]));

/** The trip skills' folders (names), and every file in them plus the README beside them, relative to `root`. */
export function tripSkillFiles(root: string): { skills: string[]; files: string[] } {
  const dir = path.join(root, SKILLS_DIR);
  if (!fs.existsSync(dir)) return { skills: [], files: [] };
  const entries = fs.readdirSync(dir).sort().filter((e) => e.startsWith(TRIP_PREFIX));
  const skills = entries.filter((e) => fs.statSync(path.join(dir, e)).isDirectory());
  const files: string[] = [];
  for (const e of entries) {
    const abs = path.join(dir, e);
    if (fs.statSync(abs).isFile()) files.push(`${SKILLS_DIR}/${e}`);
    else for (const f of fs.readdirSync(abs, { recursive: true }).map(String).sort()) if (fs.statSync(path.join(abs, f)).isFile()) files.push(`${SKILLS_DIR}/${e}/${f}`);
  }
  return { skills, files };
}

/** Every problem in the trip skills under `root`. */
export function checkTripSkills(root: string): SkillProblem[] {
  const { skills, files } = tripSkillFiles(root);
  const out: SkillProblem[] = [];
  for (const file of files) {
    const text = fs.readFileSync(path.join(root, file), "utf8");
    const bytes = Buffer.byteLength(text);
    if (bytes > FILE_LIMIT) out.push({ file, rule: "size", text: `${bytes} bytes (limit ${FILE_LIMIT})`, fix: SIZE_FIX });
    text.split("\n").forEach((line, i) => {
      const m = moneyIn(line);
      if (m) out.push({ file, line: i + 1, rule: "money", text: `"${m}" in: ${line.trim().slice(0, 120)}`, fix: MONEY_FIX });
    });
  }
  const has = (f: string) => files.includes(f);
  const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8");
  // Every pointer to a reference file leads to a file, and to a section when it names one.
  for (const file of files) {
    const own = file.slice(SKILLS_DIR.length + 1).split("/").length > 1 ? file.slice(SKILLS_DIR.length + 1).split("/")[0] : undefined;
    read(file).split("\n").forEach((line, i) => {
      for (const m of line.matchAll(POINTER)) {
        const skill = m[1] ?? m[2] ?? own;
        const at = { file, line: i + 1, rule: "reference" as const, fix: REFERENCE_FIX };
        if (!skill) { out.push({ ...at, text: `"${m[3]}" names no skill: write \`trip-<skill>\` → \`${m[3]}\`` }); continue; }
        const target = `${SKILLS_DIR}/${skill}/${m[3]}`;
        if (!has(target)) { out.push({ ...at, text: `points to ${target}, which does not exist` }); continue; }
        const headings = headingsOf(read(target));
        for (const q of m[4]?.matchAll(/"([^"]+)"/g) ?? []) if (!headings.has(q[1])) out.push({ ...at, text: `points to the section "${q[1]}" of ${target}, which has no such heading` });
      }
    });
  }
  for (const skill of skills) {
    const dir = `${SKILLS_DIR}/${skill}/`;
    const entry = has(`${dir}SKILL.md`) ? read(`${dir}SKILL.md`) : "";
    // A run reads SKILL.md and nothing else until SKILL.md sends it somewhere.
    for (const f of files.filter((x) => x.startsWith(dir) && x !== `${dir}SKILL.md`)) {
      const rel = f.slice(dir.length);
      if (!rel.startsWith(`${REFERENCES_DIR}/`) || !rel.endsWith(".md") || rel.split("/").length !== 2) out.push({ file: f, rule: "reference", text: `a skill holds SKILL.md and ${REFERENCES_DIR}/<name>.md files only`, fix: REFERENCE_FIX });
      else if (!entry.includes(rel)) out.push({ file: f, rule: "reference", text: `SKILL.md never names ${rel}, so no run reads it`, fix: REFERENCE_FIX });
    }
    const main = `${SKILLS_DIR}/${skill}/SKILL.md`;
    const head = fs.existsSync(path.join(root, main)) ? fs.readFileSync(path.join(root, main), "utf8").match(/^---\n([\s\S]*?)\n---/)?.[1] : undefined;
    const name = head?.match(/^name:\s*(.+)$/m)?.[1].trim();
    const description = head?.match(/^description:\s*(.+)$/m)?.[1].trim();
    if (name !== skill || !description)
      out.push({ file: main, rule: "front-matter", text: head === undefined ? "no SKILL.md with front matter" : `name: ${name ?? "(none)"}, description: ${description ? "yes" : "(none)"}`, fix: `Start SKILL.md with front matter: \`name: ${skill}\` (the folder's name) and a one-line \`description\` saying when to use it.` });
  }
  return out;
}

/** Each skill's size in bytes: its SKILL.md (read on every run) and all its files. For the report; no total is refused. */
export function tripSkillSizes(root: string): { skill: string; entry: number; total: number; files: number }[] {
  const { skills, files } = tripSkillFiles(root);
  const size = (f: string) => fs.statSync(path.join(root, f)).size;
  return skills.map((skill) => {
    const mine = files.filter((f) => f.startsWith(`${SKILLS_DIR}/${skill}/`));
    const main = `${SKILLS_DIR}/${skill}/SKILL.md`;
    return { skill, entry: mine.includes(main) ? size(main) : 0, total: mine.reduce((n, f) => n + size(f), 0), files: mine.length };
  });
}

/** The report a failing run prints: each problem, then each rule's fix once. */
export function formatSkillProblems(problems: SkillProblem[]): string {
  const lines = problems.map((p) => `${p.file}${p.line ? `:${p.line}` : ""}  [${p.rule}]  ${p.text}`);
  const fixes = [...new Map(problems.map((p) => [p.rule, p.fix])).entries()].map(([r, f]) => `  [${r}] ${f}`);
  return `${lines.join("\n")}\n\n${problems.length} problem(s) in the trip skills. How to fix:\n${fixes.join("\n")}`;
}
