import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

/**
 * The accessibility scan (roadmap O.16e): axe-core on the page as it is now, against WCAG 2.0 and 2.1 levels A and AA.
 * `expectAccessible(page, "where we are")` fails with one block per broken rule: its id, its impact, axe's help text and
 * link, and each element it found (the selector to look for, and what axe says to change about it).
 *
 * How to fix a finding: add the missing name, label, alt text or landmark; or, for contrast, use a text colour from the
 * look's roles on a surface in `READABLE` (src/shared/theme.ts; DESIGN.md -> The Readable Look Rule). Never a raw colour.
 *
 * Only what axe can decide is checked: it finds about a third of accessibility problems. Reading order, focus order and
 * what a screen reader says still need a person.
 */

/** One known finding that is allowed for now. `match` is a part of the element's selector as axe prints it, or of its opening tag. */
export interface Allowance {
  rule: string;
  match: string;
  /** Why it is allowed, and what ends it. */
  reason: string;
  /** The finding exists only on a window at least this wide (the pin names, on a laptop), so a narrower run cannot call it stale. */
  minWidth?: number;
  /** The finding depends on a layout that settles at its own pace (the map's pin labels), so a run that misses it does not call the entry stale. */
  intermittent?: true;
}

/**
 * Findings that are left alone on purpose. An entry that matches nothing in a run fails the run (`expectNoStaleAllowances`),
 * so a fixed problem takes its entry with it.
 */
export const ALLOWED: readonly Allowance[] = [
  {
    rule: "label-content-name-mismatch",
    match: 'class="trip-row"',
    reason:
      "A trip card's tile draws the trip's seal letters as SVG text (aria-hidden, decoration); axe counts them as visible text that the link's name 'Open <trip>' does not hold. Ends when the seal is drawn as a path, or the card's name is made from its text (src/portal/TripCard.tsx).",
  },
  {
    rule: "label-content-name-mismatch",
    match: 'class="next-trip"',
    reason: "The same seal letters on the next-trip card (src/portal/TripCard.tsx, NextTripCard).",
  },
  {
    rule: "label-content-name-mismatch",
    match: 'class="map-marker ',
    minWidth: 1024,
    intermittent: true,
    reason:
      "A map pin shows its number and its name twice, as the hover tip and as the beside label, both aria-hidden so a screen reader says the name once (src/components/map/MapView.tsx). Axe counts the hidden copies as visible text. Ends when the pin's visible text is one copy. Intermittent: axe flags it only while a label is placed beside a pin as it scans, and the labels are laid out again as the map settles.",
  },
];

const used = new Set<Allowance>();

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

export interface Finding {
  rule: string;
  impact: string;
  help: string;
  helpUrl: string;
  nodes: { selector: string; summary: string }[];
}

/** The scan itself: the findings on the page that no allowance covers. Exported for the helper's own test. */
export async function scan(page: Page, allowed: readonly Allowance[] = ALLOWED): Promise<Finding[]> {
  // Colours are read as drawn: a seal stamped in (`.seal`'s stamp-in) is still fading when a sheet has just opened, and axe would read the
  // half-faded colour. Wait for the finite animations of the moment to end first.
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime !== Number.POSITIVE_INFINITY).map((a) => a.finished.catch(() => undefined))));
  const result = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const findings: Finding[] = [];
  for (const v of result.violations) {
    const nodes = v.nodes
      .filter((n) => {
        const selector = n.target.join(" ");
        const hit = allowed.find((a) => a.rule === v.id && (selector.includes(a.match) || n.html.includes(a.match)));
        if (hit) used.add(hit);
        return !hit;
      })
      .map((n) => ({ selector: n.target.join(" "), summary: (n.failureSummary ?? "").split("\n").map((l) => l.trim()).filter((l) => l && !/^Fix (any|all) of the following:$/.test(l)).join("; ") }));
    if (nodes.length) findings.push({ rule: v.id, impact: v.impact ?? "unknown", help: v.help, helpUrl: v.helpUrl, nodes });
  }
  return findings;
}

/** The findings as the text a failing test shows. */
export function describeFindings(where: string, findings: Finding[]): string {
  const lines = [`${findings.reduce((n, f) => n + f.nodes.length, 0)} accessibility problem(s) on ${where}:`];
  for (const f of findings) {
    lines.push("", `  ${f.rule} (${f.impact}): ${f.help}`, `  ${f.helpUrl}`);
    for (const n of f.nodes.slice(0, 5)) lines.push(`    - ${n.selector}`, `      ${n.summary}`);
    if (f.nodes.length > 5) lines.push(`    ... and ${f.nodes.length - 5} more`);
  }
  return lines.join("\n");
}

/** Fails, with the readable list, when axe finds a problem on the page that is not in `ALLOWED`. */
export async function expectAccessible(page: Page, where: string): Promise<void> {
  const findings = await scan(page);
  // Soft: one run lists every page's problems, not only the first page's.
  expect.soft(findings.length, findings.length ? describeFindings(where, findings) : undefined).toBe(0);
}

/** Fails when an `ALLOWED` entry matched nothing in this worker's scans: the problem is fixed, so delete the entry. */
export function expectNoStaleAllowances(page: Page, allowed: readonly Allowance[] = ALLOWED): void {
  const width = page.viewportSize()?.width ?? 0;
  const stale = allowed.filter((a) => !used.has(a) && !a.intermittent && width >= (a.minWidth ?? 0)).map((a) => `${a.rule} at ${a.match} (${a.reason})`);
  expect(stale, `Allowed accessibility findings that no longer appear: delete them from ALLOWED in e2e/a11y.ts:\n${stale.join("\n")}`).toEqual([]);
}
