/**
 * The trip-neutral check as a test, so `npm test` and the check job fail when a trip's name, place, person or storage
 * key is written into the engine (AGENTS.md rule 3). The rules are in scripts/trip-neutral.rules.ts and the real words in its
 * git-ignored private file; a failure lists every hit as file:line with how to fix it. The tests of the check itself use
 * made-up words, so they name no real trip and run the same with or without the private file.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatHits, REPO_ROOT, scan, scannedFiles } from "./trip-neutral";
import { ALLOW, BASE_DENY, DENY, mainCheckoutOf, PRIVATE_RULES_FILE, PRIVATE_RULES_IN_USE, privateRulesPath, readPrivateRules, SKIP_FILES, withPrivateRules } from "./trip-neutral.rules";

/** The base rules with made-up words, as a private file would add them. */
const MADE_UP = withPrivateRules(BASE_DENY, {
  rules: [
    { id: "person", words: ["Zorbalina"] },
    { id: "country", words: ["Quuxland"], patterns: ["\\bQX\\b"] },
    { id: "place", words: ["Flimtown"], wholeWords: ["Brook"] },
  ],
});

describe("trip-neutral: nothing about one trip is written into the engine", () => {
  // Without the private rules file the real trips' words are unknown, so only the generic rules run; the real-words scan is skipped, visibly.
  it("finds no currency code or one-trip phrase in the code, the interface text, the tests, the fixture or the workflows (the generic rules)", () => {
    const hits = scan(REPO_ROOT, scannedFiles(), BASE_DENY);
    expect(hits.length ? formatHits(hits) : "").toBe("");
  }, 30_000);

  it.skipIf(!PRIVATE_RULES_IN_USE)("finds no trip name, place, person or storage key in the code, the interface text, the tests, the fixture or the workflows (skipped: no private rules file on this machine)", () => {
    const hits = scan();
    expect(hits.length ? formatHits(hits) : "").toBe("");
    // The scan reads every source file against every rule: about a second alone, over five on a busy two-core runner.
  }, 30_000);

  it.skipIf(!PRIVATE_RULES_IN_USE)("has the real trips' words loaded in the rules (skipped: no private rules file on this machine)", () => {
    const words = DENY.filter((r) => ["person", "country", "place"].includes(r.id)).flatMap((r) => [...r.words, ...(r.wholeWords ?? [])]);
    expect(words.length).toBeGreaterThan(0);
  });

  it("reads the code, the tests, the fixture trip, the workflows and the docs (and not the deny-list or its private file)", () => {
    const files = scannedFiles();
    for (const f of ["app/src/i18n/en/home.ts", "app/worker/sign-in-pages.ts", "app/e2e/prepare.ts", "app/package.json", "fixtures/trips/lisbon-porto/trip.json", ".github/workflows/verify.yml", "app/migrations/0001_init.sql", "README.md", "AGENTS.md", "docs/roadmap.md", "docs/roadmap-done/phase-1.md", "docs/hosting/self-hosting.md", ".claude/skills/next-task/SKILL.md"]) expect(files, f).toContain(f);
    for (const f of SKIP_FILES) expect(files).not.toContain(f);
    expect(SKIP_FILES).toContain(PRIVATE_RULES_FILE);
  });

  it("leaves out the copy of wrangler.jsonc a Worker test makes for a moment, and reads the real one", () => {
    const root = mkdtempSync(join(tmpdir(), "trip-neutral-"));
    try {
      mkdirSync(join(root, "app"), { recursive: true });
      for (const f of ["wrangler.jsonc", ".wrangler-test-1-2.jsonc"]) writeFileSync(join(root, "app", f), "{}");
      const files = scannedFiles(root, undefined);
      expect(files).toContain("app/wrangler.jsonc");
      expect(files).not.toContain("app/.wrangler-test-1-2.jsonc");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("has an allowance only for something that still matches, and says why", () => {
    for (const a of ALLOW) {
      expect(a.reason.trim().length, `${a.file} ${a.match}`).toBeGreaterThan(10);
      // An entry ending in "/" allows the match in every scanned file below that folder.
      const files = a.file.endsWith("/") ? scannedFiles().filter((f) => f.startsWith(a.file)) : [a.file];
      const without = scan(REPO_ROOT, files, DENY, []);
      // A hit's text is cut to its first 140 characters for the report, so the match is looked for in the whole line it was found on.
      const lineOf = (h: (typeof without)[number]) => readFileSync(join(REPO_ROOT, h.file), "utf8").split("\n")[h.line - 1] ?? h.text;
      expect(without.some((h) => lineOf(h).toLowerCase().includes(a.match.toLowerCase())), `${a.file} no longer contains ${a.match}`).toBe(true);
    }
  });

  it("keeps real people, places and countries out of the rules in git: their words live in the private file", () => {
    for (const id of ["person", "country", "place", "home-city", "other-trip"]) {
      const rule = BASE_DENY.find((r) => r.id === id)!;
      expect([...rule.words, ...(rule.wholeWords ?? []), ...(rule.patterns ?? [])], id).toEqual([]);
    }
  });

  describe("the private rules file", () => {
    const dir = mkdtempSync(join(tmpdir(), "trip-neutral-private-"));

    it("adds words to a rule by its id and makes a rule of a new id", () => {
      const rules = withPrivateRules(BASE_DENY, { rules: [{ id: "person", words: ["Zorbalina"] }, { id: "pet", wholeWords: ["Fido"] }] });
      expect(rules.find((r) => r.id === "person")!.words).toEqual(["Zorbalina"]);
      expect(rules.find((r) => r.id === "pet")!.wholeWords).toEqual(["Fido"]);
      expect(BASE_DENY.find((r) => r.id === "person")!.words).toEqual([]);
    });

    it("is read from TRIP_NEUTRAL_PRIVATE first, and a malformed one fails loudly", () => {
      const good = join(dir, "good.json");
      writeFileSync(good, JSON.stringify({ rules: [{ id: "person", words: ["Zorbalina"] }], allow: [{ file: "app/x.ts", match: "Zorbalina", reason: "a test of the reader itself" }] }));
      expect(privateRulesPath(dir, { TRIP_NEUTRAL_PRIVATE: good })).toBe(good);
      expect(readPrivateRules(good).allow).toHaveLength(1);
      const bad = join(dir, "bad.json");
      writeFileSync(bad, JSON.stringify({ rules: [{ id: "person", words: "Zorbalina" }] }));
      expect(() => readPrivateRules(bad)).toThrow(/expected/);
    });

    it("fails with a clear message when TRIP_NEUTRAL_PRIVATE names a file that cannot be read, rather than falling back", () => {
      expect(() => privateRulesPath(dir, { TRIP_NEUTRAL_PRIVATE: join(dir, "missing.json") })).toThrow(/TRIP_NEUTRAL_PRIVATE.*missing\.json.*not a readable file/);
      expect(() => privateRulesPath(dir, { TRIP_NEUTRAL_PRIVATE: dir })).toThrow(/not a readable file/);
    });

    it("never scans the private file actually loaded, wherever it is, and still scans the other files beside it", () => {
      const root = join(dir, "scan-root");
      mkdirSync(join(root, "app", "scripts"), { recursive: true });
      writeFileSync(join(root, "app", "scripts", "override.json"), JSON.stringify({ rules: [{ id: "person", words: ["Zorbalina"] }] }));
      writeFileSync(join(root, "app", "scripts", "other.json"), "{}");
      const files = scannedFiles(root, join(root, "app", "scripts", "override.json"));
      expect(files).not.toContain("app/scripts/override.json");
      expect(files).toContain("app/scripts/other.json");
      expect(scannedFiles(root, undefined)).toContain("app/scripts/override.json");
    });

    it("is found in the main checkout when the tree is a git worktree", () => {
      const main = join(dir, "main");
      const wt = join(main, ".claude", "worktrees", "w1");
      mkdirSync(join(main, ".git", "worktrees", "w1"), { recursive: true });
      mkdirSync(join(main, "app", "scripts"), { recursive: true });
      mkdirSync(wt, { recursive: true });
      writeFileSync(join(main, ".git", "worktrees", "w1", "commondir"), "../..\n");
      writeFileSync(join(wt, ".git"), `gitdir: ${join(main, ".git", "worktrees", "w1")}\n`);
      writeFileSync(join(main, PRIVATE_RULES_FILE), JSON.stringify({ rules: [] }));
      expect(mainCheckoutOf(wt)).toBe(main);
      expect(privateRulesPath(wt, {})).toBe(join(main, PRIVATE_RULES_FILE));
      expect(mainCheckoutOf(main)).toBeUndefined();
      expect(privateRulesPath(join(dir, "nowhere"), {})).toBeUndefined();
      rmSync(dir, { recursive: true, force: true });
    });
  });

  describe("what it catches", () => {
    const dir = mkdtempSync(join(tmpdir(), "trip-neutral-"));
    mkdirSync(join(dir, "app"), { recursive: true });
    const put = (rel: string, text: string) => writeFileSync(join(dir, rel), text);

    it("reports file, line and rule for every rule, inside identifiers too, and says how to fix it", () => {
      put("app/a.ts", `const ok = 1;\nconst zorbalinaEmail = "x";\n// Quuxland\n"%3Aflimtown"\n`);
      const hits = scan(dir, ["app/a.ts"], MADE_UP);
      expect(hits.map((h) => [h.file, h.line, h.rule])).toEqual([
        ["app/a.ts", 2, "person"],
        ["app/a.ts", 3, "country"],
        ["app/a.ts", 4, "place"],
      ]);
      expect(formatHits(hits)).toContain("app/a.ts:2");
      expect(formatHits(hits)).toMatch(/tripSettings\(\)|fixtureSettings\(\)/);
    });

    it("matches a rule's patterns, and a rule with no words matches nothing", () => {
      put("app/p.ts", `const code = "QX";\nconst quxx = 1;\n`);
      expect(scan(dir, ["app/p.ts"], MADE_UP).map((h) => [h.line, h.rule])).toEqual([[1, "country"]]);
      expect(scan(dir, ["app/a.ts", "app/p.ts"], BASE_DENY.filter((r) => r.id !== "currency"))).toEqual([]);
    });

    it("lets a listed allowance through, for that file only", () => {
      put("app/b.ts", `x = "Flimtown";\n`);
      put("app/c.ts", `x = "Flimtown";\n`);
      const allow = [{ file: "app/b.ts", match: "Flimtown", reason: "a test of the allowance itself" }];
      expect(scan(dir, ["app/b.ts", "app/c.ts"], MADE_UP, allow).map((h) => h.file)).toEqual(["app/c.ts"]);
    });

    it("fails on a currency code in app/src or app/worker outside data and tests, and says how to fix it (roadmap D.3)", () => {
      const code = DENY.find((r) => r.id === "currency")!.wholeWords![0];
      for (const d of ["app/src/lib", "app/src/shared/data", "app/worker", "app/scripts"]) mkdirSync(join(dir, d), { recursive: true });
      put("app/src/lib/money.ts", `const ok = 1;\nconst shown = ["${code}"];\n`);
      put("app/worker/rates.ts", `// SELECT a UNION ALL SELECT b, for all of them\nconst x = "${code.toLowerCase()}";\nconst y = 1; // ${code}\n`);
      put("app/src/lib/money.test.ts", `expect(x).toBe("${code}");\n`);
      put("app/src/shared/data/table.json", `{ "XA": "${code}" }\n`);
      put("app/scripts/tool.ts", `const c = "${code}";\n`);
      const hits = scan(dir, ["app/src/lib/money.ts", "app/worker/rates.ts", "app/src/lib/money.test.ts", "app/src/shared/data/table.json", "app/scripts/tool.ts"]);
      expect(hits.map((h) => [h.file, h.line, h.rule])).toEqual([
        ["app/src/lib/money.ts", 2, "currency"],
        ["app/worker/rates.ts", 3, "currency"],
      ]);
      expect(formatHits(hits)).toMatch(/tripCurrencies\(\)/);
    });

    it("keeps whole-word rules to whole words", () => {
      put("app/d.ts", `x = "prebrookpost"; y = "Brook";\n`);
      expect(scan(dir, ["app/d.ts"], MADE_UP).map((h) => h.line)).toEqual([1]);
      put("app/e.ts", `x = "prebrookpost";\n`);
      expect(scan(dir, ["app/e.ts"], MADE_UP)).toEqual([]);
      rmSync(dir, { recursive: true, force: true });
    });
  });
});
