import { describe, expect, it } from "vitest";
import { pinProblems, readPins } from "./pins";

const SHA = "3d3c42e5aac5ba805825da76410c181273ba90b1";
const DIGEST = `sha256:${"a".repeat(64)}`;

describe("pins", () => {
  it("reads a pinned action and a pinned image, and ignores local workflows", () => {
    const pins = readPins({
      "a.yml": [`      - uses: actions/checkout@${SHA} # v7.0.1`, "    uses: ./.github/workflows/verify.yml", `      image: mcr.microsoft.com/playwright:v1.63.0-noble@${DIGEST}`].join("\n"),
    });
    expect(pins).toEqual([
      { file: "a.yml", line: 1, kind: "action", name: "actions/checkout", pinned: SHA, tag: "v7.0.1" },
      { file: "a.yml", line: 3, kind: "image", name: "mcr.microsoft.com/playwright", pinned: DIGEST, tag: "v1.63.0-noble" },
    ]);
    expect(pinProblems(pins)).toEqual([]);
  });

  it("flags a tag, a branch, a missing comment and an image without a digest", () => {
    const pins = readPins({ "a.yml": ["- uses: actions/checkout@v7", `- uses: actions/setup-node@${SHA}`, "image: node:22"].join("\n") });
    expect(pinProblems(pins)).toEqual([
      "a.yml:1 actions/checkout: not pinned to a full commit SHA",
      "a.yml:1 actions/checkout: no tag comment",
      "a.yml:2 actions/setup-node: no tag comment",
      "a.yml:3 node:22: no sha256 digest",
    ]);
  });
});
