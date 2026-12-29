import { describe, expect, it } from "vitest";
import { wranglerRows } from "./wrangler-json";

const RESULT = JSON.stringify([{ results: [{ id: "t1" }], success: true }], null, 2);

describe("reading wrangler's JSON result", () => {
  it("reads a plain result", () => {
    expect(wranglerRows(RESULT)).toEqual([{ id: "t1" }]);
  });

  it("skips the progress lines wrangler prints before a result from the deployed database", () => {
    expect(wranglerRows(`├ Checking if file needs uploading\n│\n├ Uploading\n${RESULT}\n`)).toEqual([{ id: "t1" }]);
  });

  it("says what it saw when there is no result", () => {
    expect(() => wranglerRows("✘ [ERROR] not logged in")).toThrow(/no JSON result/);
  });
});
