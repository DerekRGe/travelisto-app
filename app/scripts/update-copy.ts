/**
 * `npm run update-copy [-- --dry-run]` (roadmap O.23): bring a private deploy copy up to the public repository's `main`, and push it,
 * which deploys it. Run it in a clone of the copy, where `origin` is the private copy and `upstream` the public repository
 * (docs/hosting/deploy-pipeline.md section 7).
 *
 * It only ever moves `main` forward: a commit that is in the copy and not in the public repository stops it, because the copy has no
 * changes of its own. It pushes to `origin` only. `--dry-run` fetches and lists what would arrive, and changes nothing else.
 *
 * Every command goes through one injectable runner, as in release.ts.
 */
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/** Runs git and returns its output; throws when git exits with an error. */
export type Git = (args: string[]) => string;

const defaultGit: Git = (args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

/** `owner/name` in lower case for a GitHub address in any of its forms; any other address as it is, less a trailing `.git`. */
export function repoKey(url: string): string {
  const plain = url.trim().replace(/\/+$/, "").replace(/\.git$/i, "");
  return (/github\.com(?::\d+(?=\/))?[/:]+(.+)$/i.exec(plain)?.[1] ?? plain).toLowerCase();
}

export type Outcome = "up-to-date" | "listed" | "pushed";

export function updateCopy(opts: { dryRun: boolean; git?: Git; log?: (s: string) => void }): Outcome {
  const git = opts.git ?? defaultGit;
  const log = opts.log ?? ((s) => console.log(s));
  const lines = (args: string[]) => git(args).split("\n").filter(Boolean);
  // What `to` lacks of `from`: empty when moving from `from` to `to` is a fast-forward.
  const missing = (from: string, to: string) => lines(["log", "--format=%h %s", `${to}..${from}`]);

  const remotes = lines(["remote"]);
  for (const [name, what] of [["origin", "the private copy"], ["upstream", "the public repository"]]) {
    if (!remotes.includes(name)) throw new Error(`There is no remote "${name}" (${what}). This command runs in a clone of a deploy copy: docs/hosting/deploy-pipeline.md section 7.`);
  }
  // Where a push really goes: a remote can have a push address of its own.
  const pushesTo = lines(["remote", "get-url", "--push", "--all", "origin"]).map(repoKey);
  if (pushesTo.includes(repoKey(git(["remote", "get-url", "upstream"])))) throw new Error("origin and upstream are the same repository, so this is not a deploy copy. Nothing was changed.");
  const branch = git(["branch", "--show-current"]).trim();
  if (branch !== "main") throw new Error(`This checkout is on ${branch || "no branch"}, not main. Run "git switch main" first.`);
  if (git(["status", "--porcelain"]).trim()) throw new Error("The working tree has changes. A deploy copy holds none of its own: make the change in the public repository.");

  git(["fetch", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main"]);
  git(["fetch", "--no-tags", "upstream", "+refs/heads/main:refs/remotes/upstream/main"]);
  // One commit from here on: what is checked and listed is what is merged and pushed, whatever else moves meanwhile.
  const tip = git(["rev-parse", "refs/remotes/upstream/main"]).trim();
  for (const [ref, name] of [["origin/main", "The copy's main on GitHub"], ["main", "This checkout's main"]]) {
    const own = missing(ref, tip);
    if (own.length) throw new Error(`Not a fast-forward. ${name} has ${own.length} commit(s) the public repository does not:\n  ${own.join("\n  ")}\nNothing was changed. Make the change in the public repository, or remove it here, then run this again.`);
  }

  const arriving = missing(tip, "origin/main");
  if (!arriving.length) {
    log("The copy is up to date: nothing to deploy.");
    return "up-to-date";
  }
  const migrations = lines(["diff", "--name-only", "--diff-filter=A", "origin/main", tip, "--", ":/app/migrations"]);
  log(`${arriving.length} commit(s) arrive:\n  ${arriving.join("\n  ")}`);
  log(migrations.length ? `Migrations the deploy applies:\n  ${migrations.join("\n  ")}` : "No new migrations.");
  // What this checkout has to do for itself after the update: a running controller keeps the code it started with. Compared with this
  // checkout's own main too, which can be behind origin (another clone pushed) or already ahead of it (a push that failed).
  const changed = (...paths: string[]) => ["main", "origin/main"].some((from) => lines(["diff", "--name-only", from, tip, "--", ...paths.map((p) => `:/${p}`)]).length > 0);
  if (changed("app/package-lock.json")) log("Packages changed: run npm ci here afterwards.");
  if (changed("ci", "app/scripts/ci-local.ts", "app/scripts/ci-install.ts", "app/scripts/heavy-lane.ts")) log("The local runner's own code changed: restart its controllers once the deploy is done (docs/hosting/runners.md).");
  if (opts.dryRun) {
    log("Dry run: nothing was moved or pushed.");
    return "listed";
  }
  git(["merge", "--ff-only", tip]);
  git(["push", "origin", `${tip}:refs/heads/main`]);
  log("Pushed. The deploy runs in the copy's Actions (none starts when only docs, .claude/ or app/e2e/ changed): gh run list --workflow deploy.yml --limit 1");
  return "pushed";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const unknown = args.filter((a) => a !== "--dry-run");
  try {
    if (unknown.length) throw new Error(`usage: npm run update-copy [-- --dry-run]   (unknown: ${unknown.join(" ")})`);
    updateCopy({ dryRun: args.includes("--dry-run") });
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
