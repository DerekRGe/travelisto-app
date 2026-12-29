import { describe, expect, it } from "vitest";
import { ellipsise, MAP_LABEL_MAX, mapLabelOf, mapLabelTooLong, tidyLabel } from "./map-label";

describe("mapLabelOf", () => {
  it("leads with the item's name when the stop points at one", () => {
    expect(mapLabelOf("Check in: The Rest, a two-bedroom house in Porto (booked)", { item: "The Rest (two-bedroom house)" })).toBe("The Rest");
    expect(mapLabelOf("Lake Sintra: coffee and a last look at the lake", { item: "Doughboys Bakery" })).toBe("Doughboys Bakery");
    expect(mapLabelOf("Collect the bags at the Pullman", { item: "Pullman Faraway Hotel & Apartments" })).toBe("Pullman Faraway Hotel");
    expect(mapLabelOf("Hokey pokey ice cream in Pōkeno (optional)", { item: "Pokeno Ice Cream and Coffee Shop" })).toBe("Pokeno Ice Cream");
  });

  it("falls back to the title when the item's name is long", () => {
    expect(mapLabelOf("Botanic Gardens (evening stroll by the river)", { item: "Lisbon University Botanic Gardens" })).toBe("Botanic Gardens");
    expect(mapLabelOf("Dinner at Ministry of Works (to book)", { item: "Ministry of Works Bar & Eatery" })).toBe("Ministry of Works Bar");
  });

  it("drops leading activity phrases", () => {
    expect(tidyLabel("Coffee stop at Dunsandel Store")).toBe("Dunsandel Store");
    expect(tidyLabel("Lunch at Barker's")).toBe("Barker's");
    expect(tidyLabel("Dinner at Razza Bar & Bistro (to book)")).toBe("Razza Bar");
    expect(tidyLabel("Last dinner: Non Solo Pizza, Parnell (to book)")).toBe("Non Solo Pizza");
    expect(tidyLabel("Check in: Pullman Faraway (booked)")).toBe("Pullman Faraway");
    expect(tidyLabel("A drink at The Green Dragon Inn (included)")).toBe("The Green Dragon Inn");
    expect(tidyLabel("Feed the salmon at High Country Salmon")).toBe("High Country Salmon");
    expect(tidyLabel("Pick up the one-way car at Midhaven Airport (to book)")).toBe("Pick up the car");
    expect(tidyLabel("Return the rental car (GO Rentals or Apex)")).toBe("Return the car");
  });

  it("drops a trailing clause only when what's left stands alone", () => {
    expect(tidyLabel("Church of the Good Shepherd and the lakefront walk")).toBe("Church of the Good Shepherd");
    expect(tidyLabel("Faraway Museum: Cultural performance")).toBe("Faraway Museum");
    expect(tidyLabel("Sintra Springs hot pools, or Mt John by car")).toBe("Sintra Springs hot pools");
    expect(tidyLabel("Bed & Breakfast")).toBe("Bed & Breakfast"); // "Bed" doesn't stand alone
  });

  it("a flight is its number and where it goes", () => {
    expect(mapLabelOf("Fly Faraway → Lisbon (Qantas QF167 09:10 → 14:30, booked)", { flight: { number: "QF167", to: "Lisbon" } })).toBe("QF167 to Lisbon");
  });

  it("the stop's own label wins, and anything still too long is cut at a word", () => {
    expect(mapLabelOf("Hooker Valley track to Mueller Lookout and the first swing bridge", { label: "Hooker Valley track" })).toBe("Hooker Valley track");
    const cut = mapLabelOf("Hooker Valley track to Mueller Lookout and the first swing bridge");
    expect(cut.length).toBeLessThanOrEqual(MAP_LABEL_MAX);
    expect(cut).toMatch(/^Hooker Valley track…$/);
    expect(ellipsise("Short")).toBe("Short");
  });

  it("knows which stops are still over the target (the validation warning)", () => {
    expect(mapLabelTooLong("Faraway Domain Wintergardens")).toBe(true);
    expect(mapLabelTooLong("Faraway Domain Wintergardens", { label: "Wintergardens" })).toBe(false);
    expect(mapLabelTooLong("Coffee stop at Dunsandel Store")).toBe(false);
  });
});
