/** What /api/state says about the assistant (roadmap G.5): which AI it is, and whether a change wakes it or only its schedule runs it. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TriageStatus } from "../src/shared/api";
import type { Env } from "./env";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});

const WAKE_UP = { ROUTINE_FIRE_URL: "https://routine.test/fire", ROUTINE_FIRE_TOKEN: "t" };

async function status(settings: Partial<Env>): Promise<TriageStatus> {
  const before = { ...h.env };
  Object.assign(h.env, settings);
  try {
    return (await h.call("GET", "/api/state")).json.triage as TriageStatus;
  } finally {
    Object.assign(h.env, { ASSISTANT: undefined, AGENT_TOKEN: undefined, ROUTINE_FIRE_URL: undefined, ROUTINE_FIRE_TOKEN: undefined }, before);
  }
}

describe("the assistant in the trip's state", () => {
  it.each([
    ["a wake-up", { ...WAKE_UP, AGENT_TOKEN: "a" }, { enabled: true, scheduled: false, assistant: "claude" }],
    ["a schedule only", { AGENT_TOKEN: "a" }, { enabled: false, scheduled: true, assistant: "claude" }],
    ["neither", {}, { enabled: false, scheduled: false, assistant: "claude" }],
    ["ChatGPT with Claude's address left behind", { ...WAKE_UP, AGENT_TOKEN: "a", ASSISTANT: "chatgpt" }, { enabled: false, scheduled: true, assistant: "chatgpt" }],
    ["none, with every secret still there", { ...WAKE_UP, AGENT_TOKEN: "a", ASSISTANT: "none" }, { enabled: false, scheduled: false }],
    ["none in capitals and spaces", { ...WAKE_UP, AGENT_TOKEN: "a", ASSISTANT: " NONE " }, { enabled: false, scheduled: false }],
    ["Gemini with no token", { ASSISTANT: "gemini" }, { enabled: false, scheduled: false, assistant: "gemini" }],
  ])("%s", async (_name, settings, expected) => {
    const got = await status(settings);
    expect(got).toMatchObject(expected);
    // Missing altogether with `none`.
    expect(got.assistant).toBe((expected as Partial<TriageStatus>).assistant);
    // Only `none` says that people do its work by hand (roadmap G.9): a wake-up not set up yet does not.
    expect(got.by_hand).toBe(!("assistant" in expected));
  });
});

describe("whether a run is going on", () => {
  const put = (key: string, value: string) => h.tripDb.prepare("INSERT INTO meta (key,value,updated_at) VALUES (?,?,'t') ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(key, value).run();
  it("says so while its lock is live, and gives the last start and finish otherwise", async () => {
    const [started, finished] = ["2027-01-02T03:04:05.000Z", "2027-01-02T04:05:06.000Z"];
    await put("triage_started_at", started);
    await put("triage_finished_at", finished);
    const at = new Date(Date.now() - 60_000).toISOString();
    await put("triage_lock", JSON.stringify({ run: "r", at }));
    try {
      expect(await status({})).toMatchObject({ running: true, last_started_at: at, last_finished_at: finished });
      await put("triage_lock", JSON.stringify({ run: "r", at: new Date(Date.now() - 2 * 3_600_000).toISOString() }));
      expect(await status({})).toMatchObject({ running: false, last_started_at: started, last_finished_at: finished });
    } finally {
      await h.tripDb.prepare("DELETE FROM meta WHERE key LIKE 'triage_%'").run();
    }
  });
});

describe("a trip that waits for its first outline", () => {
  it("does not wait where no assistant runs", async () => {
    await h.tripDb.prepare("INSERT INTO meta (key,value,updated_at) VALUES ('setup','{}','t') ON CONFLICT(key) DO UPDATE SET value=excluded.value").run();
    expect((await status({})).kickoff_waiting).toBe(true);
    expect((await status({ ASSISTANT: "none" })).kickoff_waiting).toBe(false);
  });

  it.each([
    ["its route sketches are with the owner", "kickoff_stage", "research"],
    ["the outline is done", "kickoff_done_at", "2027-01-02T03:04:05.000Z"],
  ])("stops waiting once %s", async (_when, key, value) => {
    await h.tripDb.prepare("INSERT INTO meta (key,value,updated_at) VALUES ('setup','{}','t') ON CONFLICT(key) DO UPDATE SET value=excluded.value").run();
    expect((await status({})).kickoff_waiting).toBe(true);
    await h.tripDb.prepare("INSERT INTO meta (key,value,updated_at) VALUES (?,?,'t')").bind(key, value).run();
    try {
      expect((await status({})).kickoff_waiting).toBe(false);
    } finally {
      await h.tripDb.prepare("DELETE FROM meta WHERE key=?").bind(key).run();
    }
  });
});
