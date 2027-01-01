import { describe, expect, it } from "vitest";
import { ApiError, imagePut } from "./api";

/** An engine that answers what it is told, in order, and the waits the importer made. */
function engine(answers: (() => Response)[]) {
  const waits: number[] = [];
  const said: string[] = [];
  let asked = 0;
  const cfg = {
    base: "http://localhost:1",
    env: { TRIAGE_TOKEN: "t" },
    fetch: (async () => answers[Math.min(asked++, answers.length - 1)]()) as typeof fetch,
    sleep: async (ms: number) => void waits.push(ms),
    say: (line: string) => void said.push(line),
  };
  return { cfg, waits, said, asked: () => asked };
}
const busy = (after?: string) => () => new Response(JSON.stringify({ error: "Too many changes; try again in a minute" }), { status: 429, headers: after ? { "retry-after": after } : {} });
const put = (cfg: Parameters<typeof imagePut>[0]) => imagePut(cfg, "0123456789ab-t.webp", new Uint8Array([1]));

describe("the importer and the engine's limit of changes a minute", () => {
  it("waits as long as the engine says, then sends the same file again", async () => {
    const e = engine([busy("7"), busy(), () => new Response("{}")]);
    expect((await put(e.cfg)).status).toBe(200);
    expect(e.waits).toEqual([7000, 60_000]); // a minute when the engine does not say
    expect(e.asked()).toBe(3);
    expect(e.said).toHaveLength(2);
  });

  it("gives up on a longer wait, on a limit that never clears, and at once on any other refusal", async () => {
    const long = engine([busy("3600")]);
    await expect(put(long.cfg)).rejects.toThrow(/429: Too many changes/);
    expect(long.waits).toEqual([]);
    const never = engine([busy("1")]);
    await expect(put(never.cfg)).rejects.toThrow(ApiError);
    expect(never.waits).toHaveLength(10);
    const refused = engine([() => new Response(JSON.stringify({ error: "no" }), { status: 403 })]);
    await expect(put(refused.cfg)).rejects.toThrow(/403: no/);
    expect(refused.asked()).toBe(1);
  });
});
