// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetDrafts, useDraft } from "./drafts";

const stored = (key: string) => {
  const raw = localStorage.getItem(`fx27:draft:${key}`);
  return raw ? (JSON.parse(raw) as { values: unknown }).values : undefined;
};
const seed = (key: string, values: unknown, at = Date.now()) => localStorage.setItem(`fx27:draft:${key}`, JSON.stringify({ at, values }));

interface Props {
  text: string;
  dirty: boolean;
  enabled?: boolean;
}
const mount = (key: string, initial: Props) =>
  renderHook(({ text, dirty, enabled }: Props) => useDraft(key, { text }, { dirty, enabled }), { initialProps: initial });

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useDraft", () => {
  it("saves once loaded and the form has changes, and gives it back", () => {
    const { result, rerender } = mount("a", { text: "", dirty: false });
    act(() => void result.current.load());
    rerender({ text: "hello", dirty: true });
    expect(stored("a")).toEqual({ text: "hello" });

    const next = mount("a", { text: "", dirty: false });
    let found: unknown;
    act(() => {
      found = next.result.current.load();
    });
    expect(found).toEqual({ text: "hello" });
    expect(next.result.current.restored).toBe(true);
  });

  it("keeps drafts apart by key", () => {
    seed("a", { text: "one" });
    const { result } = mount("b", { text: "", dirty: false });
    let found: unknown = "unset";
    act(() => {
      found = result.current.load();
    });
    expect(found).toBeUndefined();
    expect(result.current.restored).toBe(false);
  });

  it("writes nothing before load, so leftovers of the last opening can't become a draft", () => {
    mount("a", { text: "left over", dirty: true });
    expect(stored("a")).toBeUndefined();
  });

  it("forgets a draft older than 7 days, and sweeps ones for other forms", () => {
    const old = Date.now() - 8 * 24 * 60 * 60 * 1000;
    seed("a", { text: "stale" }, old);
    seed("other", { text: "stale" }, old);
    const { result } = mount("a", { text: "", dirty: false });
    let found: unknown = "unset";
    act(() => {
      found = result.current.load();
    });
    expect(found).toBeUndefined();
    expect(stored("a")).toBeUndefined();
    expect(stored("other")).toBeUndefined();
  });

  it("clear removes it and the values still on screen aren't saved again", () => {
    const { result, rerender } = mount("a", { text: "", dirty: false });
    act(() => void result.current.load());
    rerender({ text: "sent", dirty: true });
    act(() => result.current.clear());
    expect(stored("a")).toBeUndefined();
    rerender({ text: "sent", dirty: true });
    expect(stored("a")).toBeUndefined();
    rerender({ text: "sent again", dirty: true });
    expect(stored("a")).toEqual({ text: "sent again" });
  });

  it("stays while a restored draft is unchanged, and goes when a form with no draft is emptied", () => {
    seed("a", { text: "kept" });
    const restored = mount("a", { text: "", dirty: false });
    act(() => void restored.result.current.load());
    restored.rerender({ text: "kept", dirty: false });
    expect(stored("a")).toEqual({ text: "kept" });

    const typed = mount("b", { text: "", dirty: false });
    act(() => void typed.result.current.load());
    typed.rerender({ text: "x", dirty: true });
    expect(stored("b")).toEqual({ text: "x" });
    typed.rerender({ text: "", dirty: false });
    expect(stored("b")).toBeUndefined();
  });

  it("stops saving while closed", () => {
    const { result, rerender } = mount("a", { text: "", dirty: false, enabled: true });
    act(() => void result.current.load());
    rerender({ text: "open", dirty: true, enabled: true });
    rerender({ text: "after close", dirty: true, enabled: false });
    expect(stored("a")).toEqual({ text: "open" });
  });

  it("forgetDrafts empties them all", () => {
    seed("a", { text: "1" });
    seed("b", { text: "2" });
    localStorage.setItem("fx27:quote-currency", "CNY");
    forgetDrafts();
    expect(localStorage.getItem("fx27:draft:a")).toBeNull();
    expect(localStorage.getItem("fx27:quote-currency")).toBe("CNY");
  });
});
