/**
 * The Vitest config of a mutation run (stryker.config.json): vitest.config.ts less the tests that read source files as text.
 * Stryker rewrites every file it mutates, so such a test fails on the rewritten text before any mutant is tried, and the night
 * ends with nothing measured. A night that stops on a test of this kind names it: add it here (docs/development/testing.md,
 * "Mutation testing"). Found on 2026-12-29 by a dry run with every file of the four areas mutated.
 */
import { configDefaults, defineConfig, type TestProjectInlineConfiguration } from "vitest/config";
import base from "./vitest.config";

export const SOURCE_READERS = ["scripts/people-guard.test.ts", "scripts/test-audit.test.ts", "src/lib/log.contract.test.ts", "worker/log.contract.test.ts"];

const projects = (base.test?.projects ?? []) as TestProjectInlineConfiguration[];

export default defineConfig({
  ...base,
  test: { ...base.test, projects: projects.map((p) => ({ ...p, test: { ...p.test, exclude: [...(p.test?.exclude ?? configDefaults.exclude), ...SOURCE_READERS] } })) },
});
