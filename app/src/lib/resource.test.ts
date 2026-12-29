import { describe, expect, it } from "vitest";
import { createResource } from "./resource";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("createResource", () => {
  it("does not let an older forced reload replace newer data", async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    let calls = 0;
    const resource = createResource(() => (++calls === 1 ? first.promise : second.promise));

    const older = resource.load();
    const newer = resource.load(true);
    second.resolve("new");
    await expect(newer).resolves.toBe("new");
    expect(resource.get()).toMatchObject({ status: "ready", data: "new" });

    first.resolve("old");
    await expect(older).resolves.toBe("old");
    expect(resource.get()).toMatchObject({ status: "ready", data: "new" });
  });

  it("ignores an obsolete failure after a newer request succeeds", async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    let calls = 0;
    const resource = createResource(() => (++calls === 1 ? first.promise : second.promise));

    const older = resource.load();
    const newer = resource.load(true);
    second.resolve("current");
    await newer;
    first.reject(new Error("obsolete"));
    await expect(older).rejects.toThrow("obsolete");

    expect(resource.get()).toEqual({ status: "ready", data: "current" });
  });
});
