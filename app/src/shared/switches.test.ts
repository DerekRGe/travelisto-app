/**
 * Feature switches (roadmap O.11): each state a switch can be in, and the rule that a switch comes out one release after its own. The
 * declared list (SWITCHES) is checked against the current release here too, so this file fails when a switch is overdue for removal.
 */
import { describe, expect, it } from "vitest";
import pkg from "../../package.json";
import { RELEASE_VERSION, releaseOf } from "./release";
import { SWITCHES, type SwitchList, switchOn, switchProblems, switchStale, switchStates } from "./switches";

const LIST: SwitchList = {
  "new-map": { release: "1.2", what: "A new route map" },
  "old-feature": { release: "1.0", what: "Something long out" },
};
const at = (release: string, more: { tripEarly?: boolean; preview?: boolean } = {}) => ({ release, tripEarly: false, preview: false, ...more });

describe("the release version", () => {
  it("is app/package.json's version, MAJOR.MINOR.PATCH", () => {
    expect(RELEASE_VERSION).toBe(pkg.version);
    expect(releaseOf(RELEASE_VERSION)).not.toBeNull();
  });

  it("reads MAJOR.MINOR from a release, a tag's number or a pre-release, and nothing else", () => {
    expect(releaseOf("1.2")).toEqual({ major: 1, minor: 2 });
    expect(releaseOf("1.2.3")).toEqual({ major: 1, minor: 2 });
    expect(releaseOf("1.10.0-rc.1")).toEqual({ major: 1, minor: 10 });
    for (const bad of ["", "1", "v1.2.0", "1.2.x", "one.two"]) expect(releaseOf(bad), bad).toBeNull();
  });
});

describe("a switch's state", () => {
  it("is off on a deployed app before its release", () => {
    expect(switchOn("new-map", at("1.1.4"), LIST)).toBe(false);
    expect(switchOn("new-map", at("0.9.0"), LIST)).toBe(false);
  });

  it("is on from the release it ships in, and every release after", () => {
    expect(switchOn("new-map", at("1.2.0"), LIST)).toBe(true);
    expect(switchOn("new-map", at("1.2.7"), LIST)).toBe(true);
    expect(switchOn("new-map", at("1.10.0"), LIST)).toBe(true); // compared as numbers, not text
    expect(switchOn("new-map", at("2.0.0"), LIST)).toBe(true);
  });

  it("is on for one trip a platform admin turned it on for early", () => {
    expect(switchOn("new-map", at("1.1.0", { tripEarly: true }), LIST)).toBe(true);
  });

  it("is on in the local preview", () => {
    expect(switchOn("new-map", at("1.1.0", { preview: true }), LIST)).toBe(true);
  });

  it("is off for a name that is not declared, whatever else holds", () => {
    expect(switchOn("no-such-switch", at("9.9.9", { tripEarly: true, preview: true }), LIST)).toBe(false);
    expect(switchOn("toString", at("9.9.9", { preview: true }), LIST)).toBe(false);
  });

  it("is given for every declared switch at once, as /api/me serves it", () => {
    expect(switchStates({ release: "1.1.0", preview: false, early: new Set() }, LIST)).toEqual({ "new-map": false, "old-feature": true });
    expect(switchStates({ release: "1.1.0", preview: false, early: new Set(["new-map"]) }, LIST)).toEqual({ "new-map": true, "old-feature": true });
    expect(switchStates({ release: "0.9.0", preview: true, early: new Set() }, LIST)).toEqual({ "new-map": true, "old-feature": true });
  });
});

describe("a switch older than one release past its own", () => {
  it("is kept through the release after its own, and must go at the one after that", () => {
    expect(switchStale("1.2", "1.2.0")).toBe(false);
    expect(switchStale("1.2", "1.3.5")).toBe(false);
    expect(switchStale("1.2", "1.4.0")).toBe(true);
    expect(switchStale("1.1", "1.3.0")).toBe(true);
  });

  it("across a major: kept at the new major's first release, gone at its second", () => {
    expect(switchStale("1.7", "2.0.0")).toBe(false);
    expect(switchStale("1.7", "2.1.0")).toBe(true);
    expect(switchStale("1.7", "3.0.0")).toBe(true);
  });

  it("is named, with what to do, by the check", () => {
    expect(switchProblems(LIST, "1.3.0")).toEqual(["Switch old-feature shipped in 1.0; remove it and the code paths it guards (docs/hosting/releases.md)"]);
    expect(switchProblems(LIST, "1.4.0")).toEqual([
      "Switch new-map shipped in 1.2; remove it and the code paths it guards (docs/hosting/releases.md)",
      "Switch old-feature shipped in 1.0; remove it and the code paths it guards (docs/hosting/releases.md)",
    ]);
    expect(switchProblems(LIST, "1.1.0")).toEqual([]);
  });

  it("and a switch declared wrongly is named too", () => {
    const bad: SwitchList = { Bad_Name: { release: "1.2.0", what: " " } };
    expect(switchProblems(bad, "1.1.0")).toEqual([
      'Switch Bad_Name: a name is lower case words joined by "-"',
      'Switch Bad_Name: its release is MAJOR.MINOR, such as 1.2 (it is "1.2.0")',
      "Switch Bad_Name: say what it turns on",
    ]);
  });
});

describe("the declared switches", () => {
  // The check that holds the code to the rule: a switch past its time fails here with the sentence that says to remove it.
  it("are well formed, and none is older than one release past its own", () => {
    expect(switchProblems(SWITCHES, RELEASE_VERSION)).toEqual([]);
  });
});
