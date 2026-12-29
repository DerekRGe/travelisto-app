/**
 * What the guide checks before it touches anything (roadmap O.5): that `--base` is a preview on this machine before the local token is read or
 * sent, that the preview's server reaches no outside service, and that the browser it needs is installed.
 */
import { existsSync } from "node:fs";
import { isLocalHostname } from "../../src/shared/local-host";

export class GuideRefused extends Error {}

/**
 * `--base` names a server that is already running. It must be an `http` address on this machine (`localhost`, a loopback address or a
 * `*.localhost` name) AND answer the preview's own developer route (`GET /api/dev/state` is 200 only where `DEV_PANEL=1`, worker/dev.ts).
 * Only then may the caller read `TRIAGE_TOKEN` and send it. Returns the origin, with a trailing slash.
 */
export async function checkBase(base: string, fetchFn: typeof fetch = fetch): Promise<string> {
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    throw new GuideRefused(`--base "${base}" is not an address. Give the preview's address, like http://localhost:5173/.`);
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (url.protocol !== "http:" || !(isLocalHostname(hostname) && !hostname.endsWith(".test"))) {
    throw new GuideRefused(`--base must be a preview on this machine (http://localhost…, a loopback address or *.localhost), not ${url.origin}. The guide sends the local TRIAGE_TOKEN to it, so it never goes to another address. Nothing was sent.`);
  }
  let status: number | undefined;
  try {
    status = (await fetchFn(new URL("/api/dev/state", url.origin), { redirect: "manual" })).status;
  } catch {
    status = undefined;
  }
  if (status !== 200) {
    throw new GuideRefused(`${url.origin} did not answer as a local preview with the developer panel on (GET /api/dev/state gave ${status ?? "no answer"}). Start one with npm run preview:local, or leave --base out. The token was not read.`);
  }
  return `${url.origin}/`;
}

/** The dev server's extra variables for a guide build: every call that would leave the Worker fails at once (worker/log.ts `outbound`). */
export const guideServerEnv = (): Record<string, string> => ({ DEV_NO_OUTBOUND: "1" });

/** The sentence to show when Playwright's Chromium is not installed, or null when it is. */
export function missingBrowser(executablePath: string, exists: (p: string) => boolean = existsSync): string | null {
  return exists(executablePath) ? null : "The guide needs Playwright's Chromium, which is not installed here. Run:  npx playwright install chromium  (from app/), then npm run guide again.";
}
