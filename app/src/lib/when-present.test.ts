// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { whenPresent } from "./when-present";

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("whenPresent", () => {
  it("acts at once when the target already exists", () => {
    document.body.innerHTML = '<div id="x"></div>';
    const act = vi.fn();
    whenPresent(() => document.getElementById("x"), act);
    expect(act).toHaveBeenCalledTimes(1);
  });

  it("acts when delayed content arrives, once, however late", async () => {
    const act = vi.fn();
    whenPresent(() => document.getElementById("late"), act);
    expect(act).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 700)); // longer than the old 400 ms guess
    const el = document.createElement("div");
    el.id = "late";
    document.body.append(el);
    await vi.waitFor(() => expect(act).toHaveBeenCalledWith(el));
    document.body.append(document.createElement("p"));
    await Promise.resolve();
    expect(act).toHaveBeenCalledTimes(1);
  });

  it("gives up when the target never comes, and cancel stops it", async () => {
    vi.useFakeTimers();
    const act = vi.fn();
    whenPresent(() => document.getElementById("never"), act, 1000);
    const cancelled = whenPresent(() => document.getElementById("never2"), act, 1000);
    cancelled();
    vi.advanceTimersByTime(1500);
    vi.useRealTimers();
    const el = document.createElement("div");
    el.id = "never";
    document.body.append(el);
    await Promise.resolve();
    expect(act).not.toHaveBeenCalled();
  });
});
