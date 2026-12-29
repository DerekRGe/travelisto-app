/**
 * D.9 (W-F8, W-F29): on Budget, Spend and Decisions nothing that is not an action is drawn in the action colour. Their
 * actions are buttons (`.btn-primary` carries the colour itself), so no accent utility belongs in these files: "over
 * target" is a problem (mark and words in ink), owing money is words in ink, the most urgent group is ink with its mark.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const FILES = ["src/pages/BudgetPage.tsx", "src/pages/SpendPage.tsx", "src/pages/DecisionsPage.tsx", "src/components/finance/Dash.tsx"];

describe("the money pages keep the action colour for actions", () => {
  for (const file of FILES) {
    it(file, () => {
      const found = readFileSync(file, "utf8").match(/\b(?:text|bg|border|fill|stroke|from|to|decoration|outline|ring)-accent[\w/-]*/g) ?? [];
      // Fix: say it in words in ink (text-ink, text-ink-2), or as a problem (`problem`); the accent is for buttons only.
      expect(found, `${file} uses the action colour for something that is not an action`).toEqual([]);
    });
  }
});
