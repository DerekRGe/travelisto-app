import fs from "node:fs";
import path from "node:path";
import Papa from "papaparse";
import { describe, expect, it } from "vitest";
import { addMinutes, durationMinutes, minutesBetween } from "./duration";
import { contentRoot } from "../../scripts/content-root";

describe("durationMinutes: a row's `duration` as minutes", () => {
  it.each([
    ["30m", 30],
    ["45m", 45],
    ["75m", 75],
    ["1h", 60],
    ["~1h", 60],
    ["1h15", 75],
    ["1.5h", 90],
    ["2h", 120],
    ["3h", 180],
    ["3.5h", 210],
    ["4h", 240],
    ["1-1.5h", 75],
    ["1-2h", 90],
    ["1.5-2h", 105],
    ["~1.5-2h", 105],
    ["2-3h", 150],
    ["2.5-3h", 165],
    ["3-4h", 210],
    ["~2h raft; 4-5h day", 120],
    ["~4h + transfers", 240],
    ["half day", 240],
    ["half day from Hillmouth", 240],
    ["full day", 480],
    ["full day from Hillmouth", 480],
    ["up to 10h (08:00 pickup)", 600],
    ["45 min", 45],
    ["2 hours", 120],
  ])("%s → %i", (text, min) => {
    expect(durationMinutes(text)).toBe(min);
  });

  it.each([
    ["about 1–1½ h", 75],
    ["1½ h", 90],
    ["1–2 h including the ride", 90],
  ])("%s → %i minutes", (text, min) => {
    expect(durationMinutes(text)).toBe(min);
  });

  it.each([[""], [undefined], ["~1h each way"], ["varies"], ["see notes"]])("%s → nothing", (text) => {
    expect(durationMinutes(text)).toBeUndefined();
  });

  it("reads every duration in data/experiences.csv except a journey", () => {
    const csv = fs.readFileSync(path.join(contentRoot(), "data/experiences.csv"), "utf8");
    const rows = Papa.parse<Record<string, string>>(csv, { header: true, skipEmptyLines: true }).data.filter((r) => r.duration);
    expect(rows.length).toBeGreaterThan(4);
    const unread = rows.filter((r) => durationMinutes(r.duration) === undefined).map((r) => r.duration);
    expect(unread.every((d) => /each way/.test(d))).toBe(true);
  });
});

describe("clock arithmetic", () => {
  it("adds minutes, inside the day", () => {
    expect(addMinutes("13:30", 90)).toBe("15:00");
    expect(addMinutes("23:00", 120)).toBe("23:55");
    expect(addMinutes("evening", 60)).toBeUndefined();
  });
  it("minutes between two clock times", () => {
    expect(minutesBetween("13:00", "18:00")).toBe(300);
    expect(minutesBetween("13:00", undefined)).toBeUndefined();
  });
});
