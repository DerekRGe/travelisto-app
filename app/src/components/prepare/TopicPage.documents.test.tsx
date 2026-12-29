// @vitest-environment jsdom
/** A Prepare topic page shows the trip's documents with that topic (roadmap F.7), between "Your tasks" and the tips, each opening the reader. */
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Page } from "@/shared/schema";
import type { DocumentFile, TripDocument } from "@/shared/trip-documents";

const s = vi.hoisted(() => ({ documents: null as TripDocument[] | null }));
vi.mock("./usePrep", () => ({
  usePrep: () => ({
    myTasks: [],
    tasks: [],
    tips: [{ id: "t1", topic: "money", kind: "tip", title: "Carry a card", added_on: "2026-12-25" }],
    today: "2026-12-25",
    isDone: () => false,
    loaded: true,
    me: { name: "Alex" },
    people: { connection: "online" },
  }),
}));
vi.mock("./Tips", () => ({ TipCards: () => null, FixCards: () => null, PhraseCards: () => null }));
vi.mock("./AddTask", () => ({ AddTaskButton: () => null }));
vi.mock("@/components/DocContent", () => ({ DocContent: () => null }));
vi.mock("@/lib/documents", async (orig) => ({
  ...(await orig<typeof import("@/lib/documents")>()),
  useDocuments: () => ({ documents: s.documents, status: s.documents ? "ready" : "loading", reload: async () => {} }),
}));

import { TopicPage } from "./TopicPage";
import { installFixtureSettings } from "../../test/trip-settings";

const file: DocumentFile = { contentType: "application/pdf", size: 1000, version: 1, updatedAt: "2026-12-25T00:00:00.000Z", url: "/x" };
const doc = (id: string, topic: TripDocument["topic"], languages: TripDocument["languages"]): TripDocument => ({ id, languages, audience: { kind: "travelers" }, topic, position: 0, addedBy: "acc-1", createdAt: "2026-12-25T00:00:00.000Z", updatedAt: "2026-12-25T00:00:00.000Z" });

const page = { topic: "money", title: "Money", tldr: [], html: "" } as unknown as Page;
const show = () =>
  render(
    <MemoryRouter>
      <TopicPage page={page} />
    </MemoryRouter>,
  );

beforeEach(() => installFixtureSettings({ languages: ["en", "es-MX"] }));
afterEach(cleanup);

it("lists the documents with this topic between Your tasks and the tips, each opening the reader, and none of another topic", () => {
  s.documents = [
    doc("cash", "money", [{ lang: "en", title: "Cash and cards", file }, { lang: "es-MX", title: "Efectivo y tarjetas", file }]),
    doc("rates", "money", [{ lang: "es-MX", title: "Tipos de cambio", file }]),
    doc("bags", "packing", [{ lang: "en", title: "What to pack", file }]),
  ];
  show();
  const order = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
  expect(order.indexOf("Your tasks")).toBeLessThan(order.indexOf("Documents"));
  expect(order.indexOf("Documents")).toBeLessThan(order.indexOf("Tips"));
  const list = screen.getByRole("region", { name: "Documents" });
  const links = within(list).getAllByRole("link");
  expect(links.map((a) => a.getAttribute("href"))).toEqual(["/documents/cash", "/documents/rates"]);
  expect(links[0]).toHaveTextContent("Cash and cards");
  expect(links[0]).toHaveTextContent("In English and Spanish");
  // Titled only in Spanish: shown in Spanish, said to be in Spanish, and marked as such for a screen reader.
  expect(within(links[1]).getByText("Tipos de cambio")).toHaveAttribute("lang", "es-MX");
  expect(links[1]).toHaveTextContent("Only in Spanish");
  expect(within(list).queryByText("What to pack")).toBeNull();
});

it("shows nothing while the list loads, for a follower (never asked), or when no document has this topic", () => {
  s.documents = null;
  show();
  expect(screen.queryByRole("region", { name: "Documents" })).toBeNull();
  cleanup();
  s.documents = [doc("bags", "packing", [{ lang: "en", title: "What to pack", file }])];
  show();
  expect(screen.queryByRole("region", { name: "Documents" })).toBeNull();
});
