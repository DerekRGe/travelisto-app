/** The dev server a preview starts is owned from the moment it exists (scripts/preview-child.ts), tested with a fake child process. */
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { PreviewStopped, stopChild, superviseChild } from "./preview-child";

/** A child that exits `afterMs` after it is sent SIGTERM (never, when `stubborn`: only SIGKILL ends it). */
function fakeChild(opts: { afterMs?: number; stubborn?: boolean } = {}) {
  const ee = new EventEmitter() as EventEmitter & { exitCode: number | null; signalCode: string | null; signals: string[]; kill: (s: string) => boolean };
  ee.exitCode = null;
  ee.signalCode = null;
  ee.signals = [];
  const end = (s: string) => {
    ee.signalCode = s;
    ee.emit("exit", null, s);
  };
  ee.kill = (s: string) => {
    ee.signals.push(s);
    if (s === "SIGKILL") end(s);
    else if (!opts.stubborn) setTimeout(() => end(s), opts.afterMs ?? 5);
    return true;
  };
  return ee as unknown as ChildProcess & { signals: string[] };
}

describe("stopChild", () => {
  it("resolves only after the child has exited", async () => {
    const child = fakeChild({ afterMs: 30 });
    await stopChild(child);
    expect(child.signalCode).toBe("SIGTERM");
  });

  it("kills a child that ignores SIGTERM, after the grace", async () => {
    const child = fakeChild({ stubborn: true });
    await stopChild(child, 20);
    expect(child.signals).toEqual(["SIGTERM", "SIGKILL"]);
  });

  it("signals nothing for a child that has already gone", async () => {
    const child = fakeChild();
    (child as { exitCode: number | null }).exitCode = 0;
    await stopChild(child);
    expect(child.signals).toEqual([]);
  });
});

describe("superviseChild", () => {
  it("stops the child, and waits for it, when a signal arrives while the work is still waiting", async () => {
    const child = fakeChild({ afterMs: 20 });
    const cancel = new AbortController();
    const result = superviseChild(child, cancel.signal, () => new Promise(() => {})).catch((e) => e);
    cancel.abort();
    const error = await Promise.race([result, new Promise((r) => setTimeout(() => r("still waiting"), 1000))]);
    expect(error).toBeInstanceOf(Error);
    // Not rejected before the child had gone: the signal that ended it is already recorded.
    expect(child.signalCode).toBe("SIGTERM");
  });

  it("stops a child whose signal came before the work began", async () => {
    const child = fakeChild();
    const cancel = new AbortController();
    cancel.abort();
    await expect(superviseChild(child, cancel.signal, async () => "ready")).rejects.toThrow(PreviewStopped);
    expect(child.signals).toEqual(["SIGTERM"]);
  });

  it("stops the child when the work fails, then rethrows", async () => {
    const child = fakeChild();
    await expect(superviseChild(child, undefined, async () => Promise.reject(new Error("health never answered")))).rejects.toThrow("health never answered");
    expect(child.signalCode).toBe("SIGTERM");
  });

  it("leaves a started child running, and stops it if the signal comes later", async () => {
    const child = fakeChild();
    const cancel = new AbortController();
    expect(await superviseChild(child, cancel.signal, async () => 7)).toBe(7);
    expect(child.signals).toEqual([]);
    cancel.abort();
    await new Promise((r) => setTimeout(r, 30));
    expect(child.signals).toEqual(["SIGTERM"]);
  });
});
