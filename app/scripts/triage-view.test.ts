/**
 * Roadmap 5.2: the triage client reads the trip's draft plan through the API, never a plan folder, and a claimed run's token comes
 * first. These are the printouts the trip skills read, worked out from a draft (here the fixture plan, as the API would send it).
 */
import { describe, expect, it } from "vitest";
import type { BookingReport, Vote } from "../src/shared/api";
import type { StopEdit } from "../src/shared/stop-edits";
import { FIXTURE_ROOT } from "./content-root";
import { readPlanFolder } from "./plan-folder";
import { type PlanView, bookableRows, bookingLine, discoverSummary, itemIndex, stopEditLines, stopOrderLines, stopReviewLines, summary, triageToken, votesReport } from "./triage-view";

const view: PlanView = { source: readPlanFolder(FIXTURE_ROOT), localCurrency: "EUR" };
const DAY = "2027-02-10";

describe("triage view: from the draft plan, not a plan folder", () => {
  it("a run token comes before the shared triage token", () => {
    const env = (vars: Record<string, string>) => (k: string) => vars[k] ?? "";
    expect(triageToken(env({ TRIP_RUN_TOKEN: "run", TRIAGE_TOKEN: "shared" }))).toBe("run");
    expect(triageToken(env({ TRIAGE_TOKEN: "shared" }))).toBe("shared");
    expect(triageToken(env({}))).toBe("");
  });

  it("names a stop edit's stop from the draft's day, and lists the day an edit lands on", () => {
    const edit = { id: "se-1", date: DAY, action: "drop", stop_key: `${DAY}~lx-belem-walk`, set_by: "Alex", set_at: "2027-02-10T20:00:00Z" } as StopEdit;
    expect(stopEditLines(edit, view)[0]).toContain('DROP "Belém riverside walk"');
    const gone = { ...edit, stop_key: `${DAY}~nowhere` };
    expect(stopEditLines(gone, view)[0]).toContain("not in the day's plan");
    const review = stopReviewLines({ ...edit, action: "move", to_date: DAY } as StopEdit, view).join("\n");
    expect(review).toContain("city lisbon, overnight lx-casa-rio");
    expect(review).toMatch(/09:30–11:00 {2}Belém riverside walk \[lx-belem-walk\] \(activity\)/);
    expect(stopReviewLines({ ...edit, date: "2030-01-01" } as StopEdit, view).join("\n")).toContain("no such day in the plan");
  });

  it("shows a saved order against the draft's order", () => {
    const keys = [`${DAY}~lx-miradouro-cafe`, `${DAY}~lx-belem-walk`, `${DAY}~lx-santa-luzia`];
    const lines = stopOrderLines({ date: DAY, stop_keys: keys, set_by: "Blair", set_at: "2027-02-10T08:00:00Z" }, view);
    expect(lines.slice(1)).toEqual(["      1. Lunch at Miradouro Cafe  (was 2)", "      2. Belém riverside walk  (was 1)", "      3. Santa Luzia lookout (optional)"]);
  });

  it("knows the items, the same-day rows and the reactions from the draft", () => {
    expect(itemIndex(view.source).get("lx-belem-walk")).toMatchObject({ file: "experiences", city: "lisbon", date: DAY, status: "chosen" });
    expect(bookableRows(view.source).some((r) => r.id === "lx-belem-walk")).toBe(true);
    const votes = [{ target_id: "lx-belem-walk", user: "Casey", value: 2, updated_at: "2026-12-25T10:00:00Z" }] as Vote[];
    expect(votesReport(votes, { stars: true }, view.source)).toContain("★ lx-belem-walk  Belém riverside walk (experiences, lisbon, chosen, on 2027-02-10)");
  });

  it("states a locked amount in the trip's own currency, whatever it is", () => {
    const b = { id: "bk-1", target_id: "lx-belem-walk", user: "Alex", provider: "Test Tours", cost: 20, currency: "USD", cost_local: 18.5, fx: { rate_date: "2026-12-26" }, created_at: "2026-12-26T00:00:00Z" } as unknown as BookingReport;
    expect(bookingLine(b, "EUR")).toContain("20 USD (= 18.5 EUR at ECB 2026-12-26)");
    expect(bookingLine({ ...b, currency: "EUR" }, "EUR")).not.toContain("(=");
  });

  it("summarises the pending work", () => {
    const text = summary({ backlog: [], bookings: [], approvals: [], comments: [], stop_orders: [] }, view);
    expect(text).toContain("Ideas to triage: 0");
    expect(text).toContain("Edits onto a day after tomorrow, to review once: 0");
    expect(text).toContain("Photos to replace or find (references/photos.md): 0");
  });

  it("lists a photo request with its item's name, the photo to replace, the reason as quoted words, and the photos never to use again", () => {
    const id = view.source.items.experiences.rows[0].id;
    const name = itemIndex(view.source).get(id)?.name;
    const base = { item_id: id, status: "open" as const, requested_by: "seed-blair", requested_by_name: "Blair", created_at: "2026-12-03T10:00:00.000Z" };
    const text = summary(
      {
        backlog: [],
        bookings: [],
        approvals: [],
        comments: [],
        photo_requests: [
          { ...base, id: "pr-1", file: "0123456789ab", reason: "wrong\nplace", tried: ["0123456789ab", "ba9876543210"] },
          { ...base, id: "pr-2", reason: "", tried: [] },
        ],
      },
      view,
    );
    expect(text).toContain("Photos to replace or find (references/photos.md): 2");
    expect(text).toContain(`  [pr-1] ${id} (${name}): replace 0123456789ab  -- by Blair 2026-12-03: 'wrong place'`);
    expect(text).toContain("      already shown for this item, never again: 0123456789ab, ba9876543210");
    expect(text).toContain(`  [pr-2] ${id} (${name}): no photo yet, find one  -- by Blair 2026-12-03`);
  });
  it("says whether the trip's sites to search are due a look, and when they are, each site, its limits and what was read", () => {
    const brief = {
      due: true,
      reason: "daily" as const,
      last_done_at: "2026-12-02T10:00:00.000Z",
      revision: "2-0badc0de",
      sources: [
        { url: "https://guide.example.org/eat", label: "The city guide", kinds: ["food" as const] },
        { url: "https://listings.example.com", label: null, kinds: ["food" as const, "things" as const, "shops" as const] },
      ],
      dates: { start: "2027-01-29", end: "2027-02-25" },
      caps: { per_run: 8, per_source: 3, pages_per_source: 6 },
      looked: { "https://guide.example.org/eat": ["https://guide.example.org/eat/a"] },
    };
    const text = discoverSummary(brief);
    expect(text.split("\n")[0]).toBe("Sites to search: DUE (a day has passed since the last look)");
    expect(text).toContain("2027-01-29 to 2027-02-25");
    expect(text).toContain("at most 6 pages read on one site, 3 options added from one site, 8 options in the run");
    expect(text).toContain("https://guide.example.org/eat  (The city guide)  for: food  -- 1 page already read");
    expect(text).toContain("https://listings.example.com  for: food, things, shops  -- 0 pages already read");
    // The list has a name the report sends back, and a section takes only the pages under it.
    expect(text).toContain('revision 2-0badc0de: the report sends it back as "revision"');
    expect(text).toContain("takes only pages at or under that path");
    // Not due: one line, so a run with no such work reads nothing more.
    expect(discoverSummary({ ...brief, due: false, reason: "not_due" })).toBe("Sites to search: not due (they were looked through less than a day ago)");
    expect(discoverSummary({ ...brief, due: false, reason: "no_sources", sources: [] })).toBe("Sites to search: not due (the trip has no sites to search)");
  });
});
