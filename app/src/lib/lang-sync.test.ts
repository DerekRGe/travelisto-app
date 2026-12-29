// @vitest-environment jsdom
/**
 * Saving a picked language to the account (roadmap D.16, F9): a failure stays said until a save goes through, and with picks
 * made quickly only the last one counts, whatever order the answers come back in.
 */
import { describe, expect, it, vi } from "vitest";
import { saveLangToAccount } from "./lang-sync";

/** A save the test answers by hand. */
function deferred() {
  let ok: () => void = () => {};
  let fail: () => void = () => {};
  const promise = new Promise<void>((res, rej) => {
    ok = res;
    fail = () => rej(new Error("offline"));
  });
  return { promise, ok, fail };
}

/** The state as a component reads it. */
async function sync() {
  const { renderHook } = await import("@testing-library/react");
  const { useLangSync } = await import("./lang-sync");
  return renderHook(() => useLangSync()).result;
}

// Each test leaves the last save answered, so the next starts from a settled queue.

describe("saving the language to the account", () => {
  it("is saving until the account answers, then idle", async () => {
    const state = await sync();
    const d = deferred();
    const done = saveLangToAccount("es-MX", () => d.promise);
    await vi.waitFor(() => expect(state.current).toBe("saving"));
    d.ok();
    await done;
    await vi.waitFor(() => expect(state.current).toBe("idle"));
  });

  it("a failed save stays failed until one goes through", async () => {
    const state = await sync();
    await saveLangToAccount("es-MX", () => Promise.reject(new Error("offline")));
    await vi.waitFor(() => expect(state.current).toBe("failed"));
    const again = vi.fn(async () => {});
    await saveLangToAccount("es-MX", again);
    expect(again).toHaveBeenCalledWith("es-MX");
    await vi.waitFor(() => expect(state.current).toBe("idle"));
  });

  it("with two quick picks, the older answer cannot mark the newer pick saved or failed", async () => {
    const state = await sync();
    const first = deferred();
    const second = deferred();
    const save = vi.fn((l: string) => (l === "es-MX" ? first.promise : second.promise));
    void saveLangToAccount("es-MX", save);
    await vi.waitFor(() => expect(save.mock.calls).toEqual([["es-MX"]]));
    const done = saveLangToAccount("en", save);
    // One at a time, in order: the second is not sent while the first is on its way.
    await new Promise((r) => setTimeout(r, 0));
    expect(save.mock.calls).toEqual([["es-MX"]]);
    // The first goes through, late: the newer pick is still being saved, not "saved".
    first.ok();
    await vi.waitFor(() => expect(save.mock.calls).toEqual([["es-MX"], ["en"]]));
    expect(state.current).toBe("saving");
    second.fail();
    await done;
    await vi.waitFor(() => expect(state.current).toBe("failed"));
  });

  it("an older save that fails late says nothing of the newer pick, and a pick replaced before its turn is never sent", async () => {
    const state = await sync();
    const first = deferred();
    const save = vi.fn((l: string) => (save.mock.calls.length === 1 ? first.promise : Promise.resolve(void l)));
    void saveLangToAccount("es-MX", save);
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    void saveLangToAccount("en", save);
    const done = saveLangToAccount("es-MX", save);
    first.fail();
    await done;
    // "en" was replaced while it waited: the account ends on the last pick, with one write for it.
    expect(save.mock.calls).toEqual([["es-MX"], ["es-MX"]]);
    await vi.waitFor(() => expect(state.current).toBe("idle"));
  });
});
