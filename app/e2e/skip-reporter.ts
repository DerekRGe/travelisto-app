/**
 * Lists every skipped test at the end of a run, with the reason its `test.skip(condition, reason)` gave, grouped by reason.
 * Added beside the usual reporter in playwright.config.ts, so a skip is never silent: a clean run prints either "No skipped
 * tests" or each skip. (The evidence manifest, scripts/evidence.ts, records the same list for a recorded run.)
 * No spec skips by project any more: the two projects select by tag (playwright.config.ts), and scripts/test-audit.ts refuses such a
 * skip. What can still skip depends on the trip's data, and on the sandbox plan that is a failure (e2e/sandbox-guarantee.ts).
 * The photo journeys are not among them: e2e/prepare.ts seeds the photos, and the journeys fail if they are missing.
 */
import type { FullResult, Reporter, TestCase, TestResult } from "@playwright/test/reporter";

export default class SkipReporter implements Reporter {
  private skipped: { test: TestCase; reason: string }[] = [];

  onTestEnd(test: TestCase, result: TestResult): void {
    if (result.status !== "skipped") return;
    const note = test.annotations.find((a) => a.type === "skip" || a.type === "fixme");
    this.skipped.push({ test, reason: note?.description || "(no reason given)" });
  }

  onEnd(_result: FullResult): void {
    const out = (line: string): void => void process.stdout.write(`${line}\n`);
    if (this.skipped.length === 0) return out("\nNo skipped tests.");
    const byReason = new Map<string, string[]>();
    for (const { test, reason } of this.skipped) {
      const where = `${test.parent.project()?.name ?? "?"}: ${test.location.file.split("/e2e/").pop()}:${test.location.line} ${test.title}`;
      byReason.set(reason, [...(byReason.get(reason) ?? []), where]);
    }
    out(`\nSkipped tests: ${this.skipped.length}, for ${byReason.size} reason${byReason.size === 1 ? "" : "s"}`);
    for (const [reason, tests] of byReason) {
      out(`  ${tests.length} x ${reason}`);
      for (const t of tests) out(`      ${t}`);
    }
  }
}
