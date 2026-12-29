/**
 * How many servers a browser run starts (e2e/servers.ts). e2e/servers.spec.ts checks that each worker reaches its own server, but
 * it reads the count from the same function, so a count that fell back to one would leave it nothing to compare. The count is pinned here.
 */
import { describe, expect, it } from "vitest";
import { assertOwnServer } from "../e2e/account-language";
import { serverCount, serverIndex, workerCount } from "../e2e/servers";

describe("servers for a browser run", () => {
  it("a developer's run has two workers and a server for each", () => {
    expect([workerCount({}), serverCount({})]).toEqual([2, 2]);
  });

  it("the nightly run (CI, with E2E_WORKERS) has a server for each worker, and each worker reaches its own", () => {
    const nightly = { CI: "true", E2E_WORKERS: "2" };
    expect([workerCount(nightly), serverCount(nightly)]).toEqual([2, 2]);
    expect([0, 1].map((worker) => serverIndex({ ...nightly, TEST_PARALLEL_INDEX: String(worker) }))).toEqual([0, 1]);
  });

  it("CI with no E2E_WORKERS shares one server, since the worker count is not known when the config loads", () => {
    expect(serverCount({ CI: "true" })).toBe(1);
    expect(serverIndex({ CI: "true", TEST_PARALLEL_INDEX: "3" })).toBe(0);
  });

  it("a journey that saves the account's language refuses to start where workers share a server, and says how to fix it", () => {
    expect(() => assertOwnServer(4, serverCount({ CI: "true" }))).toThrow(/needs a server of its own.*E2E_WORKERS/s);
    expect(() => assertOwnServer(2, serverCount({ CI: "true", E2E_WORKERS: "2" }))).not.toThrow();
    expect(() => assertOwnServer(1, serverCount({ CI: "true" }))).not.toThrow();
  });
});
