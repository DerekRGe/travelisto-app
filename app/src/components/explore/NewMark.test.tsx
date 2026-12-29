// @vitest-environment jsdom
/** The "New" mark (NewMark.tsx): an option is seen when its mark has been on screen, once, and never just because it was drawn. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NewMark } from "./NewMark";

/** A stand-in for the browser's observer: the test says when the mark comes on screen. */
class FakeObserver {
  static all: FakeObserver[] = [];
  watched: Element[] = [];
  stopped = false;
  constructor(readonly tell: (entries: { isIntersecting: boolean }[]) => void) {
    FakeObserver.all.push(this);
  }
  observe(el: Element) {
    this.watched.push(el);
  }
  disconnect() {
    this.stopped = true;
  }
}

afterEach(() => {
  cleanup();
  FakeObserver.all = [];
  vi.unstubAllGlobals();
});

describe("the New mark", () => {
  it("says the option was seen when the mark comes on screen, once; drawn out of sight, it says nothing", () => {
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    const onSeen = vi.fn();
    render(<NewMark onSeen={onSeen} />);
    const [io] = FakeObserver.all;
    expect(io.watched).toEqual([screen.getByText("New")]);
    // Drawn, but below the fold or in a closed group: not seen.
    io.tell([{ isIntersecting: false }]);
    expect(onSeen).not.toHaveBeenCalled();
    io.tell([{ isIntersecting: true }]);
    expect(onSeen).toHaveBeenCalledTimes(1);
    expect(io.stopped).toBe(true);
  });

  it("a card that is never drawn never says so: there is no mark to come on screen", () => {
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    const onSeen = vi.fn();
    const { unmount } = render(<NewMark onSeen={onSeen} />);
    unmount(); // a filter took the card away before it was scrolled to
    expect(FakeObserver.all[0].stopped).toBe(true);
    expect(onSeen).not.toHaveBeenCalled();
  });

  it("in a browser that cannot say what is on screen, drawn counts as seen", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const onSeen = vi.fn();
    render(<NewMark onSeen={onSeen} />);
    expect(onSeen).toHaveBeenCalledTimes(1);
  });
});
