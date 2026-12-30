// @vitest-environment jsdom
/** Roadmap 5.16: an idea's closing note says who wrote it. The assistant is Robotita (its tappable name); a person is the name the roster gives their id. */
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { t } from "@/i18n";
import type { BacklogItem, TriageStatus } from "@/shared/api";
import { expectSentenceCase } from "@/test/sentence-case";
import { BacklogSheet } from "./BacklogSheet";
import type { ContentMock, ContentResult, ItemsMock, PeopleData, PeopleMock } from "@/test/typed-mocks";

vi.mock("@/lib/people", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/people")>()),
  usePeople: () => ({
    readOnly: false,
    isMe: () => assistant.mine,
    state: { people: { "u-blair": { name: "Blair" } }, triage: assistant.triage as TriageStatus | undefined },
    commentsFor: () => assistant.comments,
    deleteBacklog: vi.fn(),
  } satisfies PeopleData),
} satisfies PeopleMock));
const assistant = vi.hoisted(() => ({ triage: undefined as unknown, comments: [] as { user: string; created_at: string }[], mine: false }));
const clock = vi.hoisted(() => ({ now: 0 }));
vi.mock("@/lib/clock", () => ({ useNow: () => clock.now, onClock: () => () => {}, onWake: () => () => {} }));
vi.mock("@/lib/content", () => ({ useContent: () => ({ data: { changesets: [] } } satisfies ContentResult) } satisfies ContentMock));
vi.mock("@/lib/items", () => ({ useCities: () => [], cityName: () => ({ en: "" }), useItemIndex: () => new Map(), usePlanLinks: () => new Map(), KIND_META: {} } satisfies ItemsMock));
vi.mock("@/components/CommentThread", () => ({ CommentThread: () => null }));
vi.mock("@/components/Translatable", () => ({ Translatable: ({ text }: { text: string }) => text }));
vi.mock("@/components/ItemSheet", () => ({ SheetStepper: () => null, useSheetKeys: () => {} }));

beforeAll(() => {
  // jsdom has neither a modal <dialog> nor element scrolling.
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.setAttribute("open", ""); } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute("open"); } });
  Element.prototype.scrollTo = () => {};
});
afterEach(cleanup);

const idea = (over: Partial<BacklogItem>): BacklogItem => ({
  id: "bl-1", type: "idea", title: "Tea house", created_by: "Blair", created_by_id: "u-blair", created_at: "2026-11-24T00:00:00.000Z", updated_at: "2026-11-25T00:00:00.000Z",
  status: "done", resolution_note: "Added to day 2.", ...over,
});
const sheet = (over: Partial<BacklogItem>) =>
  render(
    <MemoryRouter>
      <BacklogSheet item={idea(over)} open onClose={() => {}} />
    </MemoryRouter>,
  );
const author = () => screen.queryByTestId("note-author");

describe("who wrote an idea's closing note", () => {
  it("shows Robotita, as the name that opens who Robotita is, on a note the routine wrote", () => {
    sheet({ resolution_note_by_id: "triage" });
    expect(author()?.textContent).toBe("Written by Robotita");
    expect(author()?.querySelector("button")?.textContent).toBe("Robotita");
    expect(author()?.querySelector("button")?.getAttribute("aria-haspopup")).toBe("dialog");
    expect(author()?.querySelector("[data-assistant]")).not.toBeNull();
    expectSentenceCase(author()!);
  });

  it("shows the owner by name, with no assistant button, on a note the owner wrote", () => {
    sheet({ status: "declined", resolution_note: "Closed that week", resolution_note_by_id: "u-blair" });
    // The person's avatar (their initial, hidden from screen readers) sits before the sentence.
    expect(author()?.lastElementChild?.textContent).toBe("Written by Blair");
    expect(author()?.querySelector("button")).toBeNull();
  });

  it("says nothing for a note older than the field, an id nobody knows, or an author with no note", () => {
    sheet({});
    expect(author()).toBeNull();
    cleanup();
    sheet({ resolution_note_by_id: "u-gone" });
    expect(author()).toBeNull();
    cleanup();
    sheet({ resolution_note: null, resolution_note_by_id: "triage" });
    expect(author()).toBeNull();
  });
});

describe("a new idea nobody has read (roadmap O.10g)", () => {
  const fresh = (over: Partial<BacklogItem> = {}): Partial<BacklogItem> => ({ status: "new", resolution_note: null, created_at: "2026-12-03T10:00:00.000Z", ...over });

  it("says nothing in the first day", () => {
    clock.now = Date.parse("2026-12-04T09:00:00Z");
    sheet(fresh());
    expect(screen.queryByTestId("idea-waiting")).toBeNull();
    expect(document.querySelector("[data-idea-waiting]")).toBeNull();
  });

  it("after a day, says it waits for the assistant under New, and that everyone can still react", () => {
    clock.now = Date.parse("2026-12-04T11:00:00Z");
    sheet(fresh());
    expect(document.querySelector("[data-idea-waiting]")?.textContent).toBe("· Waiting for Robotita");
    const note = screen.getByTestId("idea-waiting");
    expect(note.textContent).toBe("Robotita has not read this yet. Everyone can still react to it, and the owner can add it to the plan in Edit plan.");
    expect(note.querySelector("button")?.textContent).toBe("Robotita");
    expectSentenceCase(note);
  });

  it("where no assistant runs, waits for a trip owner (roadmap G.9)", () => {
    clock.now = Date.parse("2026-12-04T11:00:00Z");
    assistant.triage = { enabled: false, by_hand: true };
    sheet(fresh());
    assistant.triage = undefined;
    const note = screen.getByTestId("idea-waiting");
    expect(note.textContent).toBe("This waits for a trip owner, who can add it to the plan in Edit plan. Everyone can still react to it.");
    expect(note.querySelector("button")).toBeNull();
  });

  it("is only for an idea still New", () => {
    clock.now = Date.parse("2026-12-13T00:00:00Z");
    sheet(fresh({ status: "triaging" }));
    expect(screen.queryByTestId("idea-waiting")).toBeNull();
  });
});

describe("a time is promised only where a change wakes the assistant (roadmap G.5)", () => {
  afterEach(() => {
    assistant.triage = undefined;
    assistant.comments = [];
    assistant.mine = false;
  });
  const shown = (triage: Partial<TriageStatus>, over: Partial<BacklogItem>) => {
    assistant.triage = triage;
    sheet({ resolution_note: null, ...over });
    return document.querySelector("dialog")?.textContent ?? "";
  };
  const question: Partial<BacklogItem> = { status: "question" };
  const video: Partial<BacklogItem> = { status: "new", type: "tiktok", url: "https://video.example.com/1" };

  it("woken: says when the plan updates and when a video is read", () => {
    expect(shown({ enabled: true }, question)).toContain("The plan updates about 15 minutes later.");
    cleanup();
    expect(shown({ enabled: true }, video)).toContain("Videos are usually read within a day.");
  });

  it("on a schedule: the next time it runs, and no time", () => {
    const text = shown({ enabled: false, scheduled: true }, question);
    expect(text).toContain("Anyone can answer in the comments below. Once someone answers, the plan updates the next time Robotita checks the trip.");
    expect(text).not.toMatch(/minutes/);
    cleanup();
    expect(shown({ enabled: false, scheduled: true }, video)).not.toMatch(/within a day/);
  });

  it("on a schedule, a video waiting for a computer with no note says no time either", () => {
    const text = shown({ enabled: false, scheduled: true }, { ...video, status: "needs-local" });
    expect(text).toContain(t.collab.card.tiktokBlockedLater);
    expect(text).not.toMatch(/within a day/);
  });

  it("on a schedule, an answered question says when, with no condition", () => {
    assistant.comments = [{ user: "Blair", created_at: "2026-11-26T00:00:00.000Z" }];
    const text = shown({ enabled: false, scheduled: true }, question);
    expect(text).toContain("Answered by Blair. The plan updates the next time Robotita checks the trip.");
    expect(text).not.toContain("Once someone answers");
  });

  it("on a schedule, the author of a question asked of them is promised no time", () => {
    assistant.mine = true;
    const text = shown({ enabled: false, scheduled: true }, { ...question, question_for: "sharer" });
    expect(text).toContain("This question is for whoever added the idea.");
    expect(text).toContain("Once someone answers, the plan updates the next time Robotita checks the trip.");
    expect(text).not.toMatch(/minutes/);
  });

  it("neither: says nothing about when", () => {
    const text = shown({ enabled: false, scheduled: false }, question);
    expect(text).toContain("Anyone can answer in the comments below.");
    expect(text).not.toMatch(/minutes|plan updates/);
  });
});
