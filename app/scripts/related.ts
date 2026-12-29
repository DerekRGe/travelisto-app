/**
 * `npm run e2e:related -- <files>`: the browser journeys related to the files you changed, then runs them (roadmap T.10).
 *
 *   npm run e2e:related -- src/pages/FoodPage.tsx      print the selection, then run it
 *   npm run e2e:related -- --list <files>              print the selection only (no browser)
 *   npm run e2e:related                                the files that differ from HEAD (staged, unstaged, untracked)
 *   npm run e2e:related -- --hook <files>              what the Stop hook prints (message only; see below)
 *
 * The selection (scripts/related-select.ts) is the specs that open a page a changed file draws, or, when a changed file is
 * drawn on every page or on most, the core journeys (`--grep @core`). A changed spec always runs. Journeys run through
 * `playwright test`, which waits its turn in the heavy lane by itself.
 *
 * "Were not run" (for the Stop hook): a run that passes writes node_modules/.cache/related-ran.json, each file it ran for with a
 * hash of the file's text as it was when the run started. `--hook` leaves out the files whose text is the same now, so it says nothing once the journeys were run for
 * the file as it is. It never starts a browser and reads only files, so it is quick.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildGraph, readApps, readSpecs } from "./related-graph";
import { formatSelection, type RelatedMap, type Selection, selectRelated } from "./related-select";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MAP = "e2e/related-map.json";
const MARKER = "node_modules/.cache/related-ran.json";

const hashOf = (file: string): string => (existsSync(path.join(root, file)) ? createHash("sha1").update(readFileSync(path.join(root, file))).digest("hex").slice(0, 12) : "gone");

/** A file as the selection names it: relative to app/, with no `app/` in front. */
export function appRelative(file: string): string {
  if (!path.isAbsolute(file) && file.startsWith("app/")) return file.slice(4); // as git lists it, from the repository root
  const abs = path.isAbsolute(file) ? file : path.resolve(file);
  const rel = path.relative(root, abs).split(path.sep).join("/");
  if (!rel.startsWith("..")) return rel;
  return file.replace(/^app\//, "");
}

function changedFiles(): string[] {
  const git = (args: string[]) => spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout.split("\n").filter(Boolean);
  const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: root, encoding: "utf8" }).stdout.trim();
  const all = [...git(["diff", "--name-only", "HEAD", "--", "."]), ...git(["ls-files", "--others", "--exclude-standard", "--", "."])];
  return [...new Set(all.map((f) => path.relative(root, path.join(top, f)).split(path.sep).join("/")))];
}

function readMarker(): Record<string, string> {
  try {
    return JSON.parse(readFileSync(path.join(root, MARKER), "utf8"));
  } catch {
    return {};
  }
}

let world: Omit<Parameters<typeof selectRelated>[0], "changed"> | undefined;
export function select(changed: string[]): Selection {
  if (!world) {
    const mapFile = path.join(root, MAP);
    const map: RelatedMap = existsSync(mapFile) ? JSON.parse(readFileSync(mapFile, "utf8")) : { generated: { command: "", at: "", commit: "", note: "no map" }, specs: {} };
    world = { map, graph: buildGraph(root), apps: readApps(root), specs: readSpecs(root) };
  }
  return selectRelated({ ...world, changed });
}

const commandFor = (files: string[]) => `npm run e2e:related -- ${files.join(" ")}`;

function main(argv: string[]): number {
  const flags = new Set(argv.filter((a) => a.startsWith("--")));
  const given = argv.filter((a) => !a.startsWith("--")).map(appRelative);
  const changed = given.length ? given : changedFiles();

  if (flags.has("--hook")) {
    const ran = readMarker();
    const pending = changed.filter((f) => ran[f] !== hashOf(f));
    if (!pending.length) return 0;
    const sel = select(pending);
    if (!sel.fallback.length && !sel.specs.length) return 0;
    const what = sel.fallback.length ? `the core journeys (${sel.core.length} specs; ${sel.fallback.length} changed file${sel.fallback.length === 1 ? "" : "s"} draw every page or most)` : `${sel.specs.length} journey${sel.specs.length === 1 ? "" : "s"} (${sel.specs.map((s) => s.replace(/^e2e\//, "")).join(" ")})`;
    // the command names only the files that select something
    const files = pending.filter((f) => {
      const one = select([f]);
      return one.fallback.length > 0 || one.specs.length > 0;
    });
    process.stderr.write(`stop-check: related browser journeys were not run: ${what}. From app/: ${commandFor(files)} (add --list to only print the choice; a hook never starts a browser)\n`);
    return 0;
  }

  const sel = select(changed);
  for (const line of formatSelection(sel, commandFor(changed))) console.log(line);
  if (flags.has("--list")) return 0;
  if (!sel.fallback.length && !sel.specs.length) return 0;

  // What the journeys are about to test: the files as they are now. A run builds the app when it starts, so a file edited while
  // it runs was not tested, and its hash then differs from the one recorded here.
  const tested = Object.fromEntries(changed.filter((f) => f.startsWith("src/") || f.startsWith("e2e/")).map((f) => [f, hashOf(f)]));
  let status = 0;
  const run = (args: string[]) => {
    const r = spawnSync("npx", ["playwright", "test", ...args], { cwd: root, stdio: "inherit" });
    if (r.status !== 0) status = r.status ?? 1;
  };
  if (sel.fallback.length) run(["--grep", "@core"]);
  // A spec chosen for a page runs whole, even when its @core tests also ran above.
  if (sel.specs.length) run(sel.specs);
  // The marker says which files' journeys passed. A run that failed (or never started) leaves it alone, so the Stop hook goes on
  // naming those journeys until they pass.
  if (status === 0) {
    mkdirSync(path.dirname(path.join(root, MARKER)), { recursive: true });
    writeFileSync(path.join(root, MARKER), `${JSON.stringify({ ...readMarker(), ...tested }, null, 2)}\n`);
  }
  return status;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
