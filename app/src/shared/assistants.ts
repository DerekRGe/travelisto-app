/**
 * The AIs that can run a deployment's assistant (the Worker variable `ASSISTANT`), shared by the Worker, the app and the command-line
 * tools. How the Worker wakes each one is worker/assistant.ts. The product and maker names are here once, for every language.
 */
export const ASSISTANTS = ["claude", "chatgpt", "gemini"] as const;
export type Assistant = (typeof ASSISTANTS)[number];
export const DEFAULT_ASSISTANT: Assistant = "claude";

export const ASSISTANT_PRODUCTS: Record<Assistant, { product: string; maker: string }> = {
  claude: { product: "Claude", maker: "Anthropic" },
  chatgpt: { product: "ChatGPT", maker: "OpenAI" },
  gemini: { product: "Gemini", maker: "Google" },
};

/** The setting that says this deployment runs no assistant. */
export const NO_ASSISTANT = "none";

/** The setting as the Worker reads it: null for "none"; unset or misspelt is Claude. */
export const assistantOf = (raw: unknown): Assistant | null => {
  const name = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (name === NO_ASSISTANT) return null;
  return ASSISTANTS.find((a) => a === name) ?? DEFAULT_ASSISTANT;
};
