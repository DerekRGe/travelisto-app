import { describe, expect, it } from "vitest";
import { parsePlace, RESUME_WINDOW_MS, resumeTarget } from "./resume";

const NOW = 1_800_000_000_000;
const place = (path: string, ago = 60_000, y = 0) => ({ path, y, at: NOW - ago });
const at = (launch: string, p: ReturnType<typeof place> | null, standalone = true) => resumeTarget({ launch, place: p, now: NOW, standalone });

describe("reopening the installed app where it was left", () => {
  it("goes back to the last page when the app starts at Home a few minutes later", () => {
    expect(at("/", place("/spend?tab=all#x", 5 * 60_000, 420))).toEqual({ path: "/spend?tab=all#x", y: 420, at: NOW - 5 * 60_000 });
  });

  it("starts at Home after the window has passed", () => {
    expect(at("/", place("/spend", RESUME_WINDOW_MS + 1))).toBeNull();
    expect(at("/", place("/spend", RESUME_WINDOW_MS))).not.toBeNull();
  });

  it("leaves a start that names its own page alone: a notification, a shortcut or a link", () => {
    expect(at("/journal", place("/spend"))).toBeNull();
    expect(at("/?from=notification", place("/spend"))).toBeNull();
    expect(at("/?from=shortcut", place("/spend"))).toBeNull();
  });

  it("does nothing in a browser tab, which reloads its own address", () => {
    expect(at("/", place("/spend"), false)).toBeNull();
  });

  it("never reopens Home onto itself or the share sheet's landing page", () => {
    expect(at("/", place("/"))).toBeNull();
    expect(at("/", place("/share?x=1"))).toBeNull();
    expect(at("/", null)).toBeNull();
  });

  it("ignores a clock that went backwards", () => {
    expect(at("/", place("/spend", -5_000))).toBeNull();
  });

  it("reads only a well-formed address on this site", () => {
    expect(parsePlace(JSON.stringify({ path: "/days", y: 12, at: 5 }))).toEqual({ path: "/days", y: 12, at: 5 });
    expect(parsePlace(JSON.stringify({ path: "//evil.example", at: 5 }))).toBeNull();
    expect(parsePlace(JSON.stringify({ path: "https://evil.example", at: 5 }))).toBeNull();
    expect(parsePlace(JSON.stringify({ path: "/days" }))).toBeNull();
    expect(parsePlace("not json")).toBeNull();
    expect(parsePlace(null)).toBeNull();
    expect(parsePlace(JSON.stringify({ path: "/days", y: -3, at: 5 }))?.y).toBe(0);
  });
});
