// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DayPostmark, routePoints } from "./DayPostmark";

afterEach(cleanup);

describe("the postmark of a wrapped-up day", () => {
  it("fits the day's places into the picture, north up and west left", () => {
    const [a, b] = routePoints([{ lat: 38.8, lng: -9.5 }, { lat: 38.7, lng: -9.1 }]);
    expect(a[0]).toBeLessThan(b[0]);
    expect(a[1]).toBeLessThan(b[1]);
    for (const [x, y] of [a, b]) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(320);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(168);
    }
  });
  it("still has a line for a day with one place, or the same place twice", () => {
    const at = { lat: 38.8, lng: -9.5 };
    expect(routePoints([]).length).toBeGreaterThan(1);
    expect(routePoints([at, at])).toEqual(routePoints([]));
  });
  it("lands only when asked to, and is hidden from a screen reader, which has the words", () => {
    const { container, rerender } = render(<DayPostmark day="Day 4" place="Sintra" date="12 Feb" points={[]} lands={false} />);
    const svg = () => container.querySelector("svg")!;
    expect(svg().getAttribute("aria-hidden")).toBe("true");
    expect(svg().classList.contains("day-postmark-lands")).toBe(false);
    expect(svg().textContent).toBe("Day 4SINTRA12 Feb");
    rerender(<DayPostmark day="Day 4" date="12 Feb" points={[]} lands />);
    expect(svg().classList.contains("day-postmark-lands")).toBe(true);
    expect(svg().textContent).toBe("DAY 412 Feb");
  });
});
