// @vitest-environment jsdom
/** The local preview's accessibility previews (roadmap O.3): remembered, applied to the page, and the motion override honoured only under the dev gate. */
import { readFileSync } from "node:fs";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_PREFS, activePrefs, applyPrefs, devPrefs, filterFor, parsePrefs, setDevPrefs, startDevPrefs } from "./dev-prefs";
import { motionForced, prefersReducedMotion, useReducedMotion } from "./reduce-motion";
import { bootDevTools } from "./dev-tools";
import { t } from "@/i18n";

const words = { text: t.dev.textSummary, motion: t.dev.motionOn, vision: t.dev.vision };

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => {
  applyPrefs(document, null);
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("the saved preferences", () => {
  it("are the normal setting until chosen, then kept, and damaged text is the normal setting", () => {
    expect(devPrefs()).toEqual(DEFAULT_PREFS);
    setDevPrefs({ text: 150 });
    setDevPrefs({ vision: "tritanopia" });
    expect(devPrefs()).toEqual({ text: 150, motion: false, vision: "tritanopia" });
    expect(parsePrefs("{nope")).toEqual(DEFAULT_PREFS);
    expect(parsePrefs(JSON.stringify({ text: 175, motion: "yes", vision: "x" }))).toEqual(DEFAULT_PREFS);
  });
});

describe("applying them to a page", () => {
  it("scales the root font, forces reduced motion and filters the page, and takes all of it off again", () => {
    const root = document.documentElement;
    applyPrefs(document, { text: 200, motion: true, vision: "protanopia" });
    expect(root.style.fontSize).toBe("200%");
    expect(root.dataset.reduceMotion).toBe("reduce");
    expect(root.style.filter).toContain("#dev-vision-protanopia");
    expect(document.querySelectorAll("#dev-vision-filters filter")).toHaveLength(3);
    applyPrefs(document, null);
    expect(root.style.fontSize).toBe("");
    expect(root.dataset.reduceMotion).toBeUndefined();
    expect(root.style.filter).toBe("");
  });

  it("has a filter for each colour vision choice", () => {
    expect(filterFor("none")).toBe("");
    expect(filterFor("greyscale")).toBe("grayscale(1)");
    expect(filterFor("deuteranopia")).toBe("url(#dev-vision-deuteranopia)");
  });

  it("is applied to the page by startDevPrefs, and removed when it stops", () => {
    setDevPrefs({ text: 125 });
    const stop = startDevPrefs();
    expect(document.documentElement.style.fontSize).toBe("125%");
    setDevPrefs({ text: 150 });
    expect(document.documentElement.style.fontSize).toBe("150%");
    stop();
    expect(document.documentElement.style.fontSize).toBe("");
  });
});

describe("the summary words", () => {
  it("say nothing when everything is normal, and what is set otherwise", () => {
    expect(activePrefs(DEFAULT_PREFS, words)).toEqual([]);
    expect(activePrefs({ text: 150, motion: true, vision: "greyscale" }, words)).toEqual(["Text 150%", "Reduced motion", "Greyscale"]);
  });
});

describe("the reduced-motion override", () => {
  const forceOnThePage = () => {
    document.documentElement.dataset.reduceMotion = "reduce";
  };

  it("is ignored where there are no developer tools, even if the page carries the attribute", () => {
    forceOnThePage();
    expect(motionForced()).toBe(false);
    expect(prefersReducedMotion()).toBe(false);
  });

  it("is honoured where the Worker allows the developer tools, beside the system setting", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ today: null, as: null, accounts: [] }))));
    await bootDevTools("localhost");
    expect(motionForced()).toBe(false);
    forceOnThePage();
    expect(motionForced()).toBe(true);
    expect(prefersReducedMotion()).toBe(true);
  });
});

describe("the hook the map's flight pulse depends on", () => {
  it("changes when the override is toggled, so an effect that lists it restarts or cancels", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ today: null, as: null, accounts: [] }))));
    await bootDevTools("localhost");
    const stop = startDevPrefs();
    const { result } = renderHook(() => useReducedMotion());
    expect(result.current).toBe(false);
    act(() => setDevPrefs({ motion: true }));
    expect(result.current).toBe(true);
    act(() => setDevPrefs({ motion: false }));
    expect(result.current).toBe(false);
    stop();
  });
});

describe("the stylesheet", () => {
  it("repeats each reduced-motion block for the override (add a rule to both)", () => {
    const css = readFileSync("src/index.css", "utf8");
    // The eight media blocks of the app, and the one block that mirrors them under data-reduce-motion.
    expect(css.match(/@media \(prefers-reduced-motion: reduce\) \{/g)).toHaveLength(8);
    expect(css).toContain(':root[data-reduce-motion="reduce"] {');
  });
});
