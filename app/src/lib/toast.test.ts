import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dismissToast, pauseToast, resumeToast, toast } from "./toast";

/** The toasts on screen: the store read outside React (its hook, with useSyncExternalStore reading straight through). */
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useSyncExternalStore: (_sub: unknown, get: () => { id: number }[]) => get(),
}));
const { useToasts: readToasts } = await import("./toast");
const ids = () => readToasts().map((x) => x.id);

beforeEach(() => {
  vi.useFakeTimers();
  for (const id of ids()) dismissToast(id);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("toast timing", () => {
  it("disappears on its own", () => {
    const id = toast.success("Saved");
    vi.advanceTimersByTime(3_300);
    expect(ids()).not.toContain(id);
  });

  it("waits while touched, hovered or focused, then carries on", () => {
    const id = toast.success("Vote saved.", { label: "Undo", onClick: () => {} });
    vi.advanceTimersByTime(5_000);
    pauseToast(id);
    vi.advanceTimersByTime(60_000);
    expect(ids()).toContain(id);
    resumeToast(id);
    vi.advanceTimersByTime(1_000);
    expect(ids()).toContain(id);
    vi.advanceTimersByTime(1_000);
    expect(ids()).not.toContain(id);
  });
});

describe("toasts about one thing", () => {
  it("the newer takes the older one's place, so there is one Undo for a stop; others stay", () => {
    toast({ message: "Another stop", about: "stop:b" });
    toast({ message: "Marked as went.", about: "stop:a" });
    toast({ message: "Mark removed.", about: "stop:a" });
    toast("Saved");
    expect(readToasts().map((x) => x.message)).toEqual(["Another stop", "Mark removed.", "Saved"]);
    vi.advanceTimersByTime(20_000);
    expect(readToasts()).toEqual([]);
  });
});
