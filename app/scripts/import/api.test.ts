import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, attachmentOpens, imagePut } from "./api";

/** An engine that answers what it is told, in order, and the waits the importer made. */
function engine(answers: (() => Response)[]) {
  const waits: number[] = [];
  const said: string[] = [];
  const sent: unknown[] = [];
  let asked = 0;
  const cfg = {
    base: "http://localhost:1",
    env: { TRIAGE_TOKEN: "t" },
    fetch: (async (url: string, init: RequestInit) => {
      sent.push([init.method, url, [...((init.body as Uint8Array | undefined) ?? [])], (init.headers as Record<string, string>).authorization]);
      return answers[Math.min(asked++, answers.length - 1)]();
    }) as unknown as typeof fetch,
    sleep: async (ms: number) => void waits.push(ms),
    say: (line: string) => void said.push(line),
  };
  return { cfg, waits, said, sent, asked: () => asked };
}
const busy = (after?: string) => () => new Response(JSON.stringify({ error: "Too many changes; try again in a minute" }), { status: 429, headers: after ? { "retry-after": after } : {} });
afterEach(() => void vi.useRealTimers());
const put = (cfg: Parameters<typeof imagePut>[0]) => imagePut(cfg, "0123456789ab-t.webp", new Uint8Array([1, 2]));

describe("the importer and the engine's limit of changes a minute", () => {
  it("waits as long as the engine says, then sends the same file again", async () => {
    const e = engine([busy("7"), busy(), () => new Response("{}")]);
    expect((await put(e.cfg)).status).toBe(200);
    expect(e.waits).toEqual([7000, 60_000]); // a minute when the engine does not say
    const one = ["PUT", "http://localhost:1/api/triage/images/0123456789ab-t.webp", [1, 2], "Bearer t"];
    expect(e.sent).toEqual([one, one, one]); // the same request, file and all
    expect(e.said).toHaveLength(2);
  });

  it("reads a wait given as a date", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-02T08:00:00Z") });
    const e = engine([busy("Sat, 02 Jan 2027 08:00:10 GMT"), () => new Response("{}")]);
    expect((await put(e.cfg)).status).toBe(200);
    expect(e.waits).toEqual([10_000]);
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

describe("the check that an imported ticket opens", () => {
  it("waits when it is told to slow down, and says a ticket does not open only when the engine says so", async () => {
    const e = engine([busy("10"), () => new Response("%PDF")]);
    expect(await attachmentOpens(e.cfg, "at-1")).toBe("opens");
    expect(e.waits).toEqual([10_000]);
    const one = [undefined, "http://localhost:1/api/triage/files/at-1", [], "Bearer t"];
    expect(e.sent).toEqual([one, one]);
    const gone = engine([() => new Response("{}", { status: 404 })]);
    expect(await attachmentOpens(gone.cfg, "at-1")).toBe("does not open");
    expect(gone.asked()).toBe(1);
  });
});
