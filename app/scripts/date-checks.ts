/**
 * Date consistency checks for the plan, run on a plan folder (rules and how to fix a failure: docs/date-consistency.md).
 *
 * The checks themselves are pure and work on a `PlanSource` (src/shared/plan/date-checks.ts): the Worker runs them on a trip's
 * plan tables. This file reads a folder with `readPlanFolder`, hands the source to them, and keeps the one thing a source does
 * not carry: where each page's body starts in its file, so a message says `trip/overview.md:57` as the file shows it.
 */
import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import {
  type BodyOffsets,
  collectLines as collectSourceLines,
  type DateReport,
  type Line,
  retiredFacts as retiredSourceFacts,
  runDateChecks as runSourceChecks,
  structureErrors as sourceStructureErrors,
} from "../src/shared/plan/date-checks";
import type { PlanSource } from "../src/shared/plan/source";
import { readPlanFolder } from "./plan-folder";

export { findDates } from "../src/shared/plan/date-checks";

/** Lines of front matter before each page's and day's body, read from the files (a source keeps the body only). */
export function bodyOffsets(repo: string, source: PlanSource): BodyOffsets {
  const out = new Map<string, number>();
  for (const file of [...source.pages.map((p) => p.path), ...source.days.map((d) => `itinerary/days/${d.name}`)]) {
    const raw = fs.readFileSync(path.join(repo, file), "utf8");
    const { content } = matter(raw);
    if (raw.endsWith(content)) out.set(file, raw.slice(0, raw.length - content.length).split("\n").length - 1);
  }
  return out;
}

/** Every date check on a plan folder. Pass the source when the caller has read it already. */
export function runDateChecks(repo: string, source: PlanSource = readPlanFolder(repo)): DateReport {
  return runSourceChecks(source, bodyOffsets(repo, source));
}

export function collectLines(repo: string, source: PlanSource = readPlanFolder(repo)): Line[] {
  return collectSourceLines(source, bodyOffsets(repo, source));
}

export function structureErrors(repo: string, source: PlanSource = readPlanFolder(repo)): string[] {
  return sourceStructureErrors(source);
}

export function retiredFacts(repo: string, errors: string[], source: PlanSource = readPlanFolder(repo)) {
  return retiredSourceFacts(source, errors);
}
