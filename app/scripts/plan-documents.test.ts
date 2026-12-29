/**
 * `plan documents` (roadmap F.3), the parts that need no Worker: the pairing of files across languages, the local file checks, the titles,
 * and the dry run (nothing is sent without --yes). Every folder here is made up in a temporary directory.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DOCUMENT_MAX_BYTES } from "../src/shared/trip-documents";
import { UsageError } from "./plan";
import { documents, fileProblem, pairFiles, pairingKey, titleKeyOf } from "./plan-documents";

const scratch = mkdtempSync(join(tmpdir(), "plan-documents-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const PDF = (n = 0) => Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(n, 0x20)]);
let n = 0;
/** A folder of `{ "en/01-a.pdf": bytes }` files. */
function folder(files: Record<string, Buffer | string>): string {
  const dir = join(scratch, `f${++n}`);
  mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  return dir;
}

describe("pairing files across languages", () => {
  it("pairs by leading number, else by shared name, and a file in one language only is a document with one file", () => {
    const pairs = pairFiles({
      en: ["01-packing.pdf", "2_airport.pdf", "Arrival Guide.pdf", "only-english.pdf"],
      "es-MX": ["1 equipaje.pdf", "02.pdf", "arrival-guide.pdf"],
    });
    expect(pairs).toEqual([
      { key: "n:1", files: { en: "01-packing.pdf", "es-MX": "1 equipaje.pdf" } },
      { key: "n:2", files: { en: "2_airport.pdf", "es-MX": "02.pdf" } },
      { key: "s:arrival-guide", files: { en: "Arrival Guide.pdf", "es-MX": "arrival-guide.pdf" } },
      { key: "s:only-english", files: { en: "only-english.pdf" } },
    ]);
  });

  it("refuses two candidates for one pair in one language, naming both files", () => {
    expect(() => pairFiles({ en: ["1-packing.pdf", "01-guide.pdf"] })).toThrow(/en\/1-packing\.pdf and en\/01-guide\.pdf both pair as "1" in en/);
    expect(() => pairFiles({ "es-MX": ["maps.pdf", "Maps.PDF"] })).toThrow(/es-MX\/maps\.pdf and es-MX\/Maps\.PDF/);
  });

  it("keys a title the way a file is keyed", () => {
    expect(pairingKey("007-x.pdf")).toBe("n:7");
    expect(pairingKey("2024 plan.pdf")).toBe("n:2024");
    expect(pairingKey("2024plan.pdf")).toBe("s:2024plan");
    expect(titleKeyOf("01")).toBe("n:1");
    expect(titleKeyOf("Arrival_Guide")).toBe("s:arrival-guide");
  });

  it("checks a file as the server does: empty, too large, not a PDF", () => {
    expect(fileProblem(PDF())).toBeNull();
    expect(fileProblem(new Uint8Array())).toMatch(/empty/);
    expect(fileProblem(Buffer.from("<html>"))).toMatch(/not a PDF/);
    expect(fileProblem(PDF(DOCUMENT_MAX_BYTES))).toMatch(/limit is 15728640 bytes \(15 MB\)/);
  });
});

describe("plan documents (no Worker)", () => {
  type Sent = { method: string; url: string; key: string | null };
  const sent: Sent[] = [];
  let account: string;
  let writeResponse: (request: Sent) => Response;
  const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const request = { method: init?.method ?? "GET", url, key: new Headers(init?.headers).get("x-idempotency-key") };
    sent.push(request);
    if (url.endsWith("/api/trip/settings")) return Response.json({ languages: ["en", "es-MX"] });
    if (url.endsWith("/api/me")) return Response.json({ id: account });
    if (request.method === "GET") return Response.json({ documents: [] });
    return writeResponse(request);
  }) as typeof fetch;
  const cfg = { base: "https://trip.example.test", env: {}, fetch: fakeFetch, as: "alex@example.com" };
  beforeEach(() => {
    sent.length = 0;
    account = "acct-1";
    writeResponse = () => Response.json({ id: "doc-x", languages: [] }, { status: 201 });
  });

  async function run(args: string[], ask?: (q: string) => Promise<string>) {
    const lines: string[] = [];
    const code = await documents(args, cfg, { UsageError, out: (l) => lines.push(l), ask }).catch((e: Error) => {
      lines.push(`THROWN ${e.constructor.name}: ${e.message}`);
      return e instanceof UsageError ? 2 : 1;
    });
    return { code, text: lines.join("\n") };
  }
  const writes = () => sent.filter((s) => s.method !== "GET");

  const full = () =>
    folder({
      "en/01-packing.pdf": PDF(),
      "es-MX/1-equipaje.pdf": PDF(5),
      "en/airport.pdf": PDF(),
      "titles.json": JSON.stringify({
        "1": { en: "Packing guide", "es-MX": "Guía de equipaje" },
        airport: { en: "At the airport", "es-MX": "En el aeropuerto" },
      }),
    });

  it("prints what add-folder would do, and sends nothing without --yes", async () => {
    const dir = full();
    const r = await run(["add-folder", dir, "--for", "acct-1", "--topic", "packing"]);
    expect(r.code).toBe(0);
    expect(r.text).toContain("would add 2 documents:");
    expect(r.text).toContain("1. 1 (for named: acct-1, topic packing)");
    expect(r.text).toContain(`en: "Packing guide"  <- ${dir}/en/01-packing.pdf (9 bytes)`);
    expect(r.text).toContain(`es-MX: "Guía de equipaje"  <- ${dir}/es-MX/1-equipaje.pdf (14 bytes)`);
    expect(r.text).toContain('es-MX: "En el aeropuerto"  (no file)');
    expect(r.text).toContain("dry run: nothing was uploaded. Add --yes");
    expect(writes()).toEqual([]);
  });

  it("reports a file the server would refuse, in the dry run, and with --yes sends nothing at all", async () => {
    const dir = folder({ "en/1-a.pdf": PDF(), "es-MX/1-a.pdf": "not a pdf", "titles.json": JSON.stringify({ 1: { en: "A", "es-MX": "A" } }) });
    for (const args of [["add-folder", dir], ["add-folder", dir, "--yes"]]) {
      const r = await run(args);
      expect(r.code).toBe(1);
      expect(r.text).toMatch(/refused locally: .*es-MX\/1-a\.pdf is not a PDF/);
      expect(r.text).toContain("nothing was uploaded");
    }
    expect(writes()).toEqual([]);
  });

  it("refuses two candidates in one language, a folder that is not a trip language, and titles that are missing", async () => {
    const two = await run(["add-folder", folder({ "en/1-a.pdf": PDF(), "en/01-b.pdf": PDF() })]);
    expect(two.code).toBe(2);
    expect(two.text).toMatch(/en\/01-b\.pdf and en\/1-a\.pdf/);

    const odd = await run(["add-folder", folder({ "fr/1-a.pdf": PDF() })]);
    expect(odd.code).toBe(2);
    expect(odd.text).toMatch(/not one of the trip's languages \(en, es-MX\)/);

    const lacking = folder({ "en/1-a.pdf": PDF(), "titles.json": JSON.stringify({ 1: { en: "A" } }) });
    const none = await run(["add-folder", lacking]);
    expect(none.code).toBe(2);
    expect(none.text).toMatch(/titles missing for "1" in es-MX/);
    expect(writes()).toEqual([]);
  });

  it.each([
    ["1", "01", "1-guide", "1"],
    ["Arrival_Guide", "arrival guide", "arrival-guide", "arrival-guide"],
  ])("refuses titles keys %s and %s that refer to the same document", async (first, second, file, label) => {
    const dir = folder({
      [`en/${file}.pdf`]: PDF(),
      "titles.json": JSON.stringify({ [first]: { en: "A", "es-MX": "A" }, [second]: { en: "B", "es-MX": "B" } }),
    });
    const r = await run(["add-folder", dir, "--yes"]);
    expect(r.code).toBe(2);
    expect(r.text).toContain(`"${first}" and "${second}" both match "${label}"`);
    expect(writes()).toEqual([]);
  });

  it.each(["seconds", "HTTP date"])("honors Retry-After in %s without changing the operation key", async (format) => {
    vi.useFakeTimers();
    try {
      const dir = full();
      writeResponse = (request) => {
        if (writes().length === 2) {
          const delay = format === "seconds" ? "2" : new Date(Math.floor(Date.now() / 1000) * 1000 + 2_000).toUTCString();
          return Response.json({ error: "Too many uploads" }, { status: 429, headers: { "Retry-After": delay } });
        }
        return Response.json({ id: "doc-x", languages: [] }, { status: request.method === "POST" ? 201 : 200 });
      };
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      const pending = run(["add-folder", dir, "--yes"]);
      await vi.advanceTimersByTimeAsync(1_999);
      expect(writes().map((r) => r.method)).toEqual(["POST", "PUT"]);
      await vi.advanceTimersByTimeAsync(1);
      const r = await pending;
      expect(r.code).toBe(0);
      expect(r.text).toContain("retrying in 2s");
      expect(writes().map((r) => r.method)).toEqual(["POST", "PUT", "PUT", "POST"]);
      expect(writes()[2]).toEqual(writes()[1]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("resumes a partial import with the same keys, including a write whose response was lost", async () => {
    const dir = full();
    const args = ["add-folder", dir, "--yes"];
    const stored = new Map<string, string>();
    writeResponse = ({ method, key, url }) => {
      if (!key) throw new Error("missing operation key");
      const prior = stored.get(key);
      if (prior) return Response.json({ id: prior });
      const id = method === "POST" ? `doc-${stored.size}` : new URL(url).pathname.split("/")[4];
      stored.set(key, id);
      if (stored.size === 2) throw new Error("connection lost after writing the translation");
      return Response.json({ id });
    };

    const interrupted = await run(args);
    expect(interrupted.code).toBe(1);
    expect(interrupted.text).toContain("1. 1 (doc-0): could not confirm the es-MX upload");
    const code = interrupted.text.match(/add --resume (\S+) to the same command/)?.[1];
    expect(code).toBeDefined();
    const firstAttempts = writes();

    account = "acct-2";
    expect((await run([...args, "--resume", code!])).text).toContain("does not match this trip, account or import");
    account = "acct-1";
    const airport = join(dir, "en", "airport.pdf");
    writeFileSync(airport, PDF(1));
    expect((await run([...args, "--resume", code!])).code).toBe(2);
    expect(writes()).toEqual(firstAttempts);
    writeFileSync(airport, PDF());
    const resumed = await run([...args, "--resume", code!]);
    expect(resumed.code).toBe(0);
    expect(resumed.text).toContain("added doc-0: en (9 bytes), es-MX (14 bytes)");
    expect(resumed.text).toContain("added doc-2: en (9 bytes)");
    expect(writes().slice(2, 4)).toEqual(firstAttempts);
    expect(stored.size).toBe(3);

    expect((await run(args)).code).toBe(0);
    expect(stored.size).toBe(6);
  });

  it("asks for a missing title at a terminal, and checks what was typed", async () => {
    const dir = folder({ "en/1-a.pdf": PDF() });
    const asked: string[] = [];
    const typed = ["A title", "Un título"];
    const r = await run(["add-folder", dir], async (q) => (asked.push(q), typed.shift() ?? ""));
    expect(r.code).toBe(0);
    expect(asked).toHaveLength(2);
    expect(r.text).toContain('en: "A title"');
    expect(r.text).toContain('es-MX: "Un título"');
    const long = await run(["add-folder", dir], async () => "x".repeat(81));
    expect(long.code).toBe(2);
    expect(long.text).toMatch(/1 to 80 characters/);
  });

  it("dry-runs add and refuses what is missing, for add, replace and remove", async () => {
    const file = join(folder({ "a.pdf": PDF() }), "a.pdf");
    const add = await run(["add", file, "--lang", "en", "--title", "en=Guide", "--title", "es-MX=Guía"]);
    expect(add.code).toBe(0);
    expect(add.text).toContain("would add 1 document");
    expect((await run(["add", file, "--lang", "en", "--title", "en=Guide"])).text).toMatch(/needs a title in every language of the trip: add --title es-MX=<text>/);
    expect((await run(["replace", "doc-1", "en", file])).text).toMatch(/no document doc-1/);
    expect((await run(["remove", "doc-1"])).text).toMatch(/no document doc-1/);
    expect((await run([])).code).toBe(2);
    expect(writes()).toEqual([]);
  });
});
