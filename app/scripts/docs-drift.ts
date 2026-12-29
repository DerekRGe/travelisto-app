/**
 * The docs-drift check (roadmap O.20): the docs say what the code does, and a test fails when they stop.
 *
 *   npm run docs-drift     list every drift, exit 1 if there is any
 *
 * Six checks, each a pure function over file contents (so a test can plant a drift):
 *   1. every setting in `Env` (worker/env.ts) has a row in docs/hosting/configuration.md, and no row names a setting that is gone;
 *   2. every path in AGENTS.md's "Where things are" map exists;
 *   3. every `npm run <name>` in the docs is a script in app/package.json;
 *   4. every relative markdown link (and `#anchor`) resolves;
 *   5. every skill's SKILL.md starts with front matter whose `name` is its folder and that has a `description`;
 *   6. no tracked file outside the build record names the earlier per-trip apps or their folders (roadmap O.16d): they are the
 *      maintainer's own, and mean nothing to someone reading a public copy.
 * `npm test` runs it (scripts/docs-drift.test.ts), so the check job fails on drift.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";

export const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");

export type Drift = { check: string; file: string; line: number; what: string; fix: string };

/**
 * Files that record history or a third party's text, so they may name a script, a path or a link that no longer exists: finished
 * task text (moved unchanged), dated decisions, evidence manifests and the roadmap (its tasks name scripts they are about to add). Add a file here only when it is a record of the past, never to hide a live doc.
 */
export const HISTORY: RegExp[] = [
  /^docs\/roadmap-done\//,
  /^docs\/roadmap\.md$/,
  /^docs\/decisions\.md$/,
  /^docs\/evidence\//,
];

/** The markdown files that describe the project as it is now: the root docs, docs/, and .claude/ (skills, agents). */
export const isLiveDoc = (rel: string) =>
  rel.endsWith(".md") && !HISTORY.some((h) => h.test(rel)) && (!rel.includes("/") || rel.startsWith("docs/") || rel.startsWith(".claude/")) && !rel.startsWith(".claude/worktrees/");

const lineOf = (text: string, index: number) => text.slice(0, index).split("\n").length;

// ---- 1. configuration reference -----------------------------------------------------------------------------------------

/** The member names of `interface <name>` in a source text. */
function interfaceMembers(src: string, name: string): string[] {
  const start = src.search(new RegExp(`interface ${name}\\b`));
  if (start < 0) return [];
  const end = src.indexOf("\n}", start);
  const body = src.slice(start, end < 0 ? undefined : end);
  return [...body.matchAll(/^ {2}([A-Za-z_][A-Za-z0-9_]*)\??:/gm)].map((m) => m[1]);
}

/** The names of the members of `interface Env`, and of each interface it extends that is found in `inherited` (other sources). */
export function envSettings(envTs: string, inherited: string[] = []): string[] {
  const names = interfaceMembers(envTs, "Env");
  const parents = /interface Env extends ([\w, ]+)\{/.exec(envTs)?.[1].split(",").map((p) => p.trim()) ?? [];
  for (const p of parents) for (const src of inherited) names.push(...interfaceMembers(src, p));
  return names;
}

/** The names in the first cell of each table row of docs/hosting/configuration.md. */
export function configRows(configMd: string): string[] {
  return [...configMd.matchAll(/^\|\s*`([A-Za-z_][A-Za-z0-9_]*)`/gm)].map((m) => m[1]);
}

export function checkConfiguration(envTs: string, configMd: string, inherited: string[] = []): Drift[] {
  const settings = envSettings(envTs, inherited);
  const rows = configRows(configMd);
  const out: Drift[] = [];
  for (const s of settings) {
    if (!rows.includes(s))
      out.push({
        check: "configuration",
        file: "docs/hosting/configuration.md",
        line: 1,
        what: `the setting ${s} (app/worker/env.ts) has no row`,
        fix: `Add a row \`| \`${s}\` | kind | what it does | required or optional | default |\` to the table it belongs to in docs/hosting/configuration.md.`,
      });
  }
  for (const r of rows) {
    if (!settings.includes(r))
      out.push({
        check: "configuration",
        file: "docs/hosting/configuration.md",
        line: lineOf(configMd, configMd.indexOf(`\`${r}\``)),
        what: `the row ${r} is not a setting in Env (app/worker/env.ts)`,
        fix: `Delete the row, or rename it to the setting's current name in app/worker/env.ts.`,
      });
  }
  return out;
}

// ---- 2. AGENTS.md map ---------------------------------------------------------------------------------------------------

/** Paths named in the backticks of the table rows under "Where things are": anything with a `/` or a file extension. */
export function mapPaths(agentsMd: string): { path: string; line: number }[] {
  const start = agentsMd.indexOf("## Where things are");
  if (start < 0) return [];
  const next = agentsMd.indexOf("\n## ", start + 5);
  const section = agentsMd.slice(start, next < 0 ? undefined : next);
  const out: { path: string; line: number }[] = [];
  for (const m of section.matchAll(/`([^`\s]+)`/g)) {
    const p = m[1];
    if (/[<>*]/.test(p) || !/(\/|\.[a-z]{2,4}$)/.test(p)) continue; // a placeholder like phase-<id>, or not a path
    out.push({ path: p, line: lineOf(agentsMd, start + (m.index ?? 0)) });
  }
  return out;
}

export function checkMap(agentsMd: string, exists: (rel: string) => boolean): Drift[] {
  return mapPaths(agentsMd)
    .filter((p) => !exists(p.path))
    .map((p) => ({
      check: "agents-map",
      file: "AGENTS.md",
      line: p.line,
      what: `the map names ${p.path}, which does not exist`,
      fix: `Fix the path in AGENTS.md's "Where things are" table, or remove the row if the file is gone.`,
    }));
}

// ---- 3. npm run names ---------------------------------------------------------------------------------------------------

/** Each `npm run <name>` (also `-s`, `--silent`, `--prefix x`) in a text. A name with `<` is a placeholder and is skipped. */
export function npmRuns(text: string): { name: string; line: number }[] {
  const out: { name: string; line: number }[] = [];
  for (const m of text.matchAll(/npm run(?:\s+(?:-s|--silent|--if-present))*\s+([A-Za-z][A-Za-z0-9:_.-]*)/g)) out.push({ name: m[1], line: lineOf(text, m.index ?? 0) });
  return out;
}

export function checkNpmRuns(files: Record<string, string>, scripts: string[]): Drift[] {
  const out: Drift[] = [];
  for (const [file, text] of Object.entries(files)) {
    for (const r of npmRuns(text)) {
      if (!scripts.includes(r.name))
        out.push({
          check: "npm-run",
          file,
          line: r.line,
          what: `\`npm run ${r.name}\` is not a script in app/package.json`,
          fix: `Use the script's current name (see "scripts" in app/package.json), or add the script. If it is an old name kept on purpose, say so in a file listed in HISTORY (scripts/docs-drift.ts).`,
        });
    }
  }
  return out;
}

// ---- 4. links -----------------------------------------------------------------------------------------------------------

/** How GitHub makes an anchor from a heading. */
export const slug = (heading: string) =>
  heading
    .trim()
    .toLowerCase()
    .replace(/`/g, "")
    .replace(/[^\p{L}\p{N} _-]/gu, "")
    .replace(/ /g, "-");

export function headingSlugs(md: string): Set<string> {
  const slugs = new Set<string>();
  let fence = false;
  for (const l of md.split("\n")) {
    if (/^\s*```/.test(l)) fence = !fence;
    const m = !fence && /^#{1,6}\s+(.+?)\s*#*$/.exec(l);
    if (m) slugs.add(slug(m[1].replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")));
  }
  return slugs;
}

/** Inline markdown links `[text](target)` outside code fences and spans. */
export function mdLinks(md: string): { target: string; line: number }[] {
  const out: { target: string; line: number }[] = [];
  let fence = false;
  md.split("\n").forEach((raw, i) => {
    if (/^\s*```/.test(raw)) fence = !fence;
    if (fence) return;
    const l = raw.replace(/`[^`]*`/g, "");
    for (const m of l.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) out.push({ target: m[1], line: i + 1 });
  });
  return out;
}

export function checkLinks(files: Record<string, string>, exists: (rel: string) => boolean, read: (rel: string) => string | undefined): Drift[] {
  const out: Drift[] = [];
  for (const [file, text] of Object.entries(files)) {
    for (const { target, line } of mdLinks(text)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue; // http(s), mailto
      const [rawPath, anchor] = target.split("#");
      let decoded = rawPath;
      try {
        decoded = decodeURIComponent(rawPath);
      } catch {
        out.push({ check: "link", file, line, what: `the link ${target} is not a valid address (a % that is not an escape)`, fix: `Write a literal % as %25, or correct the path.` });
        continue;
      }
      const dest = rawPath ? path.posix.normalize(path.posix.join(path.posix.dirname(file), decoded)) : file;
      if (!exists(dest)) {
        out.push({ check: "link", file, line, what: `the link ${target} points to ${dest}, which does not exist`, fix: `Correct the path (it is relative to ${file}), or remove the link.` });
        continue;
      }
      if (anchor && dest.endsWith(".md")) {
        const md = dest === file ? text : read(dest);
        if (md !== undefined && !headingSlugs(md).has(anchor.toLowerCase()))
          out.push({ check: "link", file, line, what: `the link ${target} names a heading that ${dest} does not have`, fix: `Use the heading's current anchor (lower case, spaces as hyphens), or drop the #anchor.` });
      }
    }
  }
  return out;
}

// ---- 5. skill headers ---------------------------------------------------------------------------------------------------

/**
 * The front matter of a markdown file, parsed as YAML (gray-matter, the loader skill tools use): its keys, or null if the
 * file has none. Throws the parser's error when the block is not valid YAML, e.g. an unquoted `description: Use when: asked`.
 */
export function frontMatter(md: string): Record<string, unknown> | null {
  if (!/^---\r?\n/.test(md)) return null;
  return matter(md).data;
}

/** `skills`: folder name to SKILL.md text (undefined when the folder has none). */
export function checkSkillHeaders(skills: Record<string, string | undefined>): Drift[] {
  const out: Drift[] = [];
  for (const [dir, md] of Object.entries(skills)) {
    const file = `.claude/skills/${dir}/SKILL.md`;
    const bad = (what: string, fix: string) => out.push({ check: "skill-header", file, line: 1, what, fix });
    if (md === undefined) {
      bad(`the skill folder ${dir} has no SKILL.md`, `Add .claude/skills/${dir}/SKILL.md, or delete the folder.`);
      continue;
    }
    let fm: Record<string, unknown> | null;
    try {
      fm = frontMatter(md);
    } catch (e) {
      const reason = String((e as Error).message ?? e).split("\n")[0];
      bad(`the front matter is not valid YAML (${reason})`, `Quote a value that holds a colon followed by a space (description: "Use when: ..."), or write it without one, so the header parses as YAML.`);
      continue;
    }
    if (!fm) {
      bad("it has no front matter", `Start the file with a block between two --- lines holding "name: ${dir}" and "description: <one line saying when to use it>".`);
      continue;
    }
    const description = typeof fm.description === "string" ? fm.description : "";
    if (fm.name !== dir) bad(`name is "${String(fm.name ?? "")}", not the folder's "${dir}"`, `Set "name: ${dir}" in the front matter (or rename the folder to match).`);
    if (description.trim().length < 20) bad("description is missing or too short to say when to use the skill", `Add a one-line "description:" of at least a sentence saying what the skill does and when to use it.`);
  }
  return out;
}

// ---- running it over the repository ---------------------------------------------------------------------------------------

const read = (root: string, rel: string) => {
  try {
    return fs.readFileSync(path.join(root, rel), "utf8");
  } catch {
    return undefined;
  }
};

/** The earlier per-trip apps, by folder or by name ("the NZ app", "the China trip app", "the two trip apps"). Country names alone are fine. */
export const OLD_APPS = /nz-planning|china-planning|port-from-nz|\b(?:NZ|China)(?: trip)? (?:app|repo)s?\b|\b(?:two|older|old|existing) trip (?:apps|repos)\b/i;

/** Files where the old apps may be named: the build record (history), and this check and its test (which must spell the pattern). */
const OLD_APPS_ALLOWED = [/^docs\/roadmap-done\//, /^docs\/decisions\.md$/, /^app\/scripts\/docs-drift(?:\.test)?\.ts$/];

export function checkOldApps(files: Record<string, string>): Drift[] {
  const out: Drift[] = [];
  for (const [file, text] of Object.entries(files)) {
    if (OLD_APPS_ALLOWED.some((r) => r.test(file))) continue;
    text.split("\n").forEach((line, i) => {
      const m = OLD_APPS.exec(line);
      if (m)
        out.push({
          check: "old-apps",
          file,
          line: i + 1,
          what: `names the earlier per-trip apps ("${m[0]}")`,
          fix: "say what the thing does now; where history needs it, write \"the earlier per-trip apps\" (the maintainer's own notes go in CLAUDE.local.md)",
        });
    });
  }
  return out;
}

/** Tracked and untracked-but-not-ignored files, relative to `root`. */
function repoFiles(root: string): string[] {
  const out = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return out.split("\n").filter(Boolean);
}

const BINARY = /\.(png|jpe?g|webp|gif|ico|woff2?|ttf|pdf|mp4|zip|gz|sqlite|db)$/i;
const TEXT_MAX = 2_000_000;

/** Whether the old-apps check opens `rel`: a regular file (never a symlink, which could lead outside the tree), not binary, under the size cap. */
export function readableText(rel: string, stat: Pick<fs.Stats, "isFile" | "isSymbolicLink" | "size"> | undefined): boolean {
  if (!stat || stat.isSymbolicLink() || !stat.isFile() || stat.size > TEXT_MAX) return false;
  return !BINARY.test(rel) && !rel.startsWith(".claude/worktrees/");
}

/** Every text file of the repository, for the old-apps check: the size and type are checked before a file is opened. */
function textFiles(root: string, files: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of files) {
    let stat: fs.Stats | undefined;
    try {
      stat = fs.lstatSync(path.join(root, f));
    } catch {
      stat = undefined;
    }
    if (!readableText(f, stat)) continue;
    const text = read(root, f);
    if (text !== undefined && !text.includes("\u0000")) out[f] = text;
  }
  return out;
}

export function scanRepo(root: string = REPO_ROOT): Drift[] {
  const files = repoFiles(root).filter((f) => fs.existsSync(path.join(root, f)));
  const have = new Set(files);
  const exists = (rel: string) => have.has(rel) || (rel.length > 0 && fs.existsSync(path.join(root, rel)));
  const docs: Record<string, string> = {};
  for (const f of files.filter(isLiveDoc)) docs[f] = read(root, f) ?? "";

  const scripts = Object.keys((JSON.parse(read(root, "app/package.json") ?? "{}") as { scripts?: Record<string, string> }).scripts ?? {});
  const skillDirs = fs.readdirSync(path.join(root, ".claude/skills"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  const skills = Object.fromEntries(skillDirs.map((d) => [d, read(root, `.claude/skills/${d}/SKILL.md`)]));

  return [
    ...checkConfiguration(read(root, "app/worker/env.ts") ?? "", read(root, "docs/hosting/configuration.md") ?? "", [read(root, "app/worker/trip-db/remote-d1.ts") ?? ""]),
    ...checkMap(read(root, "AGENTS.md") ?? "", exists),
    ...checkNpmRuns(docs, scripts),
    ...checkLinks(docs, exists, (rel) => read(root, rel)),
    ...checkSkillHeaders(skills),
    ...checkOldApps(textFiles(root, files)),
  ];
}

export function formatDrift(drifts: Drift[]): string {
  return `${drifts.map((d) => `${d.file}:${d.line} [${d.check}] ${d.what}\n    fix: ${d.fix}`).join("\n")}\n\n${drifts.length} place${drifts.length === 1 ? "" : "s"} where the docs and the code disagree.`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const drifts = scanRepo();
  if (drifts.length) {
    process.stderr.write(`${formatDrift(drifts)}\n`);
    process.exit(1);
  }
  process.stdout.write("docs-drift: no drift\n");
}
