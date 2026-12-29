import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scopeOf } from "./pr-scope";

const none = { code: false, claude: false, e2e: false, worker: false };
/** Code that a Worker test could see: Verify with the Worker tests. */
const code = { ...none, code: true, worker: true };

describe("pull request scope", () => {
  it.each([
    ["docs only", ["docs/roadmap.md", "docs/evidence/H.5/README.md"], none],
    ["a root markdown file", ["CLAUDE.md"], none],
    ["skills only run the skill and hook checks, not the build", [".claude/skills/x/SKILL.md"], { ...none, claude: true }],
    ["hooks and settings only", [".claude/hooks/stop-check.sh", ".claude/settings.json"], { ...none, claude: true }],
    ["browser test files only run the unit checks, not the build", ["app/e2e/family.spec.ts", "app/e2e/prepare.ts"], { ...none, e2e: true }],
    ["docs, skills and e2e: the unit checks, no build", ["docs/a.md", ".claude/skills/x/SKILL.md", "app/e2e/a.spec.ts"], { ...none, claude: true, e2e: true }],
    ["client-side code only: all of Verify but the Worker tests", ["app/src/main.tsx", "app/src/components/Photo.tsx", "app/src/index.css"], { ...none, code: true }],
    ["client-side code with a shared file: the Worker tests too", ["app/src/pages/Home.tsx", "app/src/shared/photos.ts"], code],
    ["mixed docs and code", ["docs/a.md", "app/worker/index.ts"], code],
    ["a skill with code: Verify, and the skill checks too", [".claude/skills/x/SKILL.md", "app/worker/index.ts"], { ...code, claude: true }],
    ["a browser test with client-side code: no Worker tests", ["app/e2e/a.spec.ts", "app/src/pages/Home.tsx"], { ...none, code: true, e2e: true }],
    ["the Playwright config is code, not an e2e file", ["app/playwright.config.ts"], code],
    ["a folder that only starts like e2e is code", ["app/e2e-helpers/a.ts"], code],
    ["a workflow", [".github/workflows/deploy.yml"], code],
    ["a markdown file below the root is built content", ["fixtures/trips/lisbon-porto/pages/x.md"], code],
    ["an empty list: run everything to be safe", [], { code: true, claude: true, e2e: true, worker: true }],
  ])("%s", (_what, files, scope) => {
    expect(scopeOf(files)).toEqual(scope);
  });

  it.each([
    ["a rename of code into docs, as name-status", ["R100\tapp/worker/a.ts\tdocs/a.md"], code],
    ["a rename of docs into code, as name-status", ["R087\tdocs/a.md\tapp/worker/a.ts"], code],
    ["both sides as separate lines (--no-renames)", ["app/worker/a.ts", "docs/a.md"], code],
    ["a deleted code file, as name-status", ["D\tapp/src/a.ts"], code],
    ["a rename of shared code into a client-side folder still needs the Worker tests", ["R100\tapp/src/shared/a.ts\tapp/src/components/a.ts"], code],
    ["a rename inside docs", ["R100\tdocs/a.md\tdocs/b.md"], none],
    ["an added docs file, as name-status", ["A\tdocs/a.md"], none],
  ])("rename lines: %s", (_what, files, scope) => {
    expect(scopeOf(files)).toEqual(scope);
  });

  it("prints code=, claude=, e2e= and worker= from a file list on stdin", () => {
    const run = (input: string) => spawnSync("node", [join(import.meta.dirname, "pr-scope.ts")], { input, encoding: "utf8" }).stdout.trim().split("\n");
    expect(run("docs/a.md\n")).toEqual(["code=false", "claude=false", "e2e=false", "worker=false"]);
    expect(run("docs/a.md\napp/package.json\n")).toEqual(["code=true", "claude=false", "e2e=false", "worker=true"]);
    expect(run("app/src/pages/Home.tsx\n")).toEqual(["code=true", "claude=false", "e2e=false", "worker=false"]);
    expect(run(".claude/hooks/x.sh\napp/e2e/a.spec.ts\n")).toEqual(["code=false", "claude=true", "e2e=true", "worker=false"]);
  });
});
