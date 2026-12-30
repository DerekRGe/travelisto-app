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

describe("undoing a close by hand (roadmap G.10)", () => {
  const before = { ...item, resolution_note_by_id: "triage" };
  const state = { backlog: [before] } as never;
  const close = { id: "bl-1", patch: { status: "declined" as const, resolution_note: "Too far", seen: { status: "question" as const, resolution_note: "Which night?" } } };

  it("asks the Worker to reopen the close as it left the idea, and names no author to it", () => {
    const undo = updateBacklogWrite.def.inverse?.(close, state, {} as never);
    expect(undo?.args).toMatchObject({ id: "bl-1", patch: { reopen: true, seen: { status: "declined", resolution_note: "Too far" } } });
    expect(Object.keys((undo?.args as typeof close).patch).sort()).toEqual(["reopen", "seen"]);
  });

  it("shows the earlier status, note and author while it waits", () => {
    const closed = updateBacklogWrite.def.apply(state, close, {} as never);
    const undo = updateBacklogWrite.def.inverse?.(close, state, {} as never);
    const next = updateBacklogWrite.def.apply(closed, undo!.args as never, {} as never);
    expect(next.backlog[0]).toEqual(before);
  });
});
