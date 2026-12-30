import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bumpPackageJson, compareVersions, gatherNotes, groupPulls, MIGRATIONS_PATH, migrationNames, parseVersion, previousTag, publish, release, renderNotes, replaceSection, type Pull, type Run, switchesTurnedOn } from "./release";

const pull = (number: number, title: string, labels: string[] = []): Pull => ({ number, title, labels, mergedAt: "2026-12-03T00:00:00Z" });

describe("versions", () => {
  it("parses x.y.z with or without v, and refuses anything else", () => {
    expect(parseVersion("v1.2.3")).toEqual([1, 2, 3]);
    expect(() => parseVersion("1.2")).toThrow(/not a version/);
    expect(compareVersions([1, 10, 0], [1, 9, 9])).toBeGreaterThan(0);
  });

  it("finds the newest tag older than the new version, ignoring other tags", () => {
    expect(previousTag(["v1.0.0", "v1.10.0", "v1.2.0", "nightly", "v2.0.0"], parseVersion("1.11.0"))).toBe("v1.10.0");
    expect(previousTag([], parseVersion("1.0.0"))).toBeNull();
    expect(previousTag(["v1.0.0"], parseVersion("1.0.0"))).toBeNull();
  });
});

describe("the notes", () => {
  it("groups pull requests by label, a feature label winning over a fix label, oldest first", () => {
    const g = groupPulls([pull(9, "Late fix", ["fix"]), pull(3, "New page", ["feature"]), pull(5, "Both", ["fix", "feature"]), pull(4, "Docs")]);
    expect(g.features.map((p) => p.number)).toEqual([3, 5]);
    expect(g.fixes.map((p) => p.number)).toEqual([9]);
    expect(g.other.map((p) => p.number)).toEqual([4]);
  });

  it("asks git for a path that finds them from app/, where the script runs", () => {
    const here = fileURLToPath(new URL("..", import.meta.url));
    const found = execFileSync("git", ["ls-files", "--full-name", "--", MIGRATIONS_PATH], { cwd: here, encoding: "utf8" });
    expect(migrationNames(found.split("\n"))).toContain("0106_document_change_note.sql");
  });

  it("keeps only migration files, in order", () => {
    expect(migrationNames(["app/migrations/0105_b.sql", "app/migrations/0104_a.shared.sql", "app/src/x.ts", "app/migrations/notes.md"])).toEqual(["0104_a.shared.sql", "0105_b.sql"]);
  });

  it("turns on the switches on at the new version and not at the previous one, by switchOn's rule", () => {
    const sw = { a: { release: "1.2", what: "Expense splits" }, b: { release: "1.3", what: "Later" }, c: { release: "1.1", what: "Earlier" } } as const;
    expect(switchesTurnedOn(parseVersion("1.2.0"), sw, parseVersion("1.1.0"))).toEqual([{ name: "a", what: "Expense splits" }]);
    // A patch turns nothing on: the 1.2 switches were already on at 1.2.0.
    expect(switchesTurnedOn(parseVersion("1.2.1"), sw, parseVersion("1.2.0"))).toEqual([]);
    // A jump turns on every minor it passes.
    expect(switchesTurnedOn(parseVersion("1.3.0"), sw, parseVersion("1.1.0")).map((s) => s.name)).toEqual(["a", "b"]);
    // Across a major, and with no release before: everything released by then.
    expect(switchesTurnedOn(parseVersion("2.0.0"), sw, parseVersion("1.2.4")).map((s) => s.name)).toEqual(["b"]);
    expect(switchesTurnedOn(parseVersion("1.2.0"), sw, null).map((s) => s.name)).toEqual(["a", "c"]);
  });

  it("replaces one section and keeps the prose around it, adding the section when it was removed", () => {
    const body = "# v1.2.0\r\n\r\nIntro I edited.\r\n\r\n## Migrations\r\n\r\n- `0105_old.sql`\r\n\r\nUpdating a copy: my words.\r\n";
    const out = replaceSection(body, "Migrations", ["## Migrations", "", "- `0106_new.sql`", ""]);
    expect(out).toBe("# v1.2.0\n\nIntro I edited.\n\n## Migrations\n\n- `0106_new.sql`\n\nUpdating a copy: my words.\n");
    expect(replaceSection("# v1\n\nText.\n", "Migrations", ["## Migrations", "", "- None.", ""])).toBe("# v1\n\nText.\n\n## Migrations\n\n- None.\n");
  });

  it("renders every section, with a line for an empty one", () => {
    const text = renderNotes({ version: "1.2.0", previous: "v1.1.0", groups: groupPulls([pull(7, "Split costs", ["feature"])]), migrations: ["0105_x.sql"], switches: [{ name: "splits", what: "Expense splits" }] });
    expect(text).toContain("# v1.2.0");
    expect(text).toContain("Changes since v1.1.0.");
    expect(text).toContain("- `splits`: Expense splits");
    expect(text).toContain("- Split costs (#7)");
    expect(text).toContain("## Fixes\n\n- None.");
    expect(text).toContain("- `0105_x.sql`");
    expect(text).not.toContain("## Other");
  });
});

/** A stand-in for git and gh: records the writing commands and answers the reading ones. */
function fake(opts: { tags?: string[]; prs?: unknown[]; added?: string[]; porcelain?: string; merged?: unknown[] }) {
  const calls: string[] = [];
  const run: Run = (cmd, args) => {
    const line = `${cmd} ${args.join(" ")}`;
    calls.push(line);
    if (line === "git tag --list v*") return (opts.tags ?? []).join("\n");
    if (line.startsWith("git tag --list v")) return (opts.tags ?? []).filter((t) => t === args[2]).join("\n");
    if (cmd === "git" && args[0] === "log") return "2026-11-24T00:00:00Z\n";
    if (cmd === "git" && args[0] === "diff") return (opts.added ?? []).join("\n");
    if (cmd === "git" && args[0] === "status") return opts.porcelain ?? "";
    if (cmd === "gh" && args.includes("--head")) return JSON.stringify(opts.merged ?? []);
    if (cmd === "gh" && args[1] === "list") return JSON.stringify(opts.prs ?? []);
    return "";
  };
  return { run, calls };
}

const gh = (number: number, title: string, labels: string[], mergedAt: string) => ({ number, title, labels: labels.map((name) => ({ name })), mergedAt });

describe("gatherNotes", () => {
  it("lists pull requests merged after the previous tag, and the migrations added since it", () => {
    const { run, calls } = fake({
      tags: ["v1.0.0", "v1.1.0"],
      prs: [gh(1, "Old", ["fix"], "2026-11-01T00:00:00Z"), gh(2, "New fix", ["fix"], "2026-11-28T00:00:00Z"), gh(3, "New page", ["feature"], "2026-11-29T00:00:00Z"), gh(4, "Release v1.1.0", [], "2026-11-30T00:00:00Z")],
      added: ["app/migrations/0105_x.sql"],
    });
    const { notes } = gatherNotes("1.2.0", run, { s: { release: "1.2", what: "A switch" }, old: { release: "1.1", what: "Already on at v1.1.0" } });
    expect(notes.previous).toBe("v1.1.0");
    expect(notes.groups.fixes.map((p) => p.number)).toEqual([2]);
    expect(notes.groups.features.map((p) => p.number)).toEqual([3]);
    expect(notes.groups.other).toEqual([]);
    expect(notes.migrations).toEqual(["0105_x.sql"]);
    expect(notes.switches).toEqual([{ name: "s", what: "A switch" }]);
    expect(calls).toContain("git diff --name-only --diff-filter=A v1.1.0 HEAD -- :/app/migrations");
  });

  it("with no tag, starts from the beginning; --since overrides the tag; an existing tag is refused", () => {
    const none = fake({ prs: [gh(1, "First", [], "2020-01-01T00:00:00Z")] });
    expect(gatherNotes("1.0.0", none.run, {}).notes.groups.other).toHaveLength(1);
    expect(none.calls.some((c) => c.includes("4b825dc"))).toBe(true);
    const since = fake({ tags: ["v1.0.0"] });
    expect(gatherNotes("1.1.0", since.run, {}, "abc123").notes.previous).toBe("abc123");
    expect(() => gatherNotes("1.0.0", fake({ tags: ["v1.0.0"] }).run, {})).toThrow(/already exists/);
  });
});

describe("release and publish", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const project = () => {
    const dir = mkdtempSync(join(tmpdir(), "release-"));
    dirs.push(dir);
    writeFileSync(join(dir, "package.json"), '{\n  "name": "x",\n  "version": "0.9.0",\n  "scripts": {}\n}\n');
    return dir;
  };

  it("bumps only the version line", () => {
    expect(bumpPackageJson('{\n  "name": "x",\n  "version": "0.9.0"\n}\n', "1.0.0")).toBe('{\n  "name": "x",\n  "version": "1.0.0"\n}\n');
    expect(() => bumpPackageJson("{}", "1.0.0")).toThrow(/no version/);
  });

  it("a dry run writes the notes and changes nothing else", () => {
    const dir = project();
    const { run, calls } = fake({ prs: [gh(2, "A fix", ["fix"], "2026-11-28T00:00:00Z")] });
    const logs: string[] = [];
    release({ version: "0.9.0", dryRun: true, run, dir, log: (s) => logs.push(s) });
    expect(readFileSync(join(dir, ".release", "notes-v0.9.0.md"), "utf8")).toContain("- A fix (#2)");
    expect(readFileSync(join(dir, "package.json"), "utf8")).toContain('"version": "0.9.0"');
    expect(calls.some((c) => /^git (switch|add|commit|push)|^gh pr create/.test(c))).toBe(false);
    expect(logs.join("\n")).toContain("Dry run");
  });

  it("a real run bumps the version on a release branch and opens a pull request, never pushing to main", () => {
    const dir = project();
    const { run, calls } = fake({});
    release({ version: "1.0.0", dryRun: false, run, dir, log: () => {} });
    expect(readFileSync(join(dir, "package.json"), "utf8")).toContain('"version": "1.0.0"');
    expect(calls).toContain("git switch -c release/v1.0.0");
    expect(calls).toContain("git push -u origin release/v1.0.0");
    // Labelled `fix`, or the PR gate's fix-or-feature check fails it: a release pull request changes only the version.
    expect(calls.some((c) => c.startsWith("gh pr create --base main --title Release v1.0.0 --label fix --body-file"))).toBe(true);
    expect(calls.some((c) => /push.*\bmain\b/.test(c))).toBe(false);
  });

  it("refuses an older version and a dirty tree", () => {
    expect(() => release({ version: "0.8.0", dryRun: true, run: fake({}).run, dir: project(), log: () => {} })).toThrow(/older/);
    expect(() => release({ version: "1.0.0", dryRun: false, run: fake({ porcelain: " M a.ts" }).run, dir: project(), log: () => {} })).toThrow(/changes/);
  });

  it("publish tags the merged release pull request's commit with its body as the notes; dry run only says so", () => {
    const dir = project();
    const merged = [{ number: 12, body: "# v0.9.0\nnotes", mergeCommit: { oid: "deadbeef" } }];
    const live = fake({ merged });
    publish({ dryRun: false, run: live.run, dir, log: () => {}, switches: {} });
    expect(live.calls).toContain("gh release create v0.9.0 --target deadbeef --title v0.9.0 --notes # v0.9.0\nnotes\n\n## Turned on in this release\n\n- No switch turns on in this release.\n\n## Migrations\n\n- None. Nothing to run before deploying.\n");
    const dry = fake({ merged });
    publish({ dryRun: true, run: dry.run, dir, log: () => {} });
    expect(dry.calls.some((c) => c.startsWith("gh release create"))).toBe(false);
    expect(() => publish({ dryRun: false, run: fake({}).run, dir, log: () => {} })).toThrow(/no merged pull request/);
  });

  it("publish works the switch and migration lists out again for the previous tag to the merge commit, keeping edited prose", () => {
    const dir = project();
    writeFileSync(join(dir, "package.json"), '{ "version": "1.3.0" }\n');
    // Drafted when the newest tag was v1.1.0 and one migration was in; v1.2.0 was tagged and a migration merged since.
    const drafted = release13Draft();
    const live = fake({ tags: ["v1.1.0", "v1.2.0"], merged: [{ number: 30, body: drafted, mergeCommit: { oid: "cafe" } }], added: ["app/migrations/0107_late.sql"] });
    const sw = { two: { release: "1.2", what: "Two" }, three: { release: "1.3", what: "Three" } };
    publish({ dryRun: false, run: live.run, dir, log: () => {}, switches: sw });
    expect(live.calls).toContain("git diff --name-only --diff-filter=A v1.2.0 cafe -- :/app/migrations");
    const notes = /--notes ([\s\S]*)$/.exec(live.calls.find((c) => c.startsWith("gh release create v1.3.0 --target cafe")) ?? "")?.[1] ?? "";
    expect(notes).toContain("## Turned on in this release\n\n- `three`: Three\n\n## Features");
    expect(notes).not.toContain("`two`");
    expect(notes).toContain("## Migrations\n\n- `0107_late.sql`\n\nUpdating");
    expect(notes).not.toContain("0105_early.sql");
    expect(notes).toContain("- Split costs, now with a better sentence (#7)");
  });
});

function release13Draft(): string {
  const text = renderNotes({ version: "1.3.0", previous: "v1.1.0", groups: groupPulls([pull(7, "Split costs", ["feature"])]), migrations: ["0105_early.sql"], switches: [{ name: "two", what: "Two" }, { name: "three", what: "Three" }] });
  return text.replace("- Split costs (#7)", "- Split costs, now with a better sentence (#7)");
}
