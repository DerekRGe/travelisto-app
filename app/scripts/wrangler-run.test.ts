import { describe, expect, it } from "vitest";
import { wranglerArgs } from "./wrangler-run";

describe("wrangler-run: the deployment's own configuration", () => {
  const args = ["d1", "migrations", "apply", "DB", "--remote"];
  it("passes the arguments through when WRANGLER_CONFIG is not set", () => {
    expect(wranglerArgs(args, {})).toEqual(args);
    expect(wranglerArgs(args, { WRANGLER_CONFIG: "  " })).toEqual(args);
  });
  it("adds --config when it is set, and leaves a --config the caller gave", () => {
    expect(wranglerArgs(args, { WRANGLER_CONFIG: "wrangler.deploy.jsonc" })).toEqual([...args, "--config", "wrangler.deploy.jsonc"]);
    expect(wranglerArgs([...args, "--config", "x.jsonc"], { WRANGLER_CONFIG: "wrangler.deploy.jsonc" })).toEqual([...args, "--config", "x.jsonc"]);
  });
});
