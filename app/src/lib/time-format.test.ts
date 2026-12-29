import { describe, expect, it } from "vitest";
import { clockTime, clockTime24, typedTime, viewerLocale } from "./time-format";

const at = Date.UTC(2027, 1, 9, 1, 14); // 14:14 in Faraway (NZDT, UTC+13)
const norm = (s: string) => s.replace(/[  ]/g, " ");

describe("clockTime in the reader's own format", () => {
  it("is 12-hour for the family's own places", () => {
    expect(norm(clockTime(at, "Pacific/Apia", "en-CA"))).toMatch(/^2:14 p\.m\.$/);
    expect(norm(clockTime(at, "Pacific/Apia", "en-AU"))).toBe("2:14 pm");
    expect(norm(clockTime(at, "Pacific/Apia", "en-US"))).toBe("2:14 PM");
    expect(norm(clockTime(at, "Pacific/Apia", "es-MX"))).toMatch(/^2:14 p\.\s?m\.$/);
  });
  it("is 24-hour where the locale uses it", () => {
    expect(clockTime(at, "Pacific/Apia", "en-GB")).toBe("14:14");
    expect(clockTime(at, "Pacific/Apia", "es-ES")).toBe("14:14");
  });
  it("converts to the zone asked for", () => {
    expect(norm(clockTime(at, "America/Regina", "en-AU"))).toBe("7:14 pm");
  });
  it("keeps a fixed 24-hour option", () => {
    expect(clockTime24(at, "Pacific/Apia")).toBe("14:14");
  });
});

describe("viewerLocale", () => {
  it("takes the browser's region when it speaks the app's language", () => {
    expect(viewerLocale("en-AU", ["fr-FR", "en-GB"])).toBe("en-GB");
    expect(viewerLocale("es-MX", ["es-ES", "en-US"])).toBe("es-ES");
  });
  it("falls back to the app's own locale", () => {
    expect(viewerLocale("en-AU", ["es-MX"])).toBe("en-AU");
    expect(viewerLocale("es-MX", ["es"])).toBe("es-MX");
    expect(viewerLocale("en-AU", [])).toBe("en-AU");
  });
});

describe("typedTime: a time as typed, as the plan keeps it", () => {
  it.each([
    ["1830", "18:30"],
    ["930", "09:30"],
    ["0930", "09:30"],
    ["18:30", "18:30"],
    ["18.30", "18:30"],
    ["18h30", "18:30"],
    ["18", "18:00"],
    ["9", "09:00"],
    ["6:30pm", "18:30"],
    ["6.30 PM", "18:30"],
    ["6pm", "18:00"],
    ["12am", "00:00"],
    ["12 p.m.", "12:00"],
    [" 7:05 ", "07:05"],
  ])("%s is %s", (typed, kept) => expect(typedTime(typed)).toBe(kept));
  it.each(["~18:00", "evening", "", "2460", "25:00", "13pm", "18:7", "6m", "6p", "6 p", "6  pm", "18 30"])("%s is left as typed", (typed) => expect(typedTime(typed)).toBe(typed.trim()));
});
