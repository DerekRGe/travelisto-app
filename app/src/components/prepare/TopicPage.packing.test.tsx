// @vitest-environment jsdom
/** W-F14: the packing page is the list. It is titled for what it is, open, and straight after the summary; other guides stay folded at the bottom. */
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import type { Page } from "@/shared/schema";

vi.mock("./usePrep", () => ({
  usePrep: () => ({ myTasks: [], tasks: [], tips: [], today: "2026-12-25", isDone: () => false, loaded: true, me: { name: "Alex" }, people: { connection: "online" } }),
}));
vi.mock("@/components/DocContent", () => ({ DocContent: ({ html }: { html: string }) => <div>{html.replace(/<[^>]+>/g, "")}</div> }));

import { TopicPage } from "./TopicPage";

afterEach(cleanup);

const page = (topic: string): Page => ({ topic, title: "A guide", tldr: ["The short version"], html: '<h2 id="clothes">Clothes</h2><p>Socks and a coat</p>' }) as unknown as Page;
const show = (p: Page) => render(<MemoryRouter><TopicPage page={p} /></MemoryRouter>);

it("packing: 'Packing list' comes right after the summary, before the tasks, and its sections are open", () => {
  show(page("packing"));
  expect(screen.getByText("Socks and a coat")).toBeTruthy();
  const order = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
  expect(order.indexOf("Packing list")).toBeGreaterThan(-1);
  expect(order.indexOf("Packing list")).toBeLessThan(order.indexOf("Your tasks"));
  expect(screen.queryByText("Full guide and sources")).toBeNull();
});

it("another guide keeps its folded full guide at the bottom", () => {
  show(page("money"));
  expect(screen.queryByText("Socks and a coat")).toBeNull();
  const order = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
  expect(order.at(-1)).toBe("Full guide and sources");
  expect(order).not.toContain("Packing list");
});
