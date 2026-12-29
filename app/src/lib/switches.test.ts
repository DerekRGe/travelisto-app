/** useSwitch's rule (roadmap O.11): the Worker's answer for this trip when the app has it, else the release alone. */
import { describe, expect, it } from "vitest";
import type { SwitchList } from "@/shared/switches";
import { switchFromStates } from "./switches";

const LIST: SwitchList = { "new-map": { release: "1.2", what: "A new route map" } };

describe("switchFromStates", () => {
  it("follows the Worker's answer: on early for this trip, or in the preview, before the release", () => {
    expect(switchFromStates("new-map", { "new-map": true }, LIST, "1.1.0")).toBe(true);
    expect(switchFromStates("new-map", { "new-map": false }, LIST, "1.1.0")).toBe(false);
  });

  it("with no answer yet, or from a Worker that sends none, is on only once the release is out", () => {
    expect(switchFromStates("new-map", undefined, LIST, "1.1.0")).toBe(false);
    expect(switchFromStates("new-map", {}, LIST, "1.2.0")).toBe(true);
  });

  it("is off for a switch that is not declared, even if an older answer still names it", () => {
    expect(switchFromStates("gone", { gone: true }, LIST, "1.1.0")).toBe(false);
  });
});
