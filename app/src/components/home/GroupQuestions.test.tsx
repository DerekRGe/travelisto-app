// @vitest-environment jsdom
/**
 * Home's Questions (roadmap 5.20, decided 2026-12-14): a question for the group is on everyone's Home; one for whoever added the idea
 * is on theirs alone, with "Ask everyone", which sends it on through the write queue.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BacklogItem } from "@/shared/api";

const people = vi.hoisted(() => ({ value: {} as PeopleData }));
vi.mock("@/lib/people", () => ({ usePeople: () => people.value, useOptionalPeople: () => people.value } satisfies PeopleMock));

import { home as en } from "@/i18n/en/home";
import { home as es } from "@/i18n/es-MX/home";
import { GroupQuestions } from "./HomePlanning";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const item = (id: string, by: string, over: Partial<BacklogItem> = {}): BacklogItem => ({
  id, type: "idea", title: `Idea ${id}`, created_by: by, created_by_id: by, created_at: "2026-11-24T00:00:00Z", updated_at: "2026-11-25T00:00:00Z", status: "question", resolution_note: `Question ${id}?`, ...over,
});
const updateBacklog = vi.fn(async () => ({}));
const as = (me: string, backlog: BacklogItem[]) => {
  people.value = { myId: me, state: { backlog }, commentsFor: () => [], readOnly: false, isMe: (id: string) => id === me, updateBacklog };
};
const show = () => render(<MemoryRouter><GroupQuestions /></MemoryRouter>);

beforeEach(() => updateBacklog.mockClear());
afterEach(cleanup);

describe("Home's Questions", () => {
  const all = [item("a", "blair", { question_for: "sharer" }), item("b", "casey", { question_for: "group" }), item("c", "casey")];

  it("hides another person's sharer question and shows the author's, with Ask everyone", () => {
    as("blair", all);
    show();
    expect(screen.getByText("Question a?")).toBeTruthy();
    expect(screen.getByText(/Only you were asked/)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Ask everyone" })).toHaveLength(1);
    cleanup();
    as("alex", all);
    show();
    expect(screen.queryByText("Question a?")).toBeNull();
    expect(screen.queryByRole("button", { name: "Ask everyone" })).toBeNull();
  });

  it("shows a group question, and one with no recorded audience, to everyone", () => {
    as("alex", all);
    show();
    expect(screen.getByText("Question b?")).toBeTruthy();
    expect(screen.getByText("Question c?")).toBeTruthy();
  });

  it("renders nothing when the only question is someone else's", () => {
    as("alex", [item("a", "blair", { question_for: "sharer" })]);
    expect(show().container.innerHTML).toBe("");
  });

  it("Ask everyone sends the question on as one queued write", () => {
    as("blair", all);
    show();
    fireEvent.click(screen.getByRole("button", { name: "Ask everyone" }));
    expect(updateBacklog).toHaveBeenCalledExactlyOnceWith("a", { question_for: "group", question_at: "2026-11-25T00:00:00Z" });
  });

  it("says it in both languages, never with the word vote", () => {
    expect(en.askEveryone).toBe("Ask everyone");
    expect(es.askEveryone).not.toBe("");
    expect(`${en.askEveryone}${en.onlyYouSee}${en.questionsTitle}`).not.toMatch(/\bvot/i);
  });
});
