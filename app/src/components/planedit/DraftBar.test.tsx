// @vitest-environment jsdom
/** The draft check's report: the things to look at sit under a sentence-case heading of their own (roadmap R.2). */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { expectSentenceCase } from "@/test/sentence-case";
import { DraftBar } from "./DraftBar";
import type { ContentMock, PeopleData, PeopleMock } from "@/test/typed-mocks";

const check = vi.hoisted(() => ({ answer: { errors: [] as string[], warnings: [] as string[] }, draft: { version: 3 as number | null, changes: 2 } }));

vi.mock("@/lib/plan-draft", () => ({
  useDraft: () => ({ data: { version: check.draft.version, source: {}, budgetIds: [] }, changes: check.draft.changes, onPhone: 0, parked: 0, status: "ready", reload: () => {} }),
  checkDraft: () => Promise.resolve(check.answer),
  publishDraft: vi.fn(),
}));
vi.mock("@/lib/plan-check", () => ({ explain: (message: string) => ({ text: message }) }));
vi.mock("@/lib/people", () => ({ usePeople: () => ({ readOnly: false, online: true } satisfies PeopleData) } satisfies PeopleMock));
vi.mock("@/lib/content", () => ({ reloadPlan: () => {} } satisfies ContentMock));

afterEach(() => {
  cleanup();
  check.draft = { version: 3, changes: 2 };
});

it("with nothing to publish, says so and disables Publish", () => {
  check.draft = { version: 3, changes: 0 };
  render(<MemoryRouter><DraftBar /></MemoryRouter>);
  expect(screen.getByText("No changes waiting to be published")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement).disabled).toBe(true);
});

it("a plan never published says so instead of \"nothing waiting\", and Publish is on", () => {
  check.draft = { version: null, changes: 0 };
  render(<MemoryRouter><DraftBar /></MemoryRouter>);
  expect(screen.getByText("This plan has not been published yet. Publish it so everyone sees it.")).toBeTruthy();
  expect(screen.queryByText("No changes waiting to be published")).toBeNull();
  expect((screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement).disabled).toBe(false);
});

it("with changes waiting, counts them and Publish is on", () => {
  render(<MemoryRouter><DraftBar /></MemoryRouter>);
  expect(screen.getByText("2 changes not published")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement).disabled).toBe(false);
});

it("lists a check's warnings under a sentence-case heading, after its errors", async () => {
  check.answer = { errors: ["The first day has no city."], warnings: ["A hotel has no price.", "A stop has no time."] };
  render(<MemoryRouter><DraftBar /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: "Check" }));
  const warnings = await screen.findByRole("heading", { level: 3, name: "2 things to look at" });
  expect(warnings.className).toContain("subhead");
  expectSentenceCase(warnings);
  // The report's own heading counts the errors.
  expectSentenceCase(screen.getByRole("region", { name: "Check result" }).querySelector("h2")!);
  expect(screen.getByText("A stop has no time.")).toBeTruthy();
});
