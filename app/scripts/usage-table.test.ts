import { describe, expect, it } from "vitest";
import { usageTable } from "./usage-table";

describe("usageTable", () => {
  it("totals events by name and person, and views by screen", () => {
    const out = usageTable({
      from: "2026-11-08",
      to: "2026-11-09",
      by_name: [
        { day: "2026-11-08", name: "view", user: "Alex", role: "traveler", n: 5 },
        { day: "2026-11-09", name: "view", user: "Blair", role: "traveler", n: 2 },
        { day: "2026-11-09", name: "vote.set", user: "Blair", role: "traveler", n: 1 },
      ],
      by_path: [
        { day: "2026-11-08", path: "/map", n: 4, users: 1 },
        { day: "2026-11-09", path: "/map", n: 1, users: 1 },
      ],
    });
    expect(out).toMatch(/view\s+7\s+5\s+2/);
    expect(out).toMatch(/vote\.set\s+1\s+0\s+1/);
    expect(out).toMatch(/\/map\s+5\s+2/);
    expect(usageTable({ from: "a", to: "b", by_name: [], by_path: [] })).toContain("none recorded");
  });
});
