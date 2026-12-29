/**
 * A claimed run, kept for the rest of the run. Each Bash call in a cloud session is a fresh shell, so the `export` lines `agent claim`
 * prints are gone by the next command. `agent claim` also writes them here (a private file outside the repository), the command-line
 * tools read them back when `TRIP_RUN_TOKEN` is not in their environment, and `agent release` deletes the file.
 *
 * The file is `$TRIP_CLAIM_FILE`, else `~/.trip-engine/run-claim.json` (the folder mode 700, the file mode 600). It holds the run token,
 * so it is never in the repository and never printed. A claim is used only for the trip it was made for: when the environment names
 * another trip (`TRIP_API_URL`) or another run (`TRIP_RUN_ID`), or the token has expired, it is ignored. One file holds one claim: a
 * second `agent claim` is refused while an unexpired one is saved (`release` it, or give the session its own `TRIP_CLAIM_FILE`).
 */
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface Claim {
  api_url: string;
  run: string;
  token: string;
  expires_at: string;
}

type Env = Record<string, string | undefined>;

export const claimPath = (env: Env = process.env): string => env.TRIP_CLAIM_FILE || join(homedir(), ".trip-engine", "run-claim.json");

export function writeClaim(claim: Claim, env: Env = process.env): void {
  const file = claimPath(env);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(claim), { mode: 0o600 });
  chmodSync(file, 0o600); // a file that already existed keeps its old mode otherwise
}

export function readClaim(env: Env = process.env): Claim | null {
  try {
    const c = JSON.parse(readFileSync(claimPath(env), "utf8")) as Partial<Claim>;
    return typeof c.api_url === "string" && typeof c.run === "string" && typeof c.token === "string" && typeof c.expires_at === "string" ? (c as Claim) : null;
  } catch {
    return null;
  }
}

/** Delete the claim: every claim when `run` is not given, else only that run's (a later run's claim stays). */
export function deleteClaim(env: Env = process.env, run?: string): void {
  const c = readClaim(env);
  if (run && c && c.run !== run) return;
  rmSync(claimPath(env), { force: true });
}

/** The saved claim that is still good, or null. */
export function liveClaim(env: Env = process.env, now = Date.now()): Claim | null {
  const c = readClaim(env);
  return c && Date.parse(c.expires_at) > now ? c : null;
}

const same = (a: string, b: string) => a.replace(/\/+$/, "") === b.replace(/\/+$/, "");

/**
 * The environment with the claimed run filled in, when it has no run token of its own. Nothing is filled in when the environment
 * already has a token, when it names another trip, or when the claim has expired.
 */
export function withClaim(env: Env, now = Date.now()): Env {
  if (env.TRIP_RUN_TOKEN) return env;
  const c = readClaim(env);
  if (!c || Date.parse(c.expires_at) <= now) return env;
  if (env.TRIP_API_URL && !same(env.TRIP_API_URL, c.api_url)) return env;
  if (env.TRIP_RUN_ID && env.TRIP_RUN_ID !== c.run) return env; // an explicit other run is not the saved one
  return { ...env, TRIP_API_URL: c.api_url, TRIP_RUN_ID: env.TRIP_RUN_ID || c.run, TRIP_RUN_TOKEN: c.token };
}
