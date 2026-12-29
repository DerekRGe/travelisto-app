// @vitest-environment jsdom
/** A guide page with tasks: the row of each traveler's progress is named "Progress" in sentence case (roadmap R.2). */
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { expectSentenceCase } from "@/test/sentence-case";
import type { Page } from "@/shared/schema";
import { DocPage } from "./DocPage";
import type { ContentMock, PagesResult, PeopleData, PeopleMock } from "@/test/typed-mocks";

vi.mock("@/lib/people", () => ({
  usePeople: () => ({ travelers: ["Alex", "Blair"], isTicked: (id: string, user: string) => user === "Alex" && id === "t-1" } satisfies PeopleData),
  useOptionalPeople: () => null,
} satisfies PeopleMock));
vi.mock("@/lib/content", () => ({ usePages: () => ({ bySlug: new Map(), status: "ready", reload: () => {}, private: { status: "ready" } } satisfies PagesResult) } satisfies ContentMock));
vi.mock("@/components/Avatar", () => ({ Avatar: () => null }));
vi.mock("@/components/DocContent", () => ({ DocContent: () => null }));
vi.mock("@/components/planedit/EditPlanLink", () => ({ EditPlanLink: () => null }));

afterEach(cleanup);

const page = {
  slug: "hotels/places-to-stay",
  path: "hotels/places-to-stay.md",
  group: "hotels",
  title: "Places to stay",
  headings: [],
  html: '<ul><li data-task-id="t-1">Book the lodge</li><li data-task-id="t-2">Ask about parking</li></ul>',
  tasks: [{ id: "t-1", text: "Book the lodge", done: false }, { id: "t-2", text: "Ask about parking", done: false }],
} as unknown as Page;

it("names the progress row in sentence case, with each traveler's count", () => {
  render(<MemoryRouter><DocPage page={page} /></MemoryRouter>);
  const label = screen.getByText("Progress");
  expect(label.className).toContain("subhead");
  expectSentenceCase(label);
  expect(Array.from(label.parentElement!.querySelectorAll(".tabular-nums")).map((n) => n.textContent)).toEqual(["1/2", "0/2"]);
});
