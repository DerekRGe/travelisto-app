// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ preview: false }));
vi.mock("@/lib/people", () => ({
  usePeople: () => ({ me: { name: "Alex", preview: mocked.preview }, readOnly: mocked.preview, isTicked: () => undefined, ticksFor: () => [], tick: vi.fn() } satisfies PeopleData),
} satisfies PeopleMock));

import { DocContent } from "./DocContent";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const html = `<ul class="contains-task-list">
  <li class="task-list-item" data-task-id="p#t1"><input type="checkbox" disabled> Buy a roaming eSIM
    <ul><li class="task-list-item" data-task-id="p#t2"><input type="checkbox" disabled> Airalo</li></ul>
  </li>
  <li class="task-list-item" data-task-id="p#t3"><input type="checkbox" disabled checked> Download Apple Pay</li>
</ul>`;

describe("task checkboxes in documents", () => {
  it("say 'Preview: read-only' when disabled by a preview", () => {
    mocked.preview = true;
    render(
      <MemoryRouter>
        <DocContent html={html} />
      </MemoryRouter>,
    );
    expect(screen.getAllByRole("checkbox")[0].getAttribute("title")).toBe("Preview: read-only");
    mocked.preview = false;
  });

  it("are named by their task text, nested detail excluded", () => {
    render(
      <MemoryRouter>
        <DocContent html={html} />
      </MemoryRouter>,
    );
    expect(screen.getByRole("checkbox", { name: "Mark done: Buy a roaming eSIM" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Mark done: Download Apple Pay" })).toBeTruthy();
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
  });
});
