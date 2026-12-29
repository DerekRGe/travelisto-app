/** What the guide checks before it touches anything (scripts/guide/safety.ts), and that its server reaches no outside service. */
import { describe, expect, it, vi } from "vitest";
import { previewEnv } from "../preview-setup";
import { checkBase, GuideRefused, guideServerEnv, missingBrowser } from "./safety";

const answering = (status: number) => vi.fn(async (..._args: unknown[]) => new Response("{}", { status })) as unknown as ReturnType<typeof vi.fn> & typeof fetch;

describe("--base", () => {
  it("refuses a public address without asking it anything", async () => {
    for (const base of ["https://trip.example.com/", "http://trip.example.com:5173/", "https://localhost.example.com/", "http://evil-127.0.0.1.example.com/", "http://192.168.1.20:5173/", "http://trip.test/"]) {
      const ask = answering(200);
      await expect(checkBase(base, ask), base).rejects.toThrow(GuideRefused);
      expect(ask, base).not.toHaveBeenCalled();
    }
  });

  it("refuses something that is not an address, and https even on this machine", async () => {
    const ask = answering(200);
    await expect(checkBase("not a url", ask)).rejects.toThrow(/not an address/);
    await expect(checkBase("https://localhost:5173/", ask)).rejects.toThrow(/on this machine/);
    expect(ask).not.toHaveBeenCalled();
  });

  it("refuses a local server that is not a preview with the panel on, saying the token was not read", async () => {
    await expect(checkBase("http://localhost:5173/", answering(404))).rejects.toThrow(/developer panel on.*gave 404.*token was not read/);
    const down = vi.fn(async (..._args: unknown[]): Promise<Response> => {
      throw new Error("refused");
    });
    await expect(checkBase("http://127.0.0.1:5173/", down as unknown as typeof fetch)).rejects.toThrow(/no answer/);
  });

  it("accepts a preview on this machine and returns its origin", async () => {
    const ask = answering(200);
    expect(await checkBase("http://localhost:5173/some/path", ask)).toBe("http://localhost:5173/");
    expect(await checkBase("http://127.0.0.1:4000", ask)).toBe("http://127.0.0.1:4000/");
    expect(await checkBase("http://portal.localhost:4000/", ask)).toBe("http://portal.localhost:4000/");
    expect(String(ask.mock.calls[0][0])).toBe("http://localhost:5173/api/dev/state");
  });
});

describe("the guide's server", () => {
  it("is told to reach no outside service", () => {
    expect(guideServerEnv()).toEqual({ DEV_NO_OUTBOUND: "1" });
  });

  it("gets that flag as the dev server's own variable, beside the panel, and never from the preview's shared environment", () => {
    expect({ DEV_PANEL: "1", ...guideServerEnv() }).toMatchObject({ DEV_PANEL: "1", DEV_NO_OUTBOUND: "1" });
    expect(previewEnv({}, "/app", "/plan").DEV_NO_OUTBOUND).toBeUndefined();
  });
});

describe("the browser", () => {
  it("says how to install it when it is missing, and nothing when it is there", () => {
    expect(missingBrowser("/no/chromium", () => false)).toMatch(/npx playwright install chromium/);
    expect(missingBrowser("/some/chromium", () => true)).toBeNull();
  });
});
