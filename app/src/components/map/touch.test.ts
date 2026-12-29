// @vitest-environment jsdom
/**
 * Every map mark is a 44 px target with a number of 12 px or more (roadmap D.11; S-F30, T4). The pins themselves need a
 * browser to measure (e2e/map-day.spec.ts measures the Map page's); here: the parts every map draws its marks with, the
 * stylesheet rules behind them, and that each map uses them.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { markerElement, PIN_NUMBER_PX, ROUTE_NUMBER, ROUTE_TARGET, TOUCH_PX } from "./touch";

const src = (p: string) => readFileSync(join(__dirname, "..", "..", p), "utf8");
const css = src("index.css");
/** The declarations of the first rule whose selector is exactly `selector`. */
const rule = (selector: string) => {
  const at = css.indexOf(`\n${selector} {`);
  expect(at, `${selector} in index.css`).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf("}", at));
};
const MAPS = ["components/map/MapView.tsx", "components/home/RouteHeroMap.tsx", "components/family/JourneyMap.tsx"];

describe("map marks: a 44 px touch area and no number under 12 px", () => {
  it("the Map page's marker is a 44 px button, the pin centred in it", () => {
    const el = markerElement();
    expect(el.tagName).toBe("BUTTON");
    expect(el.type).toBe("button");
    expect(el.classList.contains("map-marker")).toBe(true);
    const r = rule(".map-marker");
    expect(r).toContain(`width: ${TOUCH_PX}px`);
    expect(r).toContain(`height: ${TOUCH_PX}px`);
    expect(r).toMatch(/place-items: center/);
  });

  it("pins draw their numbers at 12 px", () => {
    expect(rule(".map-pin")).toMatch(new RegExp(`\\b${PIN_NUMBER_PX}px\\/1\\b`));
  });

  it("a route map's place is a 44 px target around a 24 px disc with a 12 px number, in px at any text size (roadmap D.18)", () => {
    expect(TOUCH_PX).toBe(44);
    expect(ROUTE_TARGET.split(" ")).toContain(`size-[${TOUCH_PX}px]`);
    expect(ROUTE_NUMBER.split(" ")).toEqual(expect.arrayContaining(["size-[24px]", `text-[${PIN_NUMBER_PX}px]`]));
  });

  it.each(MAPS)("%s draws its marks with these parts and no number smaller than 12 px", (file) => {
    const code = src(file);
    expect(code).toMatch(/from "(@\/components\/map|\.)\/touch"/);
    expect(code).not.toMatch(/text-\[(\d|1[01])px\]/);
    // A hand-made marker button would skip the 44 px box.
    expect(code).not.toContain('document.createElement("button")');
  });
});
