// @vitest-environment jsdom
/** One shared journal-activity resource: one request for many consumers, and nothing from an old account lands in the next. */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls: { resolve: (v: { new_posts: number; reactions: number; replies: number }) => void }[] = [];
vi.mock("./people-api", () => ({
  api: vi.fn(() => new Promise((resolve) => calls.push({ resolve: resolve as never }))),
}));

import { setJournalGeneration } from "./journal";
import { resetJournalActivity, useJournalActivity } from "./journal-social";
import { api } from "./people-api";

beforeEach(() => {
  calls.length = 0;
  vi.mocked(api).mockClear();
});
afterEach(() => resetJournalActivity());

describe("useJournalActivity", () => {
  it("two consumers make one request and see the same counts", async () => {
    const a = renderHook(() => useJournalActivity());
    const b = renderHook(() => useJournalActivity());
    expect(api).toHaveBeenCalledTimes(1);
    await act(async () => calls[0].resolve({ new_posts: 2, reactions: 1, replies: 0 }));
    await waitFor(() => expect(a.result.current.total).toBe(3));
    expect(b.result.current.total).toBe(3);
    a.unmount();
    b.unmount();
  });

  it("a slow answer for the old account that lands after a switch is ignored", async () => {
    setJournalGeneration(1);
    const view = renderHook(() => useJournalActivity());
    expect(api).toHaveBeenCalledTimes(1);
    const slowOld = calls[0];
    // The account changes: counts clear, and the new account asks again.
    setJournalGeneration(2);
    act(() => resetJournalActivity());
    expect(api).toHaveBeenCalledTimes(2);
    await act(async () => calls[1].resolve({ new_posts: 0, reactions: 0, replies: 4 }));
    await waitFor(() => expect(view.result.current.total).toBe(4));
    await act(async () => slowOld.resolve({ new_posts: 9, reactions: 9, replies: 9 }));
    expect(view.result.current.total).toBe(4);
    view.unmount();
  });
});
