/**
 * `npm run release -- <x.y.z> [--dry-run] [--since <ref>]` (roadmap O.13): cut a release. docs/hosting/releases.md has the steps.
 *
 * A release is `app/package.json`'s version. Deploying it turns on every switch whose release is at or below the new
 * MAJOR.MINOR (src/shared/switches.ts), so cutting a release is bumping that version in a pull request. This script
 *
 *   1. finds the previous `v*` tag (none yet: the beginning of the history, or `--since <ref>`),
 *   2. lists the pull requests merged since (through `gh`), grouped Features / Fixes / Other by their label,
 *   3. lists the D1 migration files added since, and the switches this release turns on,
 *   4. writes the notes to app/.release/notes-v<x.y.z>.md and prints them.
 *
 * `--dry-run` stops there and changes nothing. Without it, it also bumps the version on a `release/v<x.y.z>` branch and opens
 * a pull request whose body is the notes (nothing is ever pushed to main). After that pull request merges:
 *
 *   npm run release -- --publish        (on main) tags the merge commit v<x.y.z> and creates the GitHub release from the
 *                                       merged pull request's body, its switch and migration lists worked out again for
 *                                       the previous tag to the merge commit. `--dry-run` prints what it would run.
 *
 * Every command goes through one injectable runner, so the tests never touch git or GitHub.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { releasedFor, SWITCHES, type SwitchDef } from "../src/shared/switches";

export type Run = (cmd: "git" | "gh", args: string[]) => string;
export type Pull = { number: number; title: string; labels: string[]; mergedAt: string };
export type Groups = { features: Pull[]; fixes: Pull[]; other: Pull[] };

/** git's hash of the empty tree: diffing against it lists every file, for a repository with no tag yet. */
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

export type Version = [number, number, number];

export function parseVersion(text: string): Version {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(text.trim());
  if (!m) throw new Error(`"${text}" is not a version like 1.2.0`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function compareVersions(a: Version, b: Version): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** The newest `v<MAJOR>.<MINOR>.<PATCH>` tag that is older than `than`; tags of any other shape are ignored. */
export function previousTag(tags: readonly string[], than: Version): string | null {
  let best: { tag: string; v: Version } | null = null;
  for (const tag of tags) {
    if (!/^v\d+\.\d+\.\d+$/.test(tag)) continue;
    const v = parseVersion(tag);
    if (compareVersions(v, than) >= 0) continue;
    if (!best || compareVersions(v, best.v) > 0) best = { tag, v };
  }
  return best?.tag ?? null;
}

/** Features and fixes by label (`feature`, `fix`); a pull request with both is a feature; the rest (or neither) is Other. Oldest first. */
export function groupPulls(pulls: readonly Pull[]): Groups {
  const out: Groups = { features: [], fixes: [], other: [] };
  for (const p of [...pulls].sort((a, b) => a.number - b.number)) {
    if (p.labels.includes("feature")) out.features.push(p);
    else if (p.labels.includes("fix")) out.fixes.push(p);
    else out.other.push(p);
  }
  return out;
}

/** The migration files in a list of added paths, by name, in the order they run. */
export function migrationNames(paths: readonly string[]): string[] {
  return paths
    .map((p) => /^(?:app\/)?migrations\/([^/]+\.sql)$/.exec(p)?.[1])
    .filter((n): n is string => !!n)
    .sort();
}

/**
 * The switches this release turns on: on at `version` and not on at `previous` (the release before it; null when there is
 * none), by the same rule as `switchOn` (`releasedFor`). A patch turns nothing on (1.2.0 to 1.2.1); a jump turns on every
 * minor it passes (1.1.0 to 1.3.0 includes the 1.2 switches).
 */
export function switchesTurnedOn(version: Version, switches: Record<string, SwitchDef>, previous: Version | null = null): { name: string; what: string }[] {
  const at = (v: Version) => v.join(".");
  return Object.entries(switches)
    .filter(([, s]) => releasedFor(s, at(version)) && !(previous && releasedFor(s, at(previous))))
    .map(([name, s]) => ({ name, what: s.what }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export type Notes = { version: string; previous: string | null; groups: Groups; migrations: string[]; switches: { name: string; what: string }[] };

const SWITCHES_TITLE = "Turned on in this release";
const MIGRATIONS_TITLE = "Migrations";
const section = (title: string, rows: string[], empty: string) => [`## ${title}`, "", ...(rows.length ? rows : [empty]), ""];
const switchesSection = (switches: Notes["switches"]) => section(SWITCHES_TITLE, switches.map((s) => `- \`${s.name}\`: ${s.what}`), "- No switch turns on in this release.");
const migrationsSection = (migrations: string[]) => section(MIGRATIONS_TITLE, migrations.map((m) => `- \`${m}\``), "- None. Nothing to run before deploying.");

export function renderNotes(n: Notes): string {
  const line = (p: Pull) => `- ${p.title} (#${p.number})`;
  return [
    `# v${n.version}`,
    "",
    n.previous ? `Changes since ${n.previous}.` : "Changes since the beginning.",
    "",
    ...switchesSection(n.switches),
    ...section("Features", n.groups.features.map(line), "- None."),
    ...section("Fixes", n.groups.fixes.map(line), "- None."),
    ...(n.groups.other.length ? section("Other", n.groups.other.map(line), "") : []),
    ...migrationsSection(n.migrations),
    "Updating a copy you host: check out this tag, apply the migrations above (`npm run db:migrate:remote` in `app/`), then deploy. docs/hosting/releases.md has the steps.",
    "",
  ].join("\n");
}

/**
 * `body` with its `## <title>` section (up to the next `## ` heading, or the next paragraph that is not a list line) replaced by
 * `lines`; added at the end when the heading is gone. The prose around it is kept as written.
 */
export function replaceSection(body: string, title: string, lines: string[]): string {
  const rows = body.split(/\r?\n/);
  const start = rows.findIndex((r) => r.trim() === `## ${title}`);
  const fresh = lines.at(-1) === "" ? lines.slice(0, -1) : lines;
  if (start < 0) return [...rows, ...(rows.at(-1) === "" ? [] : [""]), ...fresh, ""].join("\n");
  let end = start + 1;
  while (end < rows.length && !rows[end].startsWith("## ") && (rows[end].trim() === "" || rows[end].startsWith("- "))) end++;
  // Keep the blank line that separated the section from what follows.
  while (end > start + 1 && rows[end - 1].trim() === "") end--;
  return [...rows.slice(0, start), ...fresh, ...rows.slice(end)].join("\n");
}

/** The version a ref was: its name when it is a version tag, else `app/package.json` there; null when neither reads. */
function versionAt(ref: string | null, run: Run): Version | null {
  if (!ref) return null;
  if (/^v\d+\.\d+\.\d+$/.test(ref)) return parseVersion(ref);
  try {
    return parseVersion(JSON.parse(run("git", ["show", `${ref}:app/package.json`])).version as string);
  } catch {
    return null;
  }
}

/** From the repository's root (`:/`): this script runs in `app/`, where a plain `app/migrations` names nothing and git says so to nobody. */
export const MIGRATIONS_PATH = ":/app/migrations";

/** The migration files added between `from` (null: the beginning) and `to`. */
function addedMigrations(from: string | null, to: string, run: Run): string[] {
  return migrationNames(run("git", ["diff", "--name-only", "--diff-filter=A", from ?? EMPTY_TREE, to, "--", MIGRATIONS_PATH]).split("\n").filter(Boolean));
}

/** Gather everything the notes need, through `run`. `since` overrides the previous tag. */
export function gatherNotes(version: string, run: Run, switches: Record<string, SwitchDef> = SWITCHES, since?: string): { notes: Notes; text: string } {
  const v = parseVersion(version);
  const tags = run("git", ["tag", "--list", "v*"]).split("\n").filter(Boolean);
  if (tags.includes(`v${version}`)) throw new Error(`v${version} already exists`);
  const previous = since ?? previousTag(tags, v);
  const sinceDate = previous ? run("git", ["log", "-1", "--format=%cI", previous]).trim() : "";
  const merged = JSON.parse(run("gh", ["pr", "list", "--state", "merged", "--base", "main", "--limit", "500", "--json", "number,title,labels,mergedAt"]) || "[]") as { number: number; title: string; labels: { name: string }[]; mergedAt: string }[];
  const pulls: Pull[] = merged
    .map((p) => ({ number: p.number, title: p.title, labels: p.labels.map((l) => l.name), mergedAt: p.mergedAt }))
    .filter((p) => !sinceDate || Date.parse(p.mergedAt) > Date.parse(sinceDate))
    // The pull request that cuts a release is not a change in it.
    .filter((p) => !/^Release v\d/.test(p.title));
  const notes: Notes = { version, previous, groups: groupPulls(pulls), migrations: addedMigrations(previous, "HEAD", run), switches: switchesTurnedOn(v, switches, versionAt(previous, run)) };
  return { notes, text: renderNotes(notes) };
}

/** `"version": "0.9.0"` set to `version`, the rest of the file untouched. */
export function bumpPackageJson(json: string, version: string): string {
  if (!/^(\s*"version":\s*)"[^"]*"/m.test(json)) throw new Error("package.json has no version line");
  return json.replace(/^(\s*"version":\s*)"[^"]*"/m, `$1"${version}"`);
}

const here = dirname(fileURLToPath(import.meta.url));
const appDir = join(here, "..");
const defaultRun: Run = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

/** Cut the release: the notes, and unless `dryRun` the branch and the pull request. Returns the notes text. */
export function release(opts: { version: string; dryRun: boolean; since?: string; run?: Run; dir?: string; log?: (s: string) => void }): string {
  const { version, dryRun, since } = opts;
  const run = opts.run ?? defaultRun;
  const dir = opts.dir ?? appDir;
  const log = opts.log ?? ((s) => console.log(s));
  const current = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version as string;
  if (compareVersions(parseVersion(version), parseVersion(current)) < 0) throw new Error(`${version} is older than the current version ${current}`);
  const { text } = gatherNotes(version, run, SWITCHES, since);
  const notesDir = join(dir, ".release");
  mkdirSync(notesDir, { recursive: true });
  const notesFile = join(notesDir, `notes-v${version}.md`);
  writeFileSync(notesFile, text);
  log(text);
  log(`Notes written to ${notesFile}`);
  const was = current === version ? "the same version" : current;
  if (dryRun) {
    log(`Dry run: would set app/package.json version ${was} -> ${version} on branch release/v${version} and open a pull request "Release v${version}". Nothing changed.`);
    return text;
  }
  if (run("git", ["status", "--porcelain"]).trim()) throw new Error("the working tree has changes: commit or stash them first");
  run("git", ["switch", "-c", `release/v${version}`]);
  const pkgPath = join(dir, "package.json");
  writeFileSync(pkgPath, bumpPackageJson(readFileSync(pkgPath, "utf8"), version));
  run("git", ["add", pkgPath]);
  run("git", ["commit", "-m", `Release v${version}`]);
  run("git", ["push", "-u", "origin", `release/v${version}`]);
  // `fix`: the release pull request changes only the version, and the PR gate needs one of `fix` and `feature` (CONTRIBUTING.md).
  log(run("gh", ["pr", "create", "--base", "main", "--title", `Release v${version}`, "--label", "fix", "--body-file", notesFile]));
  log(`After it merges: npm run release -- --publish`);
  return text;
}

/**
 * After the release pull request has merged: tag its merge commit and create the GitHub release, with the pull request's body
 * (the notes) as the release notes. The body was drafted before the merge, and the tag range may differ (a migration merged
 * meanwhile, or a tag made since), so the "Turned on in this release" and "Migrations" sections are worked out again for the
 * previous tag to the merge commit and replace those in the body; everything else, edited prose included, is kept. The
 * switch list is this checkout's, so run it on `main` pulled to the merge. `run` is the injectable runner; with `dryRun`
 * nothing that writes is run.
 */
export function publish(opts: { dryRun: boolean; run?: Run; dir?: string; log?: (s: string) => void; switches?: Record<string, SwitchDef> }): string {
  const run = opts.run ?? defaultRun;
  const log = opts.log ?? ((s) => console.log(s));
  const version = JSON.parse(readFileSync(join(opts.dir ?? appDir, "package.json"), "utf8")).version as string;
  const v = parseVersion(version);
  const tag = `v${version}`;
  if (run("git", ["tag", "--list", tag]).trim()) throw new Error(`${tag} already exists`);
  const found = JSON.parse(run("gh", ["pr", "list", "--state", "merged", "--head", `release/${tag}`, "--json", "number,body,mergeCommit", "--limit", "1"]) || "[]") as { number: number; body: string; mergeCommit: { oid: string } | null }[];
  const pr = found[0];
  if (!pr?.mergeCommit) throw new Error(`no merged pull request from release/${tag}: run \`npm run release -- ${version}\` and merge its pull request first`);
  const previous = previousTag(run("git", ["tag", "--list", "v*"]).split("\n").filter(Boolean), v);
  const switches = switchesTurnedOn(v, opts.switches ?? SWITCHES, versionAt(previous, run));
  const migrations = addedMigrations(previous, pr.mergeCommit.oid, run);
  const notes = replaceSection(replaceSection(pr.body, SWITCHES_TITLE, switchesSection(switches)), MIGRATIONS_TITLE, migrationsSection(migrations));
  const args = ["release", "create", tag, "--target", pr.mergeCommit.oid, "--title", tag, "--notes", notes];
  log(`${opts.dryRun ? "Dry run: would create" : "Creating"} release ${tag} at ${pr.mergeCommit.oid} from pull request #${pr.number}, ${previous ?? "the beginning"} to the merge: ${switches.length} switch(es) turned on, ${migrations.length} migration(s)`);
  if (!opts.dryRun) log(run("gh", args));
  return tag;
}

function main(argv: string[]): number {
  const dryRun = argv.includes("--dry-run");
  const i = argv.indexOf("--since");
  const since = i >= 0 ? argv[i + 1] : undefined;
  try {
    if (argv.includes("--publish")) {
      publish({ dryRun });
      return 0;
    }
    const version = argv.find((a, n) => /^v?\d/.test(a) && argv[n - 1] !== "--since");
    if (!version) throw new Error("usage: npm run release -- <x.y.z> [--dry-run] [--since <ref>]   or   npm run release -- --publish");
    release({ version: version.replace(/^v/, ""), dryRun, since });
    return 0;
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main(process.argv.slice(2));
