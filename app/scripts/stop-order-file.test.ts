import { describe, expect, it } from "vitest";
import matter from "gray-matter";
import { stopKeys } from "../src/shared/stops";
import { reorderDayFile, reorderDayStops } from "./stop-order-file";

const DAY = "2026-11-18";
const FILE = `---
date: "${DAY}"
city: "eastport"
stops:
  - time: "16:45"
    title: "Avengers HQ"
    kind: "shopping"
    ref: "sh-avengers"
    travel: "Taxi from Tagi ~10 min"
  - time: "18:00"
    title: "Christmas market (optional)"
    kind: "activity"
    travel: "Taxi from Hillcross ~30 min"
  - time: "evening"
    title: "Drinks: Pony Up"
    kind: "meal"
    ref: "sh-pony-up"
    travel: "From the market: Taxi ~25 min"
---
Body text stays.
`;

describe("reorderDayFile", () => {
  it("writes the new order, re-deals the times, and takes out directions that no longer fit", () => {
    const r = reorderDayFile(FILE, DAY, [`${DAY}~sh-avengers`, `${DAY}~sh-pony-up`, `${DAY}~n1`])!;
    const fm = matter(r.text);
    expect(fm.data.city).toBe("eastport");
    expect(fm.content).toBe("Body text stays.\n");
    expect(fm.data.stops).toEqual([
      { time: "16:45", title: "Avengers HQ", kind: "shopping", ref: "sh-avengers", travel: "Taxi from Tagi ~10 min" },
      { time: "18:00", title: "Drinks: Pony Up", kind: "meal", ref: "sh-pony-up" },
      { time: "evening", title: "Christmas market (optional)", kind: "activity" },
    ]);
    expect(r.legs).toEqual([
      { i: 1, title: "Drinks: Pony Up", after: "Avengers HQ", old: "From the market: Taxi ~25 min" },
      { i: 2, title: "Christmas market (optional)", after: "Drinks: Pony Up", old: "Taxi from Hillcross ~30 min" },
    ]);
    // The market has no ref, so its key is its position.
    expect(r.renames).toEqual({ [`${DAY}~n1`]: `${DAY}~n2` });
    expect(r.times).toEqual(["Drinks: Pony Up: evening → 18:00", "Christmas market (optional): 18:00 → evening"]);
  });

  it("a stop's drive (travel_ref) goes out with its directions, and is listed to put back where the drive now leads", () => {
    const day = "2027-02-10";
    const file = `---
date: "${day}"
stops:
  - time: "09:40"
    title: "Coffee"
    kind: "meal"
    ref: "ch-coffee"
    travel: "Leave the motel about 09:00, about 40 minutes"
    travel_ref: "tr-drive"
  - travel: "About 1 h 20 min"
    travel_ref: "tr-drive"
    time: "11:30"
    title: "Lunch"
    kind: "meal"
    ref: "gr-lunch"
---
`;
    const r = reorderDayFile(file, day, [`${day}~gr-lunch`, `${day}~ch-coffee`])!;
    expect(matter(r.text).data.stops).toEqual([
      { time: "09:40", title: "Lunch", kind: "meal", ref: "gr-lunch" },
      { time: "11:30", title: "Coffee", kind: "meal", ref: "ch-coffee" },
    ]);
    expect(r.legs).toEqual([
      { i: 0, title: "Lunch", old: "About 1 h 20 min", oldRef: "tr-drive" },
      { i: 1, title: "Coffee", after: "Lunch", old: "Leave the motel about 09:00, about 40 minutes", oldRef: "tr-drive" },
    ]);
  });

  it("does nothing when the order doesn't fit the file", () => {
    expect(reorderDayFile(FILE, DAY, [`${DAY}~sh-pony-up`, `${DAY}~sh-avengers`])).toBeNull();
  });
});

describe("reorderDayStops (a day stored as data in the trip database)", () => {
  it("gives the same stops, legs and times as the file version, and every stop keeps the key it had", () => {
    const order = [`${DAY}~sh-avengers`, `${DAY}~sh-pony-up`, `${DAY}~n1`];
    const fromFile = reorderDayFile(FILE, DAY, order)!;
    const fromData = reorderDayStops(matter(FILE).data.stops, DAY, order)!;
    expect(fromData.stops.map(({ id: _id, ...s }) => s)).toEqual(matter(fromFile.text).data.stops);
    expect(fromData.legs).toEqual(fromFile.legs);
    expect(stopKeys(DAY, fromData.stops)).toEqual(order);
    expect(fromData.renames).toEqual({});
    expect(fromData.times).toEqual(fromFile.times);
    expect(reorderDayStops(matter(FILE).data.stops, DAY, [`${DAY}~sh-pony-up`, `${DAY}~sh-avengers`])).toBeNull();
  });
});
