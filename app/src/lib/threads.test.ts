import { describe, expect, it } from "vitest";
import { questionThread, questionTarget } from "./threads";

const known = { items: new Set(["cq-hotpot", "h-1"]), changesets: new Set(["2026-11-06-02"]) };

describe("one thread per decision", () => {
  it("uses the proposal's thread when a question links to it", () => {
    expect(questionTarget('<p>See <a href="/approvals#2026-11-06-02">the hotpot vote</a></p>', known)).toBe("2026-11-06-02");
  });
  it("uses an item's thread when a question links to the item", () => {
    expect(questionTarget('<a href="/food#cq-hotpot">hotpot</a>', known)).toBe("cq-hotpot");
  });
  it("ignores outside links, unknown ids and links without a hash", () => {
    expect(questionTarget('<a href="https://x.com/#h-1">x</a> <a href="/food#nope">y</a> <a href="/hotels">z</a>', known)).toBeUndefined();
  });
  it("passes over a link whose address is malformed and uses the next one, and reads an encoded id", () => {
    expect(questionTarget('<a href="/food#%E0%A4%A">broken</a> <a href="/food#cq-hotpot">hotpot</a>', known)).toBe("cq-hotpot");
    expect(questionTarget('<a href="/food#%">broken</a>', known)).toBeUndefined();
    expect(questionTarget('<a href="/food#cq%2Dhotpot">hotpot</a>', known)).toBe("cq-hotpot");
  });
  it("keeps the question's own comments visible in the shared thread", () => {
    expect(questionThread({ id: "decisions/open-questions#abc", html: '<a href="/hotels#h-1">h</a>' }, known)).toEqual({ targetId: "h-1", alsoShow: ["q:decisions/open-questions#abc"] });
    expect(questionThread({ id: "x", html: "<p>plain</p>" }, known)).toEqual({ targetId: "q:x", alsoShow: [] });
  });
});
