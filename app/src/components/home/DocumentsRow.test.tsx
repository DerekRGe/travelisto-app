// @vitest-environment jsdom
/**
 * The Documents row on Home (roadmap F.7; docs/evidence/F.2/finding.md), in each phase: what changed since the last visit, the count and
 * whether the documents are on this device, the invite while planning, and nothing for a follower. Where each phase's Home puts it is
 * tested with that Home (HomeFinalWeek, HomeTrip, HomeAfter).
 */
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocumentsSeen } from "@/lib/documents";
import type { DocumentFile, DocumentLanguage, TripDocument } from "@/shared/trip-documents";

const s = vi.hoisted(() => ({
  documents: null as TripDocument[] | null,
  seen: { visit: null, opened: {} } as DocumentsSeen,
  saved: { known: false as boolean, has: (_: TripDocument): boolean => false },
  people: { isTraveler: true, isFamily: false, readOnly: false, me: { admin: true } } as PeopleData,
}));
vi.mock("@/lib/people", () => ({ useOptionalPeople: () => s.people, usePeople: () => s.people } satisfies PeopleMock));
vi.mock("@/lib/documents", async (orig) => ({
  ...(await orig<typeof import("@/lib/documents")>()),
  useDocuments: () => ({ documents: s.documents, status: s.documents ? "ready" : "loading", reload: async () => {} }),
  useDocumentsSeen: () => s.seen,
}));
vi.mock("@/lib/documents-saved", () => ({ useSavedDocuments: () => s.saved }));

import { DocumentsRow } from "./DocumentsRow";
import { installFixtureSettings } from "../../test/trip-settings";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const file = (version: number, updatedAt: string): DocumentFile => ({ contentType: "application/pdf", size: 1000, version, updatedAt, url: "/x" });
const en = (title: string, f: DocumentFile | null): DocumentLanguage => ({ lang: "en", title, file: f });
const doc = (id: string, createdAt: string, f: DocumentFile): TripDocument => ({ id, languages: [en(`Doc ${id}`, f)], audience: { kind: "travelers" }, topic: null, position: 0, addedBy: "acc-1", createdAt, updatedAt: createdAt });

const VISIT = "2027-01-03T00:00:00.000Z";
/** Two added since the last visit, one replaced since it, two unchanged. */
const FIVE = [
  doc("a", "2027-01-04T00:00:00.000Z", file(1, "2027-01-04T00:00:00.000Z")),
  doc("b", "2027-01-05T00:00:00.000Z", file(1, "2027-01-05T00:00:00.000Z")),
  doc("c", "2026-12-25T00:00:00.000Z", file(2, "2027-01-04T00:00:00.000Z")),
  doc("d", "2026-12-25T00:00:00.000Z", file(1, "2026-12-25T00:00:00.000Z")),
  doc("e", "2026-12-26T00:00:00.000Z", file(1, "2026-12-26T00:00:00.000Z")),
];

const show = (mode: "planning" | "final-week" | "trip" | "after") =>
  render(
    <MemoryRouter>
      <DocumentsRow mode={mode} />
    </MemoryRouter>,
  );
const row = () => screen.queryByRole("link", { name: /^Documents/ });

beforeEach(() => {
  installFixtureSettings({ languages: ["en", "es-MX"] });
  s.documents = FIVE;
  s.seen = { visit: VISIT, opened: {} };
  s.saved = { known: false, has: () => false };
  s.people = { isTraveler: true, isFamily: false, readOnly: false, me: { admin: true } };
});
afterEach(cleanup);

describe("the Documents row on Home", () => {
  it.each(["planning", "final-week", "trip"] as const)("%s: what changed since the last visit, then the count; it opens Documents", (mode) => {
    show(mode);
    const link = row()!;
    expect(link).toHaveAttribute("href", "/documents");
    expect(link).toHaveTextContent("Documents");
    expect(screen.getByText("2 new and 1 updated since your last visit")).toBeInTheDocument();
    // Whether they are on this device is said only once it is known (F.6's cache): until then, the count alone.
    expect(screen.getByText("5 documents")).toBeInTheDocument();
  });

  it("the change line says only what happened, and nothing on a first visit or once all are seen", () => {
    s.documents = FIVE.slice(2);
    show("trip");
    expect(screen.getByText("1 updated since your last visit")).toBeInTheDocument();
    cleanup();
    s.documents = FIVE.slice(0, 1);
    show("trip");
    expect(screen.getByText("1 new since your last visit")).toBeInTheDocument();
    cleanup();
    s.seen = { visit: null, opened: {} };
    s.documents = FIVE;
    show("trip");
    expect(row()).toHaveTextContent(/^Documents5 documents$/);
  });

  it("says whether the documents are on this device once that is known", () => {
    s.saved = { known: true, has: () => true };
    show("final-week");
    expect(screen.getByText("5 documents · all saved on this device")).toBeInTheDocument();
    cleanup();
    s.saved = { known: true, has: (d) => d.id !== "b" };
    show("final-week");
    expect(screen.getByText("5 documents · 1 not on this device yet")).toBeInTheDocument();
    cleanup();
    s.documents = FIVE.slice(3, 4);
    s.saved = { known: true, has: () => true };
    show("final-week");
    expect(screen.getByText("1 document · saved on this device")).toBeInTheDocument();
  });

  it("after the trip: the count only, nothing about changes or the device", () => {
    s.saved = { known: true, has: () => false };
    show("after");
    expect(row()).toHaveTextContent(/^Documents5 documents$/);
  });

  it("while planning with none yet, it invites the first one (an owner, who can add); in other phases it is not shown", () => {
    s.documents = [];
    show("planning");
    expect(row()).toHaveTextContent("Add a PDF for the group to read, like a packing list.");
    for (const mode of ["final-week", "trip", "after"] as const) {
      cleanup();
      show(mode);
      expect(row(), mode).toBeNull();
    }
    // Only an owner adds (decided 2026-12-09): a traveler is not invited to.
    cleanup();
    s.people = { ...s.people, me: { admin: false } };
    show("planning");
    expect(row()).toBeNull();
    s.people = { ...s.people, me: { admin: true } };
    // Nothing can be added on an archived trip or in a preview: no invite.
    cleanup();
    s.people = { ...s.people, readOnly: true };
    show("planning");
    expect(row()).toBeNull();
  });

  it("while the list loads: planning keeps its place in the grid with the title alone; the other phases wait", () => {
    s.documents = null;
    show("planning");
    expect(row()).toHaveTextContent(/^Documents$/);
    cleanup();
    show("trip");
    expect(row()).toBeNull();
  });

  it("is never shown to a follower, or to a traveler previewing the family view", () => {
    s.people = { isTraveler: false, isFamily: true, readOnly: false };
    for (const mode of ["planning", "final-week", "trip", "after"] as const) {
      show(mode);
      expect(row(), mode).toBeNull();
      cleanup();
    }
  });
});
