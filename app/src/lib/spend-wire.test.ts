import { expect, it } from "vitest";
import { asRow, idOfName, withIds, withNames } from "./spend-wire";
import { setRoster } from "./roster";

const roster = [{ id: "u-alex", name: "Alex" }, { id: "u-blair", name: "Blair" }, { id: null, name: "Casey" }];
const spend = { paid_by: "Blair", split: ["Alex", "Blair", "Casey"], shares: { Alex: 30, Blair: 30, Casey: 30 } };

it("withIds turns the payer, the split and the share keys into account ids, and leaves a person with no id under their name", () => {
  expect(withIds(spend, roster)).toEqual({ paid_by: "u-blair", split: ["u-alex", "u-blair", "Casey"], shares: { "u-alex": 30, "u-blair": 30, Casey: 30 } });
});
it("leaves out shares when there are none, and is the identity on ids already", () => {
  expect(withIds({ paid_by: "Alex", split: ["Alex"] }, roster)).toEqual({ paid_by: "u-alex", split: ["u-alex"] });
  expect(withIds(withIds(spend, roster), roster)).toEqual(withIds(spend, roster));
});
it("withNames and asRow are the way back", () => {
  const ids = withIds(spend, roster);
  expect(withNames(ids, (id) => roster.find((p) => p.id === id)?.name)).toEqual(spend);
  setRoster(roster);
  expect(asRow(ids)).toEqual(spend);
  expect(idOfName("Blair", roster)).toBe("u-blair");
  expect(idOfName("Nobody", roster)).toBe("Nobody");
});
