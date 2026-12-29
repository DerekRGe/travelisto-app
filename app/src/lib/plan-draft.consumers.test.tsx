// @vitest-environment jsdom
/**
 * Q.18: every screen that reads the draft calls useDraft(). Several of them render together on Edit plan, and the first
 * read used to be started once per screen (a request each, counted by the zone's rate limit). One read serves them all.
 */
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyPlanSource } from "@/shared/plan/source";
import { resetDraft, useDraft } from "./plan-draft";

function Consumer() {
  const { status } = useDraft();
  return <p>{status}</p>;
}

describe("the draft's first read", () => {
  beforeEach(() => resetDraft());
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("is one request however many screens ask for the draft at once", async () => {
    const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify({ source: emptyPlanSource(), version: 1, unpublished: 0, stamps: {}, budgetIds: [] }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const { findAllByText } = render(
      <>
        <Consumer />
        <Consumer />
        <Consumer />
      </>,
    );
    expect(await findAllByText("ready")).toHaveLength(3);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(fetchMock.mock.calls.filter(([url]) => String(url) === "/api/plan/draft")).toHaveLength(1);
  });
});
