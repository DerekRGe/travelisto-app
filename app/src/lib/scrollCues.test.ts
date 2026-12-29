// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { updateScrollCue } from "./scrollCues";

const row = (scrollWidth: number, clientWidth: number, scrollLeft: number) => {
  const el = document.createElement("div");
  Object.defineProperties(el, { scrollWidth: { value: scrollWidth }, clientWidth: { value: clientWidth } });
  el.scrollLeft = scrollLeft;
  updateScrollCue(el);
  return el.getAttribute("data-more");
};

describe("updateScrollCue", () => {
  it("shows nothing when the row fits", () => expect(row(300, 300, 0)).toBeNull());
  it("cues only the right at the start", () => expect(row(600, 300, 0)).toBe("right"));
  it("cues both ends in the middle", () => expect(row(600, 300, 120)).toBe("left right"));
  it("drops the right cue at the end, so the last chip isn't faded", () => expect(row(600, 300, 300)).toBe("left"));
});
