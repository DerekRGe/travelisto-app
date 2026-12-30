// @vitest-environment jsdom
/**
 * The tip that the two middle tabs have changed (lib/stage-note.ts) is a toast over the page, said once: it never takes room at the top
 * of Home, where it pushed down what does need an answer (decided 2026-12-30).
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PhaseMode } from "@/lib/phase";
import { installFixtureSettings } from "@/test/trip-settings";
import type { ContentMock, ContentResult, PeopleData, PeopleMock } from "@/test/typed-mocks";

const m = vi.hoisted(() => ({ mode: "after" as PhaseMode, people: { isTraveler: true, isFamily: false } as PeopleData }));
vi.mock("@/lib/people", async (orig) => ({ ...(await orig<typeof import("@/lib/people")>()), usePeople: () => m.people } satisfies PeopleMock));
vi.mock("@/lib/content", async (orig) => ({ ...(await orig<typeof import("@/lib/content")>()), useContent: () => ({ data: { days: [] } as never, status: "ready", reload: () => {} } satisfies ContentResult) } satisfies ContentMock));
vi.mock("@/lib/nav-phase", async (orig) => ({ ...(await orig<object>()), useNavMode: () => m.mode }));

installFixtureSettings();
const { StageNote } = await import("./Shell");
const { Toaster } = await import("@/components/Toaster");
const { readStage, writeStage } = await import("@/lib/stage-note");
const TIP = /^Welcome home\. Journal and Spend are now up front\./;

const show = () => {
  const { container } = render(<main><StageNote /></main>);
  render(<Toaster />);
  return container.querySelector("main")!;
};

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  m.mode = "after";
  m.people = { isTraveler: true, isFamily: false } as PeopleData;
});
afterEach(() => {
  act(() => void vi.runAllTimers());
  cleanup();
  vi.useRealTimers();
});

describe("the tip that the tabs have moved", () => {
  it("floats over the page and takes no room on it", () => {
    writeStage("trip");
    const main = show();
    expect(screen.getByText(TIP)).toBeTruthy();
    expect(main.innerHTML).toBe("");
  });

  it("is said once, and goes by itself or with Got it", () => {
    writeStage("trip");
    show();
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    act(() => void vi.advanceTimersByTime(1000));
    expect(readStage()).toBe("after");
    cleanup();
    show();
    expect(screen.queryByText(TIP)).toBeNull();
  });

  it("says nothing on a first visit, before the trip, or to a follower", () => {
    show();
    expect(screen.queryByRole("button", { name: "Got it" })).toBeNull();
    expect(readStage()).toBe("after");
    cleanup();
    m.mode = "planning";
    show();
    expect(screen.queryByRole("button", { name: "Got it" })).toBeNull();
    cleanup();
    writeStage("trip");
    m.mode = "after";
    m.people = { isTraveler: false, isFamily: true } as PeopleData;
    show();
    expect(screen.queryByRole("button", { name: "Got it" })).toBeNull();
  });
});
