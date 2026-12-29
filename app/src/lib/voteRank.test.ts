import { describe, expect, it } from "vitest";
import { byGroupVotes, compareRanks, thenBy, voteRank } from "./voteRank";

type V = { target_id: string; value: 2 | 1 | -1; user?: string };
const v = (target_id: string, value: 2 | 1 | -1, user = "Blair"): V => ({ target_id, value, user });
const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

describe("voteRank", () => {
  it("counts ★, 👍 and 👎 and sums ★ 2, 👍 1, 👎 -1", () => {
    expect(voteRank([{ value: 2 }, { value: 1 }, { value: -1 }])).toEqual({ score: 2, stars: 1, ups: 1, downs: 1 });
  });
  it("compares by more ★ first, then a higher 👍 − 👎, else a tie", () => {
    expect(compareRanks({ stars: 1, ups: 0, downs: 2 }, { stars: 0, ups: 3, downs: 0 })).toBeLessThan(0);
    expect(compareRanks({ stars: 0, ups: 2, downs: 1 }, { stars: 0, ups: 1, downs: 0 })).toBe(0);
  });
});

describe("byGroupVotes: the order of every Explore list's options", () => {
  const items = ["plain", "disliked", "liked", "starred", "mixed", "plain2", "twoStars"].map((id) => ({ id }));
  const votes = [v("liked", 1), v("starred", 2), v("disliked", -1), v("disliked", -1, "Casey"), v("mixed", 2), v("mixed", -1, "Casey"), v("twoStars", 2), v("twoStars", 2, "Casey")];

  it("puts the most ★ first, then 👍 − 👎; unvoted keep their order in the middle; disliked sink", () => {
    expect(ids([...items].sort(byGroupVotes(votes)))).toEqual(["twoStars", "starred", "mixed", "liked", "plain", "plain2", "disliked"]);
  });

  it("is stable on ties: the page's own order decides (thenBy), else the list's", () => {
    const tie = [v("a", 1), v("b", 1), v("b", 1), v("b", -1)]; // a: net 1, b: net 1
    const s = byGroupVotes(tie);
    expect(ids([{ id: "b" }, { id: "a" }].sort(s))).toEqual(["b", "a"]);
    const byName = (x: { id: string }, y: { id: string }) => x.id.localeCompare(y.id);
    expect(ids([{ id: "b" }, { id: "a" }].sort(thenBy(s, byName)))).toEqual(["a", "b"]);
  });

  it("counts my own reaction like anyone's, and re-sorts at once when a reaction changes (optimistic write)", () => {
    const list = [{ id: "x" }, { id: "y" }, { id: "z" }];
    const before = [v("y", 1, "Casey")];
    expect(ids([...list].sort(byGroupVotes(before)))).toEqual(["y", "x", "z"]);
    // I (Alex) star z: the new votes array gives a new order straight away, before the server answers.
    const after = [...before, v("z", 2, "Alex")];
    expect(ids([...list].sort(byGroupVotes(after)))).toEqual(["z", "y", "x"]);
    // Tapping ★ again clears it: back to the old order.
    expect(ids([...list].sort(byGroupVotes(before)))).toEqual(["y", "x", "z"]);
  });

  it("thenBy without votes (a family reader) is just the page's order", () => {
    const byName = (x: { id: string }, y: { id: string }) => x.id.localeCompare(y.id);
    expect(thenBy(undefined, byName)).toBe(byName);
  });
});
