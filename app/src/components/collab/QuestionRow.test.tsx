// @vitest-environment jsdom
/** The Ideas page's pinned question (roadmap 5.20): one asked only of its author says so, and does not claim anyone can answer it. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BacklogItem } from "@/shared/api";

const people = vi.hoisted(() => ({ me: "casey" }));
vi.mock("@/lib/people", () => ({ usePeople: () => ({ commentsFor: () => [], isMe: (id: string) => id === people.me } satisfies PeopleData) } satisfies PeopleMock));

import { QuestionRow } from "./BacklogRow";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const q = (over: Partial<BacklogItem> = {}): BacklogItem => ({ id: "bl-1", type: "idea", title: "Night market", created_by: "Blair", created_by_id: "blair", created_at: "2026-11-24T00:00:00Z", updated_at: "2026-11-25T00:00:00Z", status: "question", resolution_note: "Which night?", ...over });
afterEach(cleanup);

describe("QuestionRow", () => {
  it("says a sharer question was asked of its author, by name, to another traveler", () => {
    render(<QuestionRow item={q({ question_for: "sharer" })} onOpen={() => {}} />);
    expect(screen.getByText("Asked of Blair first")).toBeTruthy();
  });

  it("tells the author it was only them", () => {
    people.me = "blair";
    render(<QuestionRow item={q({ question_for: "sharer" })} onOpen={() => {}} />);
    expect(screen.getByText("Only you were asked")).toBeTruthy();
    people.me = "casey";
  });

  it("says nothing of the kind for a group question", () => {
    render(<QuestionRow item={q({ question_for: "group" })} onOpen={() => {}} />);
    expect(screen.queryByText(/asked/i)).toBeNull();
  });
});
