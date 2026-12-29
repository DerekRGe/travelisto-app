// @vitest-environment jsdom
/** The local preview's device list and the choice of one (roadmap O.3). */
import { afterEach, describe, expect, it } from "vitest";
import { chooseDevice, deviceChoice, DEVICES, frameSize, parseChoice, sizeText } from "./dev-devices";

afterEach(() => chooseDevice(null));

describe("the device list", () => {
  it("has a unique id, a name and a real size for each device, phones included", () => {
    expect(new Set(DEVICES.map((d) => d.id)).size).toBe(DEVICES.length);
    for (const d of DEVICES) {
      expect(d.name, d.id).not.toBe("");
      expect(d.width, d.id).toBeGreaterThan(300);
      expect(d.height, d.id).toBeGreaterThan(250);
    }
    const names = DEVICES.map((d) => d.name).join("|");
    for (const n of ["Laptop", "iPhone SE", "iPhone 17 Pro Max", "Pixel", "Galaxy", "Surface Duo"]) expect(names).toContain(n);
    expect(DEVICES.find((d) => d.id === "laptop")).toMatchObject({ width: 1280, height: 800 });
  });

  it("swaps the sides when held sideways", () => {
    const phone = DEVICES.find((d) => d.id === "iphone-17-pro");
    if (!phone) throw new Error("no phone");
    expect(sizeText(frameSize(phone, false))).toBe("402×681");
    expect(sizeText(frameSize(phone, true))).toBe("681×402");
  });
});

describe("the remembered choice", () => {
  it("is none until chosen, then kept with its orientation, then none again", () => {
    expect(deviceChoice()).toBeNull();
    chooseDevice({ id: "surface-duo", landscape: true });
    expect(deviceChoice()).toEqual({ id: "surface-duo", landscape: true });
    expect(deviceChoice()).toBe(deviceChoice()); // stable while nothing changes
    chooseDevice(null);
    expect(deviceChoice()).toBeNull();
  });

  it("ignores a device that is gone and damaged text", () => {
    expect(parseChoice("nokia-3310:portrait")).toBeNull();
    expect(parseChoice("")).toBeNull();
    expect(parseChoice(null)).toBeNull();
    expect(parseChoice("pixel-10")).toEqual({ id: "pixel-10", landscape: false });
  });
});
