/** The real build output (npm run content runs before the tests in `npm run build`): nothing private in the public files. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PRIVATE_FIELDS } from "../src/shared/plan-split";

const out = join(import.meta.dirname, "..", "public", "content");
describe.runIf(existsSync(join(out, "private.json")))("the built bundle", () => {
  const pub = readFileSync(join(out, "content.json"), "utf8") + readFileSync(join(out, "pages.json"), "utf8");
  it("has no private fields, budget pages or travelers-only lines in the public files", () => {
    expect(Object.values(PRIVATE_FIELDS).flat()).not.toHaveLength(0);
    for (const f of Object.values(PRIVATE_FIELDS).flat()) expect(pub).not.toContain(`"${f}":`);
    expect(pub).not.toMatch(/"slug":"(bookings|budget)\//);
    expect(pub).not.toContain("travelers-only");
    expect(pub).not.toContain("A$3,994");
  });
});
