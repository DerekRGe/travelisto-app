import { describe, expect, it } from "vitest";
import { showsImage, wantsLogo, wantsPhoto } from "./photos";

describe("wantsPhoto", () => {
  it("gives sights, food, shows, shops and areas a photo", () => {
    expect(wantsPhoto({ kind: "sight", ref: "bj-mutianyu" }, { file: "experiences", kind: "sight" })).toBe(true);
    expect(wantsPhoto({ kind: "meal", ref: "bj-kings-joy" }, { file: "restaurants" })).toBe(true);
    expect(wantsPhoto({ kind: "shopping", ref: "sh-pop-mart" }, { file: "shopping", kind: "store" })).toBe(true);
    expect(wantsPhoto({ kind: "free", ref: "pl-houhai" }, { file: "places", kind: "area" })).toBe(true);
    expect(wantsPhoto({ kind: "activity", ref: "cq-yangtze-cable-car" }, { file: "experiences", kind: "activity" })).toBe(true);
  });
  it("leaves getting there as an icon row", () => {
    expect(wantsPhoto({ kind: "transport", ref: "tr-bj-xa-hsr" }, { file: "transport", kind: "hsr" })).toBe(false);
    expect(wantsPhoto({ kind: "transport", ref: "pl-pek" }, { file: "places", kind: "airport" })).toBe(false);
    expect(wantsPhoto({ kind: "sight", ref: "pl-x" }, { file: "places", kind: "station" })).toBe(false);
    expect(wantsPhoto({ kind: "activity", ref: "bj-mutianyu-driver" }, { file: "experiences", kind: "driver" })).toBe(false);
    expect(wantsPhoto({ kind: "hotel", ref: "bj-peking-yard" }, { file: "hotels" })).toBe(false);
    expect(wantsPhoto({ kind: "meal" }, undefined)).toBe(false);
  });
});

describe("logos", () => {
  it("shows a logo on any stop with an item, a flight included", () => {
    expect(showsImage({ kind: "transport", ref: "tr-pvg-mel-cx367" }, { file: "transport", kind: "flight" }, "logo")).toBe(true);
    expect(showsImage({ kind: "shopping", ref: "sh-adidas-nje800" }, { file: "shopping", kind: "store" }, "logo")).toBe(true);
    expect(showsImage({ kind: "meal" }, undefined, "logo")).toBe(false);
  });
  it("still keeps photos off getting there", () => {
    expect(showsImage({ kind: "transport", ref: "tr-pvg-mel-cx367" }, { file: "transport", kind: "flight" }, "photo")).toBe(false);
    expect(showsImage({ kind: "transport", ref: "tr-pvg-mel-cx367" }, { file: "transport", kind: "flight" }, undefined)).toBe(false);
  });
  it("asks for an operator logo on flights and trains, not on transfers", () => {
    expect(wantsLogo({ kind: "transport", ref: "tr-pvg-mel-cx367" }, { file: "transport", kind: "flight" })).toBe(true);
    expect(wantsLogo({ kind: "transport", ref: "tr-bj-xa-hsr" }, { file: "transport", kind: "hsr" })).toBe(true);
    expect(wantsLogo({ kind: "transport", ref: "tr-sh-taxi" }, { file: "transport", kind: "taxi" })).toBe(false);
    expect(wantsLogo({ kind: "sight", ref: "bj-mutianyu" }, { file: "experiences", kind: "sight" })).toBe(false);
  });
});
