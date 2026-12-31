import { describe, expect, it } from "vitest";
import type { BookingReport } from "@/shared/api";
import { mayChangeBooking } from "./booked";
import { isMe } from "./identity";
import { rosterNames, partySize, setRoster } from "./roster";
import { travelerTone } from "./people";

const viewer = { id: "u-blair", name: "Bea" }; // Blair renamed herself Bea

describe("is this me", () => {
  it("compares ids: my own rows stay mine after a rename, and someone who now has my old name is not me", () => {
    expect(isMe(viewer, "u-blair", "Blair")).toBe(true); // a row written when I was Blair
    expect(isMe(viewer, "u-casey", "Blair")).toBe(false); // Casey took the name Blair: not me
    expect(isMe(viewer, "u-casey", "Bea")).toBe(false);
  });
  it("falls back to the name only for a row with no id (a copy cached before ids)", () => {
    expect(isMe(viewer, undefined, "Bea")).toBe(true);
    expect(isMe(viewer, undefined, "Blair")).toBe(false);
    expect(isMe({ name: "Bea" }, "u-blair", "Bea")).toBe(true); // no id for me yet: the name decides
    expect(isMe(null, "u-blair", "Bea")).toBe(false);
  });
  it("decides who may change a booking by id", () => {
    const r = { id: "b", target_id: "h-1", user: "Alex", user_id: "u-alex", paid_by: null, travelers: "Alex", traveler_ids: ["u-alex"], created_at: "t" } as BookingReport;
    expect(mayChangeBooking(r, viewer)).toBe(false);
    expect(mayChangeBooking(r, { id: "u-alex", name: "Whoever" })).toBe(true);
    expect(mayChangeBooking({ ...r, paid_by: "Blair", paid_by_id: "u-blair" }, viewer)).toBe(true); // the payer, shown under a name from before the rename
    expect(mayChangeBooking({ ...r, traveler_ids: ["all"] }, viewer)).toBe(true);
  });
});

describe("the roster", () => {
  it("is who the server sent, with a party size that is never zero", () => {
    setRoster([]);
    expect(partySize()).toBe(1);
    setRoster([{ id: "a", name: "Ann" }, { id: "b", name: "Bo" }]);
    expect(rosterNames()).toEqual(["Ann", "Bo"]);
    expect(partySize()).toBe(2);
  });
  it("gives a colour from the id, so a rename does not change it", () => {
    setRoster([{ id: "u-blair", name: "Blair" }]);
    const before = travelerTone("Blair");
    setRoster([{ id: "u-blair", name: "Bea" }]);
    expect(travelerTone("Bea")).toBe(before);
    expect(travelerTone("Nobody")).toBe("var(--ink-3)");
  });
  it("gives no two people on a trip the same colour while there are enough of them, whatever their ids", () => {
    for (let i = 0; i < 40; i++) {
      const five = ["a", "b", "c", "d", "e"].map((k) => ({ id: `${k}-${i}`, name: `${k}${i}` }));
      setRoster(five);
      expect(new Set(five.map((p) => travelerTone(p.name))).size).toBe(5);
      const before = five.map((p) => travelerTone(p.id));
      setRoster([...five].reverse());
      expect(five.map((p) => travelerTone(p.id))).toEqual(before);
    }
  });
});
