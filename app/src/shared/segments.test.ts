import { describe, expect, it } from "vitest";
import { layover, parseSegments } from "./segments";

describe("flight segments", () => {
  it("reads a connection with terminals and the connection time", () => {
    const s = parseSegments("CX134 MEL T2 08:40 → HKG T1 14:50; CX312 HKG T1 17:05 → PEK T3 20:30")!;
    expect(s.map((x) => [x.number, x.from, x.fromTerminal, x.depart, x.to, x.toTerminal, x.arrive, x.arriveDays])).toEqual([
      ["CX134", "MEL", "T2", "08:40", "HKG", "T1", "14:50", 0],
      ["CX312", "HKG", "T1", "17:05", "PEK", "T3", "20:30", 0],
    ]);
    expect(layover(s[0], s[1])).toBe("2h15");
  });

  it("counts overnight arrivals, explicit +1 and missing terminals", () => {
    const home = parseSegments("CX367 PVG T2 13:45 → HKG 16:45; CX135 HKG 19:05 → MEL T2 07:10")!;
    expect(home[1].arriveDays).toBe(1);
    expect(layover(home[0], home[1])).toBe("2h20");
    expect(parseSegments("AC29 YVR M 14:20 → PEK T3 18:20+1")![0]).toMatchObject({ fromTerminal: "M", arriveDays: 1 });
    expect(parseSegments("G87 BJW 08:00 -> XIY 12:30")![0].arriveDays).toBe(0);
  });

  it("reads one-letter terminals and +N day offsets counted from the leg's date, +0 included", () => {
    // Overnight at the first connection (00:45 after a 12:15 landing), landing two days after the leg's date.
    const out = parseSegments("AC2097 LIS T1 07:15 → YYZ M 12:15; AC35 YYZ M 00:45 → NRT I 08:45 +2; VA324 NRT D 10:55 → CTS T3 14:15")!;
    expect(out.map((x) => [x.from, x.fromTerminal, x.to, x.toTerminal, x.departDays, x.arriveDays])).toEqual([
      ["LIS", "T1", "YYZ", "M", 0, 0],
      ["YYZ", "M", "NRT", "I", 1, 2],
      ["NRT", "D", "CTS", "T3", 2, 2],
    ]);
    // Eastward over the date line: lands "before" it took off, the same day (+0); then home the next day (+1).
    const back = parseSegments("AC2795 CTS T3 12:00 → HND T2 13:25; AC38 HND T1 16:00 → YYZ M 12:15 +0; AC2096 YYZ M 17:50 → LIS T1 00:10 +1")!;
    expect(back.map((x) => [x.departDays, x.arriveDays])).toEqual([
      [0, 0],
      [0, 0],
      [0, 1],
    ]);
  });

  it("reads a written day on either end, the day before included, and says which days were written", () => {
    // West to east over the date line just after midnight: lands the day before the leg's date.
    expect(parseSegments("TT2 TBU 00:30 → HNL 10:45 -1")![0]).toMatchObject({ arriveDays: -1, arriveExplicit: true, departExplicit: false });
    // A connection that says the day it leaves, where the clocks alone would say the same day.
    const out = parseSegments("TT8 LIS 07:15 → YYZ 12:15; TT9 YYZ 13:00+1 → HND 17:00 +2")!;
    expect(out.map((x) => [x.departDays, x.departExplicit, x.arriveDays, x.arriveExplicit])).toEqual([
      [0, false, 0, false],
      [1, true, 2, true],
    ]);
    // An arrow written "->" straight after the time is still an arrow, not a day before.
    expect(parseSegments("G87 BJW 08:00-> XIY 12:30")![0]).toMatchObject({ departExplicit: false, arriveDays: 0 });
  });

  it("rejects anything else", () => {
    for (const bad of ["", "CX134 Faraway 08:40 → HKG 14:50", "CX134 MEL 25:40 → HKG 14:50", "CX134 MEL 08:40 HKG 14:50"]) expect(parseSegments(bad)).toBeNull();
  });
});
