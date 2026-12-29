// @vitest-environment jsdom
/**
 * A5: the plan draft follows the account, whether or not the editor is open. The editor loads one account's draft, an
 * edit of theirs is still unanswered and a second read is still on its way; the editor closes; the account changes
 * (the real account lifecycle, useAccountSession); the editor opens again. The next account must see its own draft
 * only, and nothing that lands late for the first account may reach it. The Worker is a stand-in `fetch`.
 */
import { act, cleanup, render, renderHook, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftAnswer } from "@/shared/plan/draft";
import { emptyPlanSource } from "@/shared/plan/source";
import type { Me } from "@/shared/api";
import { installFixtureSettings } from "@/test/trip-settings";

const people = vi.hoisted(() => ({ current: {} as PeopleData }));
vi.mock("@/lib/people", async (orig) => ({
  ...(await orig<typeof import("@/lib/people")>()),
  usePeople: () => people.current,
  useOptionalPeople: () => people.current,
} satisfies PeopleMock));
// The page's frame (title, the trip's guides) has nothing to do with the draft.
vi.mock("@/components/FeatureScaffold", () => ({ FeatureScaffold: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

import { begin, draftState, loadDraft, resetDraft, viewOf } from "@/lib/plan-draft";
import { clearPrivateSession, useAccountSession } from "@/lib/people-session";
import PlanEditPage from "./PlanEditPage";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const first = { email: "first@example.com", name: "First", role: "traveler", admin: true } as unknown as Me;
const second = { email: "second@example.com", name: "Second", role: "traveler", admin: true } as unknown as Me;

function answer(names: string[], unpublished = 0): DraftAnswer {
  const source = emptyPlanSource();
  source.items.restaurants = { ...source.items.restaurants, present: true, rows: names.map((n) => ({ id: n, name_en: n, status: "chosen" })) };
  return { source, version: 1, unpublished, stamps: undefined, budgetIds: [] } as unknown as DraftAnswer;
}
const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

/** Every GET /api/plan/draft waits until the test answers it, in the order they were asked. */
let reads: { resolve: (r: Response) => void }[];
beforeEach(() => {
  installFixtureSettings();
  localStorage.clear();
  resetDraft();
  reads = [];
  answered = 0;
  skip = -1;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url === "/api/plan/draft") return new Promise<Response>((resolve) => reads.push({ resolve }));
    return new Response("{}", { status: 404 });
  });
});
afterEach(() => cleanup());

/** Answer every read asked so far (up to `n`) that has no answer yet. */
let answered = 0;
function answerUpTo(n: number, body: DraftAnswer) {
  for (; answered < n; answered++) if (answered !== skip) reads[answered].resolve(reply(body));
}
/** The read the test answers by hand (the first account's late one). */
let skip = -1;
const restaurants = () => viewOf(draftState())?.source.items.restaurants.rows.map((r) => r.id) ?? [];
const openEditor = () =>
  render(
    <MemoryRouter initialEntries={["/plan/edit"]}>
      <Routes>
        <Route path="/plan/edit/*" element={<PlanEditPage />} />
      </Routes>
    </MemoryRouter>,
  );
const asPeople = (me: Me, gen: number) => ({ me, viewer: me, isTraveler: true, isFamily: false, connection: "online" as const, pendingWrites: 0, accountGeneration: gen });

describe("A5: an account change clears the draft while the editor is closed", () => {
  it("load, leave the editor, switch account, reopen: the next account sees only its own draft", async () => {
    const session = renderHook(() => useAccountSession());
    act(() => session.result.current.setAccount(first));
    people.current = asPeople(first, session.result.current.accountGen.current);

    // The first account opens the editor and its draft loads (each part of the editor may ask; all get the same answer).
    const editor = openEditor();
    await waitFor(() => expect(reads.length).toBeGreaterThan(0));
    await act(async () => answerUpTo(reads.length, answer(["first-only"], 2)));
    await waitFor(() => expect(draftState().status).toBe("ready"));
    expect(restaurants()).toEqual(["first-only"]);

    // An edit still unanswered, and a second read of the draft still on its way.
    const edit = begin({ type: "put", coll: "restaurants", key: "first-edit", row: { id: "first-edit", name_en: "first-edit" } });
    const late = reads.length;
    skip = late;
    const lateRead = loadDraft();
    await waitFor(() => expect(reads.length).toBe(late + 1));

    // The editor closes, then the account changes.
    editor.unmount();
    act(() => session.result.current.setAccount(second));
    expect(draftState().status).toBe("idle");
    expect(viewOf(draftState())).toBeUndefined();

    // The editor opens again for the second account: it reads the draft afresh.
    people.current = asPeople(second, session.result.current.accountGen.current);
    openEditor();
    await waitFor(() => expect(reads.length).toBeGreaterThan(late + 1));
    const secondReads = reads.length;

    // The first account's read lands now, after the switch, while the second's is still on its way.
    await act(async () => {
      reads[late].resolve(reply(answer(["first-only", "first-late"], 5)));
      await lateRead;
    });
    expect(restaurants()).toEqual([]);

    await act(async () => answerUpTo(secondReads, answer(["second-only"], 0)));
    await waitFor(() => expect(draftState().status).toBe("ready"));
    expect(restaurants()).toEqual(["second-only"]);

    // The first account's edit is answered at last: it may not touch the second account's draft.
    act(() => edit.settle({ changed: true, updated_at: "t9" }));
    act(() => edit.queued());
    act(() => edit.drop());
    expect(restaurants()).toEqual(["second-only"]);
    expect(viewOf(draftState())?.unpublished).toBe(0);
    expect(draftState().waiting).toEqual([]);
    expect(reads).toHaveLength(secondReads);
  });

  it("sign-out (the private-session clean-up) empties the draft too", async () => {
    await act(async () => {
      const read = loadDraft();
      await waitFor(() => expect(reads).toHaveLength(1));
      answerUpTo(1, answer(["first-only"]));
      await read;
    });
    begin({ type: "put", coll: "restaurants", key: "x", row: { id: "x" } });
    await clearPrivateSession();
    expect(draftState().status).toBe("idle");
    expect(draftState().waiting).toEqual([]);
    expect(viewOf(draftState())).toBeUndefined();
  });
});
