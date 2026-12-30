import { describe, expect, it } from "vitest";
import { isOptionalTitle, type RuleLeg, STOP_KEY, pinStops, stopKeys, travelStopProblems, withoutOptionalMark } from "./stops";

describe("optional stops", () => {
  it("recognises every way a day file marks one, in English and Spanish", () => {
    for (const t of ["Optional: Pop Mart POP BAKERY", "The Roof (optional)", "Disney Store (optional, before Disney day)", "Pokémon shop (optional, ~20 min)", "La Roof (opcional)"])
      expect(isOptionalTitle(t), t).toBe(true);
    for (const t of ["Lunch: Dumpling", "Optionally late dinner", "Jellycat staircase (LOOKNOW)"]) expect(isOptionalTitle(t), t).toBe(false);
  });

  it("drops the word and keeps the rest of the note", () => {
    expect(withoutOptionalMark("Optional: Pop Mart POP BAKERY")).toBe("Pop Mart POP BAKERY");
    expect(withoutOptionalMark("The Roof 恒基 (optional)")).toBe("The Roof 恒基");
    expect(withoutOptionalMark("Xintiandi lanes (optional, wander)")).toBe("Xintiandi lanes (wander)");
    expect(withoutOptionalMark("Lunch (booked)")).toBe("Lunch (booked)");
  });

  it("keys stops by ref, a repeat ref by its count, and the rest by position", () => {
    const keys = stopKeys("2026-11-18", [{ ref: "sh-yu-garden" }, {}, { ref: "sh-yu-garden" }, { ref: "Bad Ref" }]);
    expect(keys).toEqual(["2026-11-18~sh-yu-garden", "2026-11-18~n1", "2026-11-18~sh-yu-garden~2", "2026-11-18~n3"]);
    for (const k of keys) expect(STOP_KEY.test(k), k).toBe(true);
    expect(STOP_KEY.test("2026-11-18~../x")).toBe(false);
  });
});

describe("pinStops: a day written again keeps each stop's key (roadmap E.3)", () => {
  const D = "2027-02-10";
  const keys = (stops: readonly { id?: string; ref?: string }[]) => stopKeys(D, stops).map((k) => k.slice(11));
  const day = [{ title: "Coffee", time: "09:00" }, { title: "Museum", ref: "lx-museum" }, { title: "Walk", time: "15:00", kind: "sight" }];

  it("stores no id while the order says the same", () => {
    expect(pinStops(D, day, day)).toEqual(day);
    expect(pinStops(D, day, [day[0], { ...day[1], title: "The museum" }, { ...day[2], title: "Long walk" }]).some((s) => "id" in s)).toBe(false);
  });

  it("follows a stop by its place, its title, or its time and kind when only the name changed", () => {
    const next = pinStops(D, day, [{ title: "Long walk", time: "15:00", kind: "sight" }, { title: "MUSEUM", ref: "lx-museum" }, { title: "Coffee ", time: "18:00" }]);
    expect(keys(next)).toEqual(["n2", "lx-museum", "n0"]);
    expect(next[1]).not.toHaveProperty("id");
  });

  it("gives a new stop, and one whose place is another, a key no stop had", () => {
    const [swim, tram, cafe] = keys(pinStops(D, day, [{ title: "Swim" }, { title: "Tram ride", ref: "lx-tram" }, { title: "Cafe", time: "15:00", kind: "sight", ref: "lx-cafe" }]));
    expect(swim).toMatch(/^s-[0-9a-f]{10}$/);
    expect([tram, cafe]).toEqual(["lx-tram", "lx-cafe"]);
  });

  it("a place visited twice keeps each visit's key when the two change places, with no id written", () => {
    const museum = [{ title: "Museum", ref: "m", time: "10:00" }, { title: "Museum again", ref: "m", time: "15:00" }, { title: "Tea", time: "16:00" }, { title: "Tea", time: "18:00" }];
    expect(keys(museum)).toEqual(["m", "m~2", "n2", "n3"]);
    expect(keys(pinStops(D, museum, [museum[3], museum[1], museum[2], museum[0]]))).toEqual(["n3", "m~2", "n2", "m"]);
    // The titles alike too: the time tells them apart.
    const alike = museum.slice(0, 2).map((s) => ({ ...s, title: "Museum" }));
    expect(keys(pinStops(D, alike, [alike[1], alike[0]]))).toEqual(["m~2", "m"]);
  });

  it("the same place twice, and an id written twice, are two stops", () => {
    const twice = [{ title: "Hotel", ref: "h" }, { title: "Lunch" }, { title: "Hotel again", ref: "h" }];
    expect(keys(twice)).toEqual(["h", "n1", "h~2"]);
    expect(keys(pinStops(D, twice, [twice[2], twice[1], twice[0]].map((s, i) => ({ ...s, id: ["h~2", "n1", "h"][i] }))))).toEqual(["h~2", "n1", "h"]);
    const both = keys(pinStops(D, day, [{ title: "A", id: "x" }, { title: "B", id: "x" }]));
    expect(both[0]).toBe("x");
    expect(new Set(both).size).toBe(2);
  });
});

describe("a stop is a place; a drive is the way to the next one", () => {
  const legs: Record<string, RuleLeg> = {
    "tr-drive": { kind: "car", date: "2027-02-10", from_lat: -43.54, from_lng: 172.62, to_lat: -44.25, to_lng: 170.09 },
    "tr-hire": { kind: "car", date: "2027-02-09", arrive_date: "2027-02-13", from_lat: -43.49, from_lng: 172.53, to_lat: -43.49, to_lng: 172.53, hire: true },
    "tr-oneway": { kind: "car", date: "2027-02-13", from_lat: -37.87, from_lng: 175.33, to_lat: -36.85, to_lng: 174.76, hire: true },
    "tr-ride": { kind: "transfer", date: "2027-02-14", from_lat: -36.85, from_lng: 174.77, to_lat: -37.01, to_lng: 174.79 },
    "tr-flight": { kind: "flight", date: "2027-02-13" },
    "tr-old": { kind: "car", status: "rejected", date: "2027-02-10" },
  };
  const check = (date: string, stops: Parameters<typeof travelStopProblems>[1]) => travelStopProblems(date, stops, (id) => legs[id]);

  it("flags a drive or a ride kept as a stop, by its row or by its words, and says where it goes", () => {
    const out = check("2027-02-10", [
      { title: "Drive Lisbon → Porto", kind: "transport", ref: "tr-drive" },
      { title: "Fairview: fuel and a stretch", kind: "transport" },
      { title: "Drive on to Porto (about 45 min)", kind: "transport" },
      { title: "Uber back to the Pullman for the bags", kind: "transport" },
      { title: "Somewhere to stop", kind: "transport" },
      { title: "Uber or taxi to the airport", kind: "transport", ref: "tr-ride" },
    ]);
    expect(out).toHaveLength(6);
    expect(out[0]).toMatch(/"Drive Lisbon → Porto" is a drive \(tr-drive, kind car\), not a place\. Move it into the `travel` of the stop it leads to/);
    expect(out[1]).toMatch(/"Fairview: fuel and a stretch" only says how to get somewhere/);
    expect(out[4]).toMatch(/kind transport with no ref/);
    expect(out[5]).toMatch(/is a ride \(tr-ride, kind transfer\)/);
  });

  it("keeps the places: flights, hire desks, meals and sights, and a block", () => {
    expect(
      check("2027-02-13", [
        { title: "Return the rental car", kind: "transport", ref: "tr-hire" },
        { title: "Fly Lisbon → Midhaven", kind: "transport", ref: "tr-flight" },
        { title: "Pick up the one-way car", kind: "transport", ref: "tr-oneway" },
        { title: "Breakfast at the motel, then return the car", kind: "meal" },
        { title: "Walk the lakefront path", kind: "sight" },
        { title: "Midhaven Gardens", kind: "sight", ref: "hl-gardens", travel: "About 15 minutes' drive" },
      ]),
    ).toEqual([]);
  });

  it("checks travel_ref: a live drive or ride on that day, with words to go with it", () => {
    const out = check("2027-02-10", [
      { title: "Coffee", kind: "meal", travel: "About 40 minutes from the motel", travel_ref: "tr-drive" },
      { title: "A", kind: "meal", travel: "x", travel_ref: "tr-nope" },
      { title: "B", kind: "meal", travel: "x", travel_ref: "tr-old" },
      { title: "C", kind: "meal", travel: "x", travel_ref: "tr-flight" },
      { title: "D", kind: "meal", travel: "x", travel_ref: "tr-hire" },
      { title: "E", kind: "meal", travel: "x", travel_ref: "tr-ride" },
      { title: "F", kind: "meal", travel_ref: "tr-drive" },
    ]);
    expect(out).toEqual([
      'stop "A": travel_ref "tr-nope" is not a transport id in data/transport.csv',
      'stop "B": travel_ref "tr-old" is rejected',
      'stop "C": travel_ref "tr-flight" is a flight; a flight is a stop of its own (ref), not the way to one',
      'stop "D": travel_ref "tr-hire" is a car hire; point it at the drive (a row that is part_of the hire), or leave it out',
      'stop "E" is on 2027-02-10, but its travel_ref "tr-ride" has date 2027-02-14',
      'stop "F" has a travel_ref but no travel: say how we get there in plain words',
    ]);
  });
});
