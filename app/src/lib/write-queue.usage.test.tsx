// @vitest-environment jsdom
/** R9: each queued write records its documented usage event; an Undo is the same name with detail "undo". */
import { act, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import usageDoc from "../../../docs/development/write-usage-events.md?raw";
import type { Me, PeopleState } from "@/shared/api";
import { PeopleProvider, usePeople, type PeopleApi } from "./people";
import "./people-writes";
import "./stop-edit-writes";
import "./plan-writes";
import { voteWrite } from "./people-writes";
import { usageNames } from "./write-queue";

const tracked = vi.hoisted(() => [] as [string, { detail?: string } | undefined][]);
vi.mock("./track", async (orig) => ({ ...(await orig<typeof import("./track")>()), track: (name: string, props?: { detail?: string }) => tracked.push([name, props]) }));

const alex: Me = { name: "Alex", email: "alex@example.com", role: "traveler", travelers: ["Alex", "Blair", "Casey"] };
const state = (): PeopleState => ({ me: alex, backlog: [], votes: [], comments: [], approvals: [], bookings: [], quotes: [], checklist: [], expenses: [], emails: [], attachments: [] });
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
let api: PeopleApi;
function Probe() {
  api = usePeople();
  return null;
}

beforeEach(() => {
  localStorage.clear();
  tracked.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => (String(url) === "/api/me" ? json(alex) : String(url) === "/api/state" ? json(state()) : init?.method === "GET" ? json({}) : json({ ok: true }))));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("usage events of queued writes", () => {
  it("docs/development/write-usage-events.md lists exactly the names the write kinds can record", () => {
    const block = usageDoc.split("<!-- write-usage:start -->")[1]?.split("<!-- write-usage:end -->")[0] ?? "";
    const documented = [...block.matchAll(/`([a-z][a-z0-9_.-]*)`/g)].map((m) => m[1]).sort();
    expect(documented).toEqual(usageNames());
  });

  it("records the documented names and details, and an Undo as the same name with detail undo", async () => {
    render(<PeopleProvider><Probe /></PeopleProvider>);
    await waitFor(() => expect(api.connection).toBe("online"));
    let undo: (() => void) | undefined;
    await act(async () => {
      await api.vote("h-1", 2);
      await api.vote("h-1", 0);
      await api.approve("cs-1", "changes", "No");
      await api.tick("prep-cash", true);
      await api.setStopOutcome("2026-11-18~n0", "skipped");
      ({ undo } = await api.write(voteWrite, { target_id: "h-2", value: 1 }));
    });
    await act(async () => {
      undo?.();
    });
    await waitFor(() => expect(tracked.at(-1)?.[0]).toBe("vote.set"));
    expect(tracked).toEqual([
      ["vote.set", undefined],
      ["vote.clear", undefined],
      ["approval.set", { detail: "changes" }],
      ["prep.tick", undefined],
      ["stop.outcome", { detail: "skipped" }],
      ["vote.set", undefined],
      ["vote.set", { detail: "undo" }],
    ]);
  });
});
