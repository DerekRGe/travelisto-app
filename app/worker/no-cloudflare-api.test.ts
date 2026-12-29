/**
 * The Worker never calls the Cloudflare API (decision 2026-12-04, docs/decisions.md: "The Worker gets no Cloudflare API token; a new
 * trip's hostname is attached by hand"). The narrowest token that could attach a hostname could change the live trip apps' Workers.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const WORKER = dirname(fileURLToPath(import.meta.url));
const SRC = join(WORKER, "..", "src");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
  });
}

// Built from pieces so that this file itself does not contain what it forbids.
const FORBIDDEN = new RegExp([["api", "cloudflare", "com"].join("\\."), ["CF", "API", "TOKEN"].join("_")].join("|"), "i");

describe("no Cloudflare API", () => {
  it("is called by nothing the Worker or the app ships", () => {
    const hits = [...sources(WORKER), ...sources(SRC)].filter((f) => FORBIDDEN.test(readFileSync(f, "utf8"))).map((f) => f.slice(WORKER.length - "worker".length));
    expect(
      hits,
      "Worker and app source must not name the Cloudflare API host or hold an API token setting. The Worker holds no Cloudflare token: a new trip's hostname is attached by hand in the dashboard and only CONFIRMED by the engine (worker/address-proof.ts). Read the 2026-11-27 entry in docs/decisions.md and docs/hosting/trip-addresses.md before changing this.",
    ).toEqual([]);
  });
});
