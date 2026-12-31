// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { toast, useToasts } from "./toast";

afterEach(() => vi.useRealTimers());
const shown = () => renderHook(() => useToasts()).result.current.map((x) => x.message);

describe("toasts about one thing", () => {
  it("the newer takes the older one's place, so there is one Undo for a stop; others stay", () => {
    vi.useFakeTimers();
    toast({ message: "Another stop", about: "stop:b" });
    toast({ message: "Marked as went.", about: "stop:a" });
    toast({ message: "Mark removed.", about: "stop:a" });
    toast("Saved");
    expect(shown()).toEqual(["Another stop", "Mark removed.", "Saved"]);
    vi.advanceTimersByTime(20_000);
    expect(shown()).toEqual([]);
  });
});
