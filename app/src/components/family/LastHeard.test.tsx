// @vitest-environment jsdom
/** "Last heard from them" (U14): a skip never headlines it; it shows only in the day's list, worded "Didn't go". */
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import type { PlanEvent } from "@/lib/family-time";
import { LastHeard } from "./LastHeard";

const ev = (key: string, title: string): PlanEvent => ({ at: Date.parse("2026-11-13T01:00:00Z"), zone: "Pacific/Apia", day: "2026-11-13", title, key, who: ["Alex"] });
const events = [ev("k1", "Terracotta Warriors"), ev("k2", "Big Wild Goose Pagoda")];
const now = Date.parse("2026-11-13T09:00:00Z");

it("a later skip doesn't replace the last real news", () => {
  const presence = {
    checkins: [],
    outcomes: [
      { stop_key: "k1", outcome: "done" as const, at: "2026-11-13T03:00:00Z" },
      { stop_key: "k2", outcome: "skipped" as const, at: "2026-11-13T08:30:00Z" },
    ],
  };
  render(<LastHeard presence={presence} posts={[]} events={events} now={now} />);
  expect(screen.getByText("Went to Terracotta Warriors")).toBeTruthy();
  expect(screen.queryByText(/Big Wild Goose|Skipped|Didn't go/)).toBeNull();
});

it("with only a skip, there's no news yet", () => {
  const presence = { checkins: [], outcomes: [{ stop_key: "k2", outcome: "skipped" as const, at: "2026-11-13T08:30:00Z" }] };
  render(<LastHeard presence={presence} posts={[]} events={events} now={now} />);
  expect(screen.getByText(/No check-ins or posts yet today/)).toBeTruthy();
});
