/**
 * Which AI runs this deployment's assistant, and how the Worker wakes it (roadmap G.2): the `ASSISTANT` variable.
 *
 *   claude   (the default, also when unset or misspelt) a Claude Code scheduled task. It has a web address that starts it, so the
 *            Worker sends the request that address expects, when ROUTINE_FIRE_URL and ROUTINE_FIRE_TOKEN are both set
 *   chatgpt  a schedule in Codex Cloud. No web request can start it, so the Worker sends none: its schedule does the work alone
 *   gemini   an Antigravity cloud automation. No documented web request starts it, so none is sent either
 *
 * Why each is so: docs/development/architecture.md → "Which agent can run the assistant". A misspelt name is Claude rather than no
 * wake-up, so a typo never quietly stops the wake-ups of a copy that had them. A Claude address and token left behind after a change
 * of assistant are not used.
 *
 *   wakeRequest(env, "New work is waiting in the queue.")   // { url, init } for fetch, or null: nothing to send
 */
export const ASSISTANTS = ["claude", "chatgpt", "gemini"] as const;
export type Assistant = (typeof ASSISTANTS)[number];
export const DEFAULT_ASSISTANT: Assistant = "claude";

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

/** The setting as the Worker reads it. */
export const assistantOf = (raw: unknown): Assistant => {
  const name = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return ASSISTANTS.find((a) => a === name) ?? DEFAULT_ASSISTANT;
};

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

export const wakeRequest = (env: WakeEnv, text: string): WakeRequest | null => WAKE[assistantOf(env.ASSISTANT)](env, text);
/** Whether a change can wake the assistant here. False: it runs on its own schedule only, or not at all. */
export const canWake = (env: WakeEnv): boolean => wakeRequest(env, "") !== null;
