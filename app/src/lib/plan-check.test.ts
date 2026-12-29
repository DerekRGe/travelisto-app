import { describe, expect, it } from "vitest";
import { emptyPlanSource } from "@/shared/plan/source";
import { explain } from "./plan-check";

const source = emptyPlanSource();
source.items.restaurants.rows = [
  { id: "lx-fish-grill", name_en: "Fish Shack" },
  { id: "ht-cafe", name_en: "Cafe" },
];
source.items.transport.rows = [{ id: "tr-car-hire", name_en: "Car hire" }];
source.prepTasks.rows = [{ id: "pt-visa", title: "Visa" }];
source.budget.rows = [{ item: "Flights" }, { item: "Hotel" }];

describe("a check message names the row it is about", () => {
  it("a day file is the day", () => {
    expect(explain('itinerary/days/2027-02-09.md: stop "Dinner" refs unknown id "zzz"', source, [])).toEqual({ at: { coll: "days", key: "2027-02-09" }, text: 'stop "Dinner" refs unknown id "zzz"' });
  });

  it("a CSV line is the row at that line, by the id the message gives or the row there", () => {
    expect(explain("data/restaurants.csv:3 (ht-cafe): rejected rows need a reason", source, [])).toEqual({ at: { coll: "restaurants", key: "ht-cafe" }, text: "rejected rows need a reason" });
    expect(explain("data/restaurants.csv:2: city: Invalid", source, [])).toEqual({ at: { coll: "restaurants", key: "lx-fish-grill" }, text: "city: Invalid" });
    expect(explain("data/prep-tasks.csv:2 (pt-visa): opens must be on or before due", source, []).at).toEqual({ coll: "prep-tasks", key: "pt-visa" });
  });

  it("a budget line is the budget row with that counter", () => {
    expect(explain('budget/budget.csv:3: item_id "x" is not an id', source, ["11", "12"]).at).toEqual({ coll: "budget", key: "12" });
  });

  it("a message that only names an id of the plan points at that id", () => {
    expect(explain('data/transport.csv: "tr-car-hire" part_of "tr-x" is not another transport id', source, []).at).toEqual({ coll: "transport", key: "tr-car-hire" });
    expect(explain("nothing here is an id", source, [])).toEqual({ text: "nothing here is an id" });
  });

  it("a page path is the page, and a warning loses its mark", () => {
    expect(explain("trip/overview.md: tldr needs exactly 3 bullets", source, []).at).toEqual({ coll: "pages", key: "trip/overview.md" });
    expect(explain("\n⚠ 2 item row(s) name a blog source but have no source_url (advisory): ht-cafe\n", source, []).text).toBe("2 item row(s) name a blog source but have no source_url (advisory): ht-cafe");
  });
});
