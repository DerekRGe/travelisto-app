// @vitest-environment jsdom
/** A block's card: the places within a walk that are not in it sit under "Also nearby", a sentence-case heading (roadmap R.2). */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { expectSentenceCase } from "@/test/sentence-case";
import { BlockCard } from "./BlockCard";
import type { StopView } from "./Timeline";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

vi.mock("@/lib/people", () => ({ usePeople: () => ({ isTraveler: true, readOnly: false } satisfies PeopleData) } satisfies PeopleMock));
vi.mock("@/lib/day-plan", () => ({ useCanEditDay: () => true }));
vi.mock("./went", () => ({ useMarkStop: () => () => {} }));
vi.mock("./StopEdits", () => ({ EditedLine: () => null, useBlockMember: () => () => {} }));

afterEach(cleanup);

const view = {
  stop: { time: "13:00", end: "18:00", title: "Market Lane", kind: "shopping" },
  name: "Market Lane",
  key: "2027-02-10#market-lane",
  block: { rows: [], nearby: [{ item: { id: "sh-kiln", name_en: "Kiln Street Pottery" }, km: 0.3 }] },
} as unknown as StopView;

it("heads the places near a block with Also nearby, in sentence case", () => {
  render(<BlockCard view={view} selected={false} onOpen={() => {}} onOpenPlace={() => {}} canTick={false} />);
  const heading = screen.getByRole("heading", { level: 4, name: "Also nearby" });
  expect(heading.className).toContain("subhead");
  expectSentenceCase(heading);
  const list = heading.nextElementSibling as HTMLElement;
  expect(within(list).getByText(/Kiln Street Pottery/)).toBeTruthy();
  expect(within(list).getByRole("button", { name: /Kiln Street Pottery/ })).toBeTruthy();
});

it("has no Also nearby heading when nothing is near", () => {
  render(<BlockCard view={{ ...view, block: { rows: [], nearby: [] } } as unknown as StopView} selected={false} onOpen={() => {}} onOpenPlace={() => {}} canTick={false} />);
  expect(screen.queryByRole("heading", { name: "Also nearby" })).toBeNull();
});
