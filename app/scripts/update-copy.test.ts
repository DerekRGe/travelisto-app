/** The deploy copy's update command, against real git repositories in a temporary folder: a public one, a private copy and a clone of it. */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { repoKey, updateCopy } from "./update-copy";

let dir: string;
let logs: string[];
// No settings of the machine's own (signing, hooks, a default branch) reach these repositories.
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "Alex", GIT_AUTHOR_EMAIL: "alex@example.com", GIT_COMMITTER_NAME: "Alex", GIT_COMMITTER_EMAIL: "alex@example.com" };
for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete (env as NodeJS.ProcessEnv)[k];
const gitIn = (repo: string) => (args: string[]) => execFileSync("git", ["-C", join(dir, repo), ...args], { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] });
const commit = (repo: string, file: string, message: string) => {
  mkdirSync(join(dir, repo, file, ".."), { recursive: true });
  writeFileSync(join(dir, repo, file), message);
  gitIn(repo)(["add", "."]);
  gitIn(repo)(["commit", "-qm", message]);
};
const mainOf = (repo: string) => gitIn(repo)(["rev-parse", "refs/heads/main"]).trim();
const update = (dryRun = false) => updateCopy({ dryRun, git: gitIn("clone"), log: (s) => logs.push(s) });

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "update-copy-")));
  logs = [];
  execFileSync("git", ["init", "-q", "-b", "main", join(dir, "public")], { env });
  commit("public", "a.txt", "one");
  execFileSync("git", ["clone", "-q", "--bare", join(dir, "public"), join(dir, "private.git")], { env });
  execFileSync("git", ["clone", "-q", join(dir, "private.git"), join(dir, "clone")], { env });
  gitIn("clone")(["remote", "add", "upstream", join(dir, "public")]);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("update-copy", () => {
  it("moves the copy to the public main and pushes it, naming the commits and migrations", () => {
    commit("public", "app/migrations/0200_x.sql", "two");
    expect(update()).toBe("pushed");
    expect(mainOf("private.git")).toBe(mainOf("public"));
    expect(mainOf("clone")).toBe(mainOf("public"));
    expect(logs.join("\n")).toContain("two");
    expect(logs.join("\n")).toContain("app/migrations/0200_x.sql");
    expect(update()).toBe("up-to-date");
  });

  it("a dry run lists what would arrive and moves nothing", () => {
    commit("public", "b.txt", "two");
    const before = mainOf("private.git");
    expect(update(true)).toBe("listed");
    expect(logs.join("\n")).toContain("two");
    expect([mainOf("private.git"), mainOf("clone")]).toEqual([before, before]);
  });

  it.each([
    ["app/package-lock.json", true, false],
    ["ci/Dockerfile", false, true],
    ["app/scripts/ci-install.ts", false, true],
    ["app/scripts/heavy-lane.ts", false, true],
    ["app/src/a.ts", false, false],
  ])("%s: npm ci needed %s, controllers restarted %s", (file, install, restart) => {
    commit("public", file, "two");
    update(true);
    expect(logs.join("\n").includes("run npm ci")).toBe(install);
    expect(logs.join("\n").includes("restart its controllers")).toBe(restart);
  });

  it("says so too for a change another clone already pushed to the copy", () => {
    commit("public", "app/package-lock.json", "two");
    gitIn("public")(["push", "-q", join(dir, "private.git"), "main"]);
    commit("public", "b.txt", "three");
    update();
    expect(logs.join("\n")).toContain("run npm ci");
  });

  it("finishes an update whose push failed", () => {
    commit("public", "b.txt", "two");
    gitIn("clone")(["fetch", "-q", "upstream"]);
    gitIn("clone")(["merge", "-q", "--ff-only", "upstream/main"]);
    expect(update()).toBe("pushed");
    expect(mainOf("private.git")).toBe(mainOf("public"));
  });

  it("refuses a commit of the copy's own, pushed or not, and changes nothing", () => {
    commit("public", "b.txt", "two");
    commit("clone", "own.txt", "only here");
    const before = mainOf("private.git");
    expect(() => update()).toThrow(/Not a fast-forward[\s\S]*only here/);
    expect(mainOf("private.git")).toBe(before);
    gitIn("clone")(["push", "-q", "origin", "main"]);
    gitIn("clone")(["reset", "-q", "--hard", "HEAD~1"]);
    const pushed = mainOf("private.git");
    expect(() => update()).toThrow(/copy's main on GitHub[\s\S]*only here/);
    expect(mainOf("private.git")).toBe(pushed);
  });

  it("refuses another branch, a changed tree and a missing upstream", () => {
    commit("public", "b.txt", "two");
    writeFileSync(join(dir, "clone", "a.txt"), "edited");
    expect(() => update()).toThrow(/has changes/);
    gitIn("clone")(["checkout", "-q", "--", "a.txt"]);
    gitIn("clone")(["switch", "-qc", "other"]);
    expect(() => update()).toThrow(/on other, not main/);
    gitIn("clone")(["remote", "remove", "upstream"]);
    expect(() => update()).toThrow(/no remote "upstream"/);
  });

  it("refuses when a push would reach the public repository", () => {
    commit("public", "b.txt", "two");
    gitIn("clone")(["remote", "set-url", "--push", "origin", join(dir, "public")]);
    expect(() => update()).toThrow(/same repository/);
  });

  it("pushes the commit it checked, not one made in the checkout meanwhile", () => {
    commit("public", "b.txt", "two");
    const git = gitIn("clone");
    updateCopy({
      dryRun: false,
      log: () => {},
      git: (args) => {
        const out = git(args);
        if (args[0] === "merge") commit("clone", "own.txt", "made meanwhile");
        return out;
      },
    });
    expect(mainOf("private.git")).toBe(mainOf("public"));
  });

  it("runs as a command from a folder with a space in its name", () => {
    commit("public", "b.txt", "two");
    const scripts = join(dir, "a folder");
    mkdirSync(scripts);
    copyFileSync(join(import.meta.dirname, "update-copy.ts"), join(scripts, "update-copy.ts"));
    const out = execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", join(scripts, "update-copy.ts"), "--dry-run"], { cwd: join(dir, "clone"), encoding: "utf8", env });
    expect(out).toContain("two");
  });

  it("knows one GitHub repository by any form of its address", () => {
    for (const url of ["https://github.com/Owner/Name.git", "git@github.com:owner/name", "ssh://git@github.com/owner/name.git", "ssh://git@github.com:22/owner/name.git", "https://github.com/owner/name/"]) expect(repoKey(url)).toBe("owner/name");
    expect(repoKey("https://github.com/owner/other")).not.toBe("owner/name");
  });
});
