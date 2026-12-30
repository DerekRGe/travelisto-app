import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/people", () => ({ usePeople: () => ({} satisfies PeopleData) } satisfies PeopleMock)); // as went.test.ts: keeps the write queue from loading the whole people layer

import type { BacklogItem } from "@/shared/api";
import { updateBacklogWrite } from "./people-writes";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const item: BacklogItem = { id: "bl-1", type: "idea", title: "Night market", created_by: "Blair", created_by_id: "u-blair", created_at: "2026-11-24T00:00:00Z", updated_at: "2026-11-25T00:00:00Z", status: "question", resolution_note: "Which night?", question_for: "sharer" };
// biome-ignore lint/suspicious/noExplicitAny: the store's whole shape is not needed to apply one write
const state = { backlog: [item] } as any;

describe("the queued backlog update (roadmap 5.20)", () => {
  it("sending a question on to everyone changes its audience and leaves its time, so answers already given still count", () => {
    const next = updateBacklogWrite.def.apply(state, { id: "bl-1", patch: { question_for: "group", question_at: item.updated_at } }, {} as never);
    expect(next.backlog[0]).toMatchObject({ question_for: "group", updated_at: "2026-11-25T00:00:00Z", status: "question" });
    expect(next.backlog[0]).not.toHaveProperty("question_at");
  });

  it("a change of status still moves the time", () => {
    const next = updateBacklogWrite.def.apply(state, { id: "bl-1", patch: { status: "declined" } }, {} as never);
    expect(next.backlog[0].updated_at).not.toBe(item.updated_at);
  });

  it("cannot be undone", () => {
    expect(updateBacklogWrite.def.inverse?.({ id: "bl-1", patch: { question_for: "group", question_at: item.updated_at } }, state, {} as never)).toBeNull();
  });
});

describe("a new closing note on the phone (roadmap G.10)", () => {
  it("is never shown under the name of whoever wrote the old one", () => {
    const before = { backlog: [{ ...item, resolution_note_by_id: "triage" }] } as never;
    const next = updateBacklogWrite.def.apply(before, { id: "bl-1", patch: { status: "declined", resolution_note: "Too far" } }, {} as never);
    expect(next.backlog[0]).toMatchObject({ resolution_note: "Too far", resolution_note_by_id: null });
    expect(updateBacklogWrite.def.apply(before, { id: "bl-1", patch: { status: "done" } }, {} as never).backlog[0]).toMatchObject({ resolution_note_by_id: "triage" });
  });
});
