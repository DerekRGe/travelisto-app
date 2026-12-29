// @vitest-environment jsdom
/** The keepsake's photos by day: each day's group has a sentence-case heading with its count (roadmap R.2). */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { expectSentenceCase } from "@/test/sentence-case";
import type { JournalPost } from "@/shared/api";
import { KeepsakeGallery } from "./KeepsakeGallery";

vi.mock("@/components/keepsake/KeepsakePhotos", () => ({ PhotoGrid: () => null }));

afterEach(cleanup);

const post = (id: string, trip_date: string, photos: string[]): JournalPost => ({ id, author: "Blair", trip_date, kind: null, items: [], item: null, body: "", travelers_only: false, created_at: `${trip_date}T01:00:00Z`, mine: false, photos });

it("heads each day's photos with the day and how many, in sentence case", () => {
  render(<KeepsakeGallery posts={[post("a", "2027-02-10", ["p1", "p2", "p3"]), post("b", "2027-02-11", ["p4"])]} open={() => {}} />);
  const headings = screen.getAllByRole("heading", { level: 3 });
  expect(headings.map((h) => h.textContent)).toEqual(["Wed 10 Feb · 3 photos", "Thu 11 Feb · 1 photo"]);
  for (const h of headings) {
    expect(h.className).toContain("subhead");
    expectSentenceCase(h);
  }
  // Each group is a region named by its day.
  expect(screen.getByRole("region", { name: "Wed 10 Feb" })).toBeTruthy();
});
