/**
 * The engine's upstream repository (roadmap O.21): where an engine bug found on a self-hosted copy is reported. A feedback issue that
 * is filed in some other repository ends with a "Report this upstream" link to it (worker/feedback-issue.ts).
 * The default is the one public repository the engine is released from; a fork sets `UPSTREAM_REPO` to its own, or "off" for no link.
 */
import type { Env } from "./env";

export const DEFAULT_UPSTREAM_REPO = "DerekRGe/travelisto-app";

/** The upstream as `owner/name`, or null when the link is off. A value that is not a repository name falls back to the default. */
export function upstreamRepo(env: Pick<Env, "UPSTREAM_REPO">): string | null {
  const v = env.UPSTREAM_REPO?.trim();
  if (!v) return DEFAULT_UPSTREAM_REPO;
  if (v.toLowerCase() === "off") return null;
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(v) ? v : DEFAULT_UPSTREAM_REPO;
}
