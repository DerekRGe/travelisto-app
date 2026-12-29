import { describe, expect, it } from "vitest";
import type { Approval } from "@/shared/api";
import type { Changeset } from "@/shared/schema";
import type { PeopleApi } from "./people";
import { changesetState, idsInOpenDecisions } from "./trip";

const cs: Changeset = {
  id: "2026-11-30-01",
  date: "2026-11-30",
  title: "When do we fly home?",
  backlog_ids: [],
  affects: [],
  html: "",
  options: [
    { id: "fri-27", title: "Fri 27", affects: ["tr-a"] },
    { id: "sat-28", title: "Sat 28", affects: ["tr-b", "sh-x"] },
  ],
};
// An hour after it went up (2026-11-30 00:00 trip time): still open by the 48-hour rule.
const NOW = Date.parse("2026-11-29T17:00:00Z");
const pick = (user: string, choice: string): Approval => ({ changeset_id: cs.id, user, decision: "choose", choice, created_at: "2026-11-30T00:00:00Z" });
const people = (rows: Approval[], me = "Blair") =>
  ({ travelers: ["Alex", "Blair", "Casey"], me: { name: me }, isMe: (_id?: string, name?: string) => name === me, approvalsFor: () => rows }) as unknown as PeopleApi;

describe("group decisions", () => {
  it("waits for everyone, then decides on the shared pick", () => {
    const some = changesetState(cs, people([pick("Alex", "sat-28")]), NOW);
    expect(some.accepted).toBe(false);
    expect(some.awaitingMe).toBe(true);
    expect(some.picks?.get("sat-28")).toEqual(["Alex"]);
    const all = changesetState(cs, people([pick("Alex", "sat-28"), pick("Blair", "sat-28"), pick("Casey", "sat-28")]), NOW);
    expect(all.accepted).toBe(true);
    expect(all.agreed?.id).toBe("sat-28");
    expect(all.awaitingMe).toBe(false);
  });

  it("flags a split when everyone voted differently", () => {
    const st = changesetState(cs, people([pick("Alex", "sat-28"), pick("Blair", "fri-27"), pick("Casey", "sat-28")]), NOW);
    expect(st.accepted).toBe(false);
    expect(st.split).toBe(true);
    expect(st.awaitingMe).toBe(false);
  });

  it("ignores picks for options that no longer exist", () => {
    const st = changesetState(cs, people([pick("Blair", "sun-29")]), NOW);
    expect(st.approved).toEqual([]);
    expect(st.awaitingMe).toBe(true);
  });

  it("keeps option rows off the per-card vote list while the decision is open", () => {
    const bundle = { changesets: [cs] } as unknown as Parameters<typeof idsInOpenDecisions>[0];
    expect([...idsInOpenDecisions(bundle)].sort()).toEqual(["sh-x", "tr-a", "tr-b"]);
    const closed = { changesets: [{ ...cs, chosen: "sat-28" }] } as unknown as Parameters<typeof idsInOpenDecisions>[0];
    expect(idsInOpenDecisions(closed).size).toBe(0);
  });

  it("closes at its deadline with the most picks, and says so", () => {
    const later = Date.parse("2026-12-02T00:00:00Z");
    const st = changesetState(cs, people([pick("Alex", "sat-28"), pick("Blair", "fri-27"), pick("Casey", "sat-28")]), later);
    expect(st.accepted).toBe(true);
    expect(st.agreed?.id).toBe("sat-28");
    expect(st.rule.state).toBe("passed-by-time");
    const tie = changesetState(cs, people([pick("Alex", "sat-28"), pick("Blair", "fri-27")]), later);
    expect(tie.rule.tie).toEqual(["fri-27", "sat-28"]);
    expect(tie.awaitingMe).toBe(false);
    expect(changesetState(cs, people([pick("Alex", "sat-28"), pick("Casey", "fri-27")]), later).awaitingMe).toBe(true);
  });
});
