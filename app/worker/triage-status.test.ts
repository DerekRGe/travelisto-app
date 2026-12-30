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

describe("a trip that waits for its first outline", () => {
  it("does not wait where no assistant runs", async () => {
    await h.tripDb.prepare("INSERT INTO meta (key,value,updated_at) VALUES ('setup','{}','t') ON CONFLICT(key) DO UPDATE SET value=excluded.value").run();
    expect((await status({})).kickoff_waiting).toBe(true);
    expect((await status({ ASSISTANT: "none" })).kickoff_waiting).toBe(false);
  });
});
