/**
 * The docs-drift check as a test (roadmap O.20): `npm test` and the check job fail when the docs and the code disagree.
 * Each check has a planted-drift test that proves it fails, and that its message says how to fix it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkOldApps,
  readableText,
  checkConfiguration,
  checkLinks,
  checkMap,
  checkNpmRuns,
  checkSkillHeaders,
  configRows,
  envSettings,
  formatDrift,
  frontMatter,
  headingSlugs,
  isLiveDoc,
  mapPaths,
  mdLinks,
  npmRuns,
  REPO_ROOT,
  scanRepo,
} from "./docs-drift";

describe("docs-drift: the docs say what the code does", () => {
  it("finds no drift in this repository", () => {
    const drifts = scanRepo(REPO_ROOT);
    expect(drifts.length ? formatDrift(drifts) : "").toBe("");
  }, 30_000);

  it("reads the real Env, the real map and real npm run mentions (so a pass is not an empty scan)", () => {
    const read = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf8");
    expect(envSettings(read("app/worker/env.ts"), [read("app/worker/trip-db/remote-d1.ts")])).toEqual(expect.arrayContaining(["BETTER_AUTH_SECRET", "TRIP_DB", "D1_QUERY_LIMIT"]));
    expect(mapPaths(read("AGENTS.md")).length).toBeGreaterThan(10);
    expect(npmRuns(read("docs/hosting/deploy-pipeline.md")).length).toBeGreaterThan(3);
    expect(isLiveDoc("docs/hosting/deploy-pipeline.md")).toBe(true);
    expect(isLiveDoc("AGENTS.md")).toBe(true);
    expect(isLiveDoc(".claude/skills/trip-triage/SKILL.md")).toBe(true);
    for (const old of ["docs/roadmap-done/phase-1.md", "docs/decisions.md", "app/README.md", "fixtures/trips/lisbon-porto/itinerary/itinerary.md", ".claude/worktrees/x/AGENTS.md"]) expect(isLiveDoc(old), old).toBe(false);
  });

  describe("configuration reference", () => {
    const env = `export interface Env extends TripDbEnv {\n  /** a */\n  DB: D1Database;\n  AGENT_TOKEN?: string;\n}\n\nexport interface Account { name: string }\n`;
    const parent = `export interface TripDbEnv {\n  TRIP_DB: DurableObjectNamespace;\n}\n`;

    it("lists the settings of Env and of the interfaces it extends, and no others", () => {
      expect(envSettings(env, [parent])).toEqual(["DB", "AGENT_TOKEN", "TRIP_DB"]);
      expect(configRows("| Name |\n|---|\n| `DB` | x |\n| `AGENT_TOKEN` | y |\n")).toEqual(["DB", "AGENT_TOKEN"]);
    });

    it("passes when every setting has a row", () => {
      expect(checkConfiguration(env, "| `DB` |\n| `AGENT_TOKEN` |\n| `TRIP_DB` |\n", [parent])).toEqual([]);
    });

    it("fails on a setting with no row and says how to add it", () => {
      const d = checkConfiguration(env, "| `DB` |\n| `TRIP_DB` |\n", [parent]);
      expect(d).toHaveLength(1);
      expect(d[0].what).toContain("AGENT_TOKEN");
      expect(d[0].fix).toContain("Add a row");
      expect(d[0].fix).toContain("docs/hosting/configuration.md");
    });

    it("fails on a row for a setting that is gone and says how to remove it", () => {
      const d = checkConfiguration(env, "| `DB` |\n| `AGENT_TOKEN` |\n| `TRIP_DB` |\n| `OLD_KEY` |\n", [parent]);
      expect(d.map((x) => x.what).join()).toContain("OLD_KEY");
      expect(d[0].fix).toContain("Delete the row");
    });
  });

  describe("AGENTS.md map", () => {
    const md = "# A\n\n## Where things are\n\n| Need | Read |\n|---|---|\n| a | `docs/one.md` |\n| b | `docs/gone.md` |\n| c | `docs/roadmap-done/phase-<id>.md` |\n\n## Rules\n\nSee `docs/other.md`.\n";

    it("reads only the paths of the map, skipping placeholders and other sections", () => {
      expect(mapPaths(md).map((p) => p.path)).toEqual(["docs/one.md", "docs/gone.md"]);
    });

    it("fails on a path that does not exist and says how to fix it", () => {
      const d = checkMap(md, (p) => p === "docs/one.md");
      expect(d).toHaveLength(1);
      expect(d[0]).toMatchObject({ file: "AGENTS.md", line: 8 });
      expect(d[0].what).toContain("docs/gone.md");
      expect(d[0].fix).toContain("Where things are");
    });
  });

  describe("npm run names", () => {
    it("finds a name after the flags and skips placeholders", () => {
      expect(npmRuns("Run `npm run -s trip-neutral` then npm run ci:local -- verify and npm run <script>").map((r) => r.name)).toEqual(["trip-neutral", "ci:local"]);
    });

    it("fails on a script that is not in package.json and says how to fix it", () => {
      const d = checkNpmRuns({ "docs/a.md": "ok `npm run lint`\n\nold `npm run build:old`\n" }, ["lint"]);
      expect(d).toHaveLength(1);
      expect(d[0]).toMatchObject({ file: "docs/a.md", line: 3 });
      expect(d[0].what).toContain("build:old");
      expect(d[0].fix).toContain("app/package.json");
    });
  });

  describe("links", () => {
    const files = { "docs/a.md": "# A\n\n[ok](b.md) [web](https://example.test/x) [up](../README.md) [bad](missing.md) [anchor](b.md#nope) [self](#a) `[code](nothing.md)`\n" };
    const exists = (p: string) => ["docs/a.md", "docs/b.md", "README.md"].includes(p);
    const read = (p: string) => (p === "docs/b.md" ? "# B\n\n## Real part\n" : undefined);

    it("reads links outside code and makes anchors the way GitHub does", () => {
      expect(mdLinks("[a](x.md) `[b](y.md)`\n```\n[c](z.md)\n```\n").map((l) => l.target)).toEqual(["x.md"]);
      expect([...headingSlugs("# One `two`\n## Three, four!\n")]).toEqual(["one-two", "three-four"]);
    });

    it("fails on a missing file and on a missing anchor, and says how to fix each", () => {
      const d = checkLinks(files, exists, read);
      expect(d.map((x) => x.what)).toEqual([
        expect.stringContaining("docs/missing.md, which does not exist"),
        expect.stringContaining("names a heading that docs/b.md does not have"),
      ]);
      expect(d[0].fix).toContain("relative to docs/a.md");
      expect(d[1].fix).toContain("#anchor");
    });

    it("reports a link with a bad % escape as a drift at its line, and keeps checking the rest", () => {
      const text = "# A\n\n[pct](100%.md)\n[bad](missing.md)\n";
      const d = checkLinks({ "docs/a.md": text }, exists, read);
      expect(d).toHaveLength(2);
      expect(d[0]).toMatchObject({ file: "docs/a.md", line: 3 });
      expect(d[0].what).toContain("100%.md");
      expect(d[1]).toMatchObject({ line: 4 });
    });
  });

  describe("skill headers", () => {
    const ok = "---\nname: trip-x\ndescription: Does a thing for one trip. Use when asked.\n---\n\n# X\n";

    it("reads front matter", () => {
      expect(frontMatter(ok)).toEqual({ name: "trip-x", description: "Does a thing for one trip. Use when asked." });
      expect(frontMatter("# no header")).toBeNull();
    });

    it("passes a valid header", () => {
      expect(checkSkillHeaders({ "trip-x": ok })).toEqual([]);
    });

    it.each([
      ["no SKILL.md", undefined, "has no SKILL.md"],
      ["no front matter", "# X\n", "no front matter"],
      ["a name that is not the folder", ok.replace("name: trip-x", "name: other"), 'not the folder\'s "trip-x"'],
      ["no description", "---\nname: trip-x\n---\n", "description is missing"],
      ["a one-word description", "---\nname: trip-x\ndescription: Stuff\n---\n", "description is missing"],
      ["an unquoted description with a colon and a space", "---\nname: trip-x\ndescription: Does a thing. Use when: asked to do it.\n---\n", "not valid YAML"],
      ["a description that is not text", "---\nname: trip-x\ndescription: [a, b]\n---\n", "description is missing"],
    ])("fails on %s and says how to fix it", (_n, md, what) => {
      const d = checkSkillHeaders({ "trip-x": md });
      expect(d).toHaveLength(1);
      expect(d[0].what).toContain(what);
      expect(d[0].fix.length).toBeGreaterThan(20);
    });
  });
  describe("the earlier per-trip apps", () => {
    it("fails on their folders and on 'the NZ app' or 'the two trip apps', and says what to write instead", () => {
      const d = checkOldApps({ "docs/a.md": "ok\nsee ../nz-planning-2027\n", "app/x.ts": "// copied from the China trip app", "README.md": "like the two trip apps" });
      expect(d.map((x) => `${x.file}:${x.line}`)).toEqual(["docs/a.md:2", "app/x.ts:1", "README.md:1"]);
      expect(d[0].fix).toContain("the earlier per-trip apps");
    });
    it("opens only regular text files under the size cap: never a symlink, a binary or a huge file", () => {
      const st = (o: { file?: boolean; link?: boolean; size?: number }) => ({ isFile: () => o.file ?? true, isSymbolicLink: () => o.link ?? false, size: o.size ?? 10 });
      expect(readableText("docs/a.md", st({}))).toBe(true);
      expect(readableText("docs/link.md", st({ link: true, file: false }))).toBe(false);
      expect(readableText("docs/huge.md", st({ size: 2_000_001 }))).toBe(false);
      expect(readableText("app/x.png", st({}))).toBe(false);
      expect(readableText("app/dir", st({ file: false }))).toBe(false);
      expect(readableText("docs/gone.md", undefined)).toBe(false);
    });
    it("lets a country name through, and the build record keep its history", () => {
      expect(checkOldApps({ "app/currency.ts": "NZ: NZD, China: CNY", "docs/decisions.md": "the NZ app", "docs/roadmap-done/phase-1.md": "../nz-planning-2027" })).toEqual([]);
    });
  });
});
