/**
 * Roadmap 5.2: the trip skills (.claude/skills/trip-*) name no money amount and stay short, and trip-neutral reads them. Issue 83:
 * the size limit is per file, and every reference file can be reached from its SKILL.md. A failure lists each problem with how to fix it.
 */
import { existsSync, mkdirSync, lstatSync, mkdtempSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { REPO_ROOT, scannedFiles } from "./trip-neutral";
import { FILE_LIMIT, MONEY, SKILLS_DIR, checkTripSkills, formatSkillProblems, tripSkillFiles, tripSkillSizes } from "./trip-skills";

describe("trip skills", () => {
  it("name no money amount, stay short, and each has a name and a description", () => {
    const problems = checkTripSkills(REPO_ROOT);
    expect(problems.length ? formatSkillProblems(problems) : "").toBe("");
  });

  it("are found by Codex from the same files: .agents/skills holds a link to each, and nothing else", () => {
    const links = join(REPO_ROOT, ".agents", "skills");
    const { skills } = tripSkillFiles(REPO_ROOT);
    const fix = (s: string) => `.agents/skills/${s} should be a link, never a copy: ln -s ../../.claude/skills/${s} .agents/skills/${s} (from the repository root)`;
    expect(skills).not.toHaveLength(0);
    for (const s of skills) {
      expect(existsSync(join(links, s, "SKILL.md")), fix(s)).toBe(true);
      expect(lstatSync(join(links, s)).isSymbolicLink(), fix(s)).toBe(true);
      // The text of the link: an absolute one works only on the machine that made it.
      expect(readlinkSync(join(links, s)), fix(s)).toBe(`../../${SKILLS_DIR}/${s}`);
    }
    expect(readdirSync(links).filter((f) => f !== ".DS_Store").sort(), "a skill was removed or renamed: delete its link in .agents/skills too").toEqual(skills);
  });

  it("are the skills the routine runs, and trip-neutral scans every file in them", () => {
    const { skills, files } = tripSkillFiles(REPO_ROOT);
    for (const s of ["trip-triage", "trip-log-booking", "trip-research", "trip-itinerary", "trip-budget", "trip-process-videos", "trip-video-transcript"]) expect(skills).toContain(s);
    const scanned = scannedFiles();
    expect(files).not.toHaveLength(0);
    for (const f of files) expect(scanned, f).toContain(f);
    // The dev skills are not trip skills.
    expect(files.some((f) => f.includes("/next-task/"))).toBe(false);
  });

  describe("what it catches", () => {
    const root = mkdtempSync(join(tmpdir(), "trip-skills-"));
    const skill = join(root, SKILLS_DIR, "trip-sample");
    mkdirSync(skill, { recursive: true });
    afterAll(() => rmSync(root, { recursive: true, force: true }));

    it("money amounts with a currency, in the usual forms, and not shell variables or plain numbers", () => {
      for (const s of ["over $500", "an NZ$ threshold", "300 EUR", "EUR 300", "about 40 dollars", "€ 25", "A$3,500 each"]) expect(MONEY.some((re) => re.test(s)), s).toBe(true);
      for (const s of ["export TRIP_RUN_ID=$TRIP_RUN_ID", "echo ${TRIP_API_URL}", "3 nights", "exit code 3", "the trip's currency (settings.money.localCurrency)", "2027-02-10"]) expect(MONEY.some((re) => re.test(s)), s).toBe(false);
      writeFileSync(join(skill, "SKILL.md"), "---\nname: trip-sample\ndescription: A sample.\n---\nAnything over $500 is big.\n");
      const p = checkTripSkills(root);
      expect(p.map((x) => [x.file, x.line, x.rule])).toEqual([[`${SKILLS_DIR}/trip-sample/SKILL.md`, 5, "money"]]);
      expect(formatSkillProblems(p)).toMatch(/profile/);
    });

    it("a file over the size limit, and a SKILL.md without its name", () => {
      writeFileSync(join(skill, "SKILL.md"), `---\nname: other\n---\n${"x".repeat(FILE_LIMIT)}\n`);
      const p = checkTripSkills(root);
      expect(p.map((x) => x.rule).sort()).toEqual(["front-matter", "size"]);
      expect(formatSkillProblems(p)).toMatch(/reference file/);
    });

    const head = "---\nname: trip-sample\ndescription: A sample.\n---\n";
    const rules = () => checkTripSkills(root).map((x) => `${x.file.split("/").slice(x.file.endsWith("trip-README.md") ? 2 : 3).join("/")}${x.line ? `:${x.line}` : ""} ${x.rule}: ${x.text}`);

    it("a skill grows by adding reference files: each file has the limit, the folder has none", () => {
      const names = ["one", "two", "three", "four"];
      mkdirSync(join(skill, "references"), { recursive: true });
      for (const n of names) writeFileSync(join(skill, "references", `${n}.md`), `# ${n}\n\n## Part\n${"x".repeat(FILE_LIMIT - 100)}\n`);
      writeFileSync(join(skill, "SKILL.md"), `${head}${names.map((n) => `Read \`references/${n}.md\`, "Part", when ${n} is waiting.`).join("\n")}\n`);
      expect(rules()).toEqual([]);
      const size = tripSkillSizes(root).find((s) => s.skill === "trip-sample");
      expect(size?.total).toBeGreaterThan(3 * FILE_LIMIT);
      expect(size?.entry).toBeLessThan(1000);
      // One file over the limit still fails, with the fix that says to split, not to shorten.
      writeFileSync(join(skill, "references", "one.md"), `# one\n\n## Part\n${"x".repeat(FILE_LIMIT)}\n`);
      expect(rules()).toEqual([expect.stringMatching(/^references\/one\.md size:/)]);
      expect(formatSkillProblems(checkTripSkills(root))).toMatch(/Do not shorten sentences to fit/);
    });

    it("a reference file SKILL.md never names, a file outside references/, and a pointer that leads nowhere", () => {
      rmSync(join(skill, "references"), { recursive: true, force: true });
      mkdirSync(join(skill, "references"), { recursive: true });
      writeFileSync(join(skill, "references", "days.md"), "# Days\n\n## Stop edits\nText.\n");
      writeFileSync(join(skill, "references", "orphan.md"), "# Orphan\n");
      writeFileSync(join(skill, "notes.md"), "# Notes\n");
      writeFileSync(join(skill, "SKILL.md"), `${head}Read \`references/days.md\`, "Stop edits" and "Reordered days".\nThen reference.md, and \`references/gone.md\`.\n`);
      expect(rules()).toEqual([
        'SKILL.md:5 reference: points to the section "Reordered days" of .claude/skills/trip-sample/references/days.md, which has no such heading',
        "SKILL.md:6 reference: points to .claude/skills/trip-sample/reference.md, which does not exist",
        "SKILL.md:6 reference: points to .claude/skills/trip-sample/references/gone.md, which does not exist",
        "notes.md reference: a skill holds SKILL.md and references/<name>.md files only",
        "references/orphan.md reference: SKILL.md never names references/orphan.md, so no run reads it",
      ]);
    });

    it("a pointer from another skill or the README names the skill, and is followed there", () => {
      rmSync(join(skill, "notes.md"));
      rmSync(join(skill, "references", "orphan.md"));
      writeFileSync(join(skill, "SKILL.md"), `${head}Read \`references/days.md\`, "Stop edits".\n`);
      const other = join(root, SKILLS_DIR, "trip-other");
      mkdirSync(other, { recursive: true });
      writeFileSync(join(other, "SKILL.md"), '---\nname: trip-other\ndescription: Another.\n---\nSee `.claude/skills/trip-sample/references/days.md`, "Stop edits", and `trip-sample` → `references/days.md`, "Missing".\n');
      writeFileSync(join(root, SKILLS_DIR, "trip-README.md"), "See `trip-sample` → `references/days.md`, \"Stop edits\". Not references/days.md alone.\n");
      expect(rules()).toEqual([
        "trip-README.md:1 reference: \"references/days.md\" names no skill: write `trip-<skill>` → `references/days.md`",
        'SKILL.md:5 reference: points to the section "Missing" of .claude/skills/trip-sample/references/days.md, which has no such heading',
      ]);
    });
  });
});
