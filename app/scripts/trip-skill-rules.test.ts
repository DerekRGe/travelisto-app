/**
 * Issue 83: the rules a trip skill must keep are still in it (scripts/trip-skill-rules.ts), the triage skill says what a run
 * does with every kind of waiting work the Worker returns, and the routine's saved prompt (docs/development/routine-prompt.md) names
 * only skills that exist. These read the text only: they show a rule is there, not how a run acts on it.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PENDING_WORK } from "../src/shared/triage-pending";
import { REPO_ROOT } from "./trip-neutral";
import { KEPT_RULES } from "./trip-skill-rules";
import { SKILLS_DIR, tripSkillFiles } from "./trip-skills";

const SKILLS = join(REPO_ROOT, SKILLS_DIR);

describe("the rules a trip skill must keep", () => {
  it("each has its own id", () => {
    expect(new Set(KEPT_RULES.map((r) => r.id)).size).toBe(KEPT_RULES.length);
  });

  it.each(KEPT_RULES.map((r) => [r.id, r] as const))("%s", (_id, rule) => {
    const file = join(SKILLS, rule.file);
    expect(existsSync(file), `${SKILLS_DIR}/${rule.file} is gone. It held the rule "${rule.id}": ${rule.why} Move the rule and its entry in scripts/trip-skill-rules.ts together.`).toBe(true);
    const text = readFileSync(file, "utf8");
    const fix = `${SKILLS_DIR}/${rule.file} no longer carries the rule "${rule.id}". Why it exists: ${rule.why} Put the sentence back; to reword it, change its entry in scripts/trip-skill-rules.ts in the same commit (docs/development/trip-skills.md).`;
    expect(rule.has).not.toHaveLength(0);
    for (const re of rule.has) expect(text, `${fix} Missing: ${re}`).toMatch(re);
    // Only some rules name a sentence that must stay out, so there is no list to show non-empty: say which ones the text holds.
    expect((rule.hasNot ?? []).filter((re) => re.test(text)).map(String), `${fix} Must not say:`).toEqual([]);
  });
});

describe("trip-triage", () => {
  const entry = readFileSync(join(SKILLS, "trip-triage", "SKILL.md"), "utf8");

  it.each(PENDING_WORK)("SKILL.md says what a run does with `%s`", (key) => {
    expect(entry, `GET /triage/pending returns \`${key}\`, and trip-triage/SKILL.md never names it: say what a run does with it, or which reference file to read (docs/development/trip-skills.md).`).toContain(`\`${key}\``);
  });

  it("SKILL.md says when to read each of its reference files", () => {
    const refs = tripSkillFiles(REPO_ROOT).files.filter((f) => f.startsWith(`${SKILLS_DIR}/trip-triage/references/`)).map((f) => f.slice(`${SKILLS_DIR}/trip-triage/`.length));
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) expect(entry, `trip-triage/SKILL.md: give \`${ref}\` a row in the "Read it when" table, so a run knows what work needs it`).toMatch(new RegExp(`^\\| \`${ref}\` \\| \\S`, "m"));
  });
});

describe("the routine's saved prompt (docs/development/routine-prompt.md)", () => {
  const doc = readFileSync(join(REPO_ROOT, "docs", "development", "routine-prompt.md"), "utf8");
  const prompt = doc.match(/```text\n([\s\S]*?)\n```/)?.[1] ?? "";

  it("is there, and names no file inside a skill", () => {
    expect(prompt.length, "docs/development/routine-prompt.md: keep the prompt in one ```text block").toBeGreaterThan(100);
    // The prompt starts a skill; the skill says which of its files to read. A path inside a skill would go stale when the skill is split.
    expect(prompt, "the prompt should start skills by name, not name a file inside one").not.toMatch(/references\/|reference\.md|SKILL\.md/);
  });

  it("names only skills and files that exist", () => {
    const { skills } = tripSkillFiles(REPO_ROOT);
    const named = [...prompt.matchAll(/\/(trip-[a-z-]+)/g)].map((m) => m[1]).filter((s) => !s.endsWith("-README"));
    expect(named.length).toBeGreaterThan(0);
    for (const s of named) expect(skills, `the prompt runs /${s}, which is not a skill in ${SKILLS_DIR}`).toContain(s);
    expect([...prompt.matchAll(/\.claude\/[\w./-]+\.md/g)]).not.toHaveLength(0);
    for (const m of prompt.matchAll(/\.claude\/[\w./-]+\.md/g)) expect(existsSync(join(REPO_ROOT, m[0])), `the prompt names ${m[0]}, which does not exist`).toBe(true);
  });
});
