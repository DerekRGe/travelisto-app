/**
 * Test helper: a heading is drawn in sentence case, not as eyebrow text (decided 2026-12-05). jsdom applies no stylesheet,
 * so this reads the element's classes and inline style: neither may upper-case it. e2e/routes.spec.ts checks the drawn page.
 */
import { expect } from "vitest";

export function expectSentenceCase(el: Element): void {
  const classes = el.getAttribute("class") ?? "";
  expect(classes).not.toMatch(/(^|\s)(eyebrow|uppercase)(\s|$)/);
  expect((el as HTMLElement).style.textTransform).toBe("");
}
