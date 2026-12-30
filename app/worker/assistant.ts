/**
 * Which AI runs this deployment's assistant, and how the Worker wakes it (roadmap G.2): the `ASSISTANT` variable.
 *
 *   claude   (the default, also when unset or misspelt) a Claude Code scheduled task. It has a web address that starts it, so the
 *            Worker sends the request that address expects, when ROUTINE_FIRE_URL and ROUTINE_FIRE_TOKEN are both set
 *   chatgpt  a schedule in Codex Cloud. No web request can start it, so the Worker sends none: its schedule does the work alone
 *   gemini   an Antigravity cloud automation. No documented web request starts it, so none is sent either
 *
 *   none     no assistant: nothing is sent, and the app says the owner adds new ideas. Only the exact word means this
 *
 * Why each is so: docs/development/architecture.md → "Which agent can run the assistant". A misspelt name is Claude rather than no
 * wake-up, so a typo never quietly stops the wake-ups of a copy that had them. A Claude address and token left behind after a change
 * of assistant are not used.
 *
 *   wakeRequest(env, "New work is waiting in the queue.")   // { url, init } for fetch, or null: nothing to send
 */
import { type Assistant, assistantOf } from "../src/shared/assistants";
import { tripSettings } from "../src/shared/trip-settings";

export { ASSISTANTS, type Assistant, assistantOf } from "../src/shared/assistants";

/** The settings read here (worker/env.ts). Its own shape, not `Env`, so the command-line tools can import this file too. */
export interface WakeEnv {
  ASSISTANT?: string;
  ROUTINE_FIRE_URL?: string;
  ROUTINE_FIRE_TOKEN?: string;
}
export interface WakeRequest {
  url: string;
  init: { method: "POST"; headers: Record<string, string>; body: string };
}

/** The request that starts each assistant with `text`, or null when it has none or its settings are missing. */
const WAKE: Record<Assistant, (env: WakeEnv, text: string) => WakeRequest | null> = {
  claude: ({ ROUTINE_FIRE_URL: url, ROUTINE_FIRE_TOKEN: token }, text) =>
    url && token
      ? {
          url,
          init: {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "anthropic-beta": "experimental-cc-routine-2026-04-01",
              "anthropic-version": "2023-06-01",
              "content-type": "application/json",
            },
            body: JSON.stringify({ text }),
          },
        }
      : null,
  chatgpt: () => null,
  gemini: () => null,
};

export const wakeRequest = (env: WakeEnv, text: string): WakeRequest | null => {
  const assistant = assistantOf(env.ASSISTANT);
  return assistant ? WAKE[assistant](env, text) : null;
};
/**
 * Which assistant runs for THIS trip, read inside its scope (runWithTrip, worker/trip-context.ts): null when the copy runs none
 * (`ASSISTANT=none`) or the trip's owner turned it off (roadmap G.11). Everything that promises or starts a run's work for one trip
 * asks this; `wakeRequest` and `canWake` stay about the whole copy. A turn-off reaches every Worker isolate within the settings
 * cache's life (TRIP_TTL_MS, worker/trips.ts).
 */
export const tripAssistant = (env: WakeEnv): Assistant | null => (tripSettings().assistantOff ? null : assistantOf(env.ASSISTANT));

/** Whether a change can wake the assistant here. False: it runs on its own schedule only, or not at all. */
export const canWake = (env: WakeEnv): boolean => wakeRequest(env, "") !== null;
