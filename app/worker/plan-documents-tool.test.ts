/**
 * Roadmap F.3: `npm run plan -- documents` (scripts/plan-documents.ts) against the real Worker. The tool's own request-building code is
 * what runs here, answered by the Worker, so the routes it sends are the routes worker/documents.test.ts tests: a two-language document
 * is one POST and one PUT, a replacement is a PUT, a removal a DELETE, and a dry run sends no write.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { plan } from "../scripts/plan";
import worker from "./index";
import { FIXTURE_TRIP, createHarness, type Harness } from "./test-harness";

let h: Harness;
const ALEX = "alex@example.com"; // owner
const BLAIR = "blair@example.com"; // traveler
const MUM = "mum@example.com"; // follower
const scratch = mkdtempSync(join(tmpdir(), "plan-documents-tool-"));
const PDF = (text: string) => Buffer.from(`%PDF-1.7\n% ${text}\n%%EOF\n`);

beforeAll(async () => {
  h = await createHarness({ settings: { languages: ["en", "es-MX"] } });
}, 60_000);
afterAll(async () => {
  await h?.dispose();
  rmSync(scratch, { recursive: true, force: true });
});
beforeEach(async () => {
  await h.reset();
  const left = (await h.files.list({ prefix: "trips/" })).objects.map((o) => o.key);
  if (left.length) await h.files.delete(left);
});

/** The requests the tool sends, recorded as they go to the Worker. */
const seen: { method: string; path: string; search: string; key: string | null }[] = [];
const world = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const headers = new Headers(init?.headers);
  seen.push({ method: init?.method ?? "GET", path: url.pathname, search: url.search, key: headers.get("x-idempotency-key") });
  headers.set("cf-connecting-ip", "203.0.113.7");
  const req = new Request(`http://${url.host}${url.pathname}${url.search}`, { ...(init as RequestInit), headers });
  return worker.fetch(req, h.env, { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext);
}) as typeof fetch;

async function run(argv: string[], as = ALEX) {
  seen.length = 0;
  const lines: string[] = [];
  const code = await plan(["documents", ...argv], { base: `https://${FIXTURE_TRIP.hostname}`, env: {}, fetch: world, as }, { out: (l) => lines.push(l) });
  return { code, text: lines.join("\n") };
}
const written = () => seen.filter((s) => s.method !== "GET");
type Listed = { id: string; changeNote?: string; audience: unknown; topic: string | null; languages: { lang: string; title: string; file: { version: number; size: number } | null }[] };
const listed = async () => (await h.call("GET", "/api/trip/documents", undefined, { as: ALEX })).json.documents as Listed[];

function folder(): string {
  const dir = mkdtempSync(join(scratch, "f-"));
  const files: Record<string, Buffer> = {
    "en/01-packing.pdf": PDF("en packing"),
    "es-MX/1-equipaje.pdf": PDF("es packing"),
    "en/airport.pdf": PDF("en airport"),
  };
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  writeFileSync(join(dir, "titles.json"), JSON.stringify({ 1: { en: "Packing guide", "es-MX": "Guía de equipaje" }, airport: { en: "At the airport", "es-MX": "En el aeropuerto" } }));
  return dir;
}

describe("plan documents over the Trip API", () => {
  it("add-folder: a dry run writes nothing; --yes sends one POST per document and one PUT for each further language, each with an idempotency key", async () => {
    const dir = folder();
    const dry = await run(["add-folder", dir, "--topic", "packing"]);
    expect(dry.code).toBe(0);
    expect(dry.text).toContain("would add 2 documents:");
    expect(written()).toEqual([]);
    expect(await listed()).toEqual([]);

    const done = await run(["add-folder", dir, "--topic", "packing", "--yes"]);
    expect(done.code, done.text).toBe(0);
    expect(written().map((w) => `${w.method} ${w.path}`)).toEqual(["POST /api/trip/documents", expect.stringMatching(/^PUT \/api\/trip\/documents\/[^/]+\/files\/es-MX$/), "POST /api/trip/documents"]);
    expect(written().every((w) => w.key)).toBe(true);
    expect(new Set(written().map((w) => w.key)).size).toBe(3);

    const docs = await listed();
    expect(docs).toHaveLength(2);
    expect(docs[0]).toMatchObject({ audience: { kind: "travelers" }, topic: "packing" });
    expect(docs[0].languages.map((l) => [l.lang, l.title, l.file?.version])).toEqual([["en", "Packing guide", 1], ["es-MX", "Guía de equipaje", 1]]);
    // A file in one language only: the other language has its title and no file.
    expect(docs[1].languages.map((l) => [l.lang, l.title, l.file?.version ?? null])).toEqual([["en", "At the airport", 1], ["es-MX", "En el aeropuerto", null]]);
    expect(docs[0].languages[0].file?.size).toBe(PDF("en packing").byteLength);
  });

  it("add, list, replace (a new version, then a first file in a language that has none) and remove (owners)", async () => {
    const file = join(scratch, "one.pdf");
    writeFileSync(file, PDF("v1"));
    const add = await run(["add", file, "--lang", "en", "--title", "en=Guide", "--title", "es-MX=Guía", "--for", h.id("Blair"), "--yes"]);
    expect(add.code, add.text).toBe(0);
    const [doc] = await listed();
    expect(doc.audience).toEqual({ kind: "named", ids: [h.id("Blair")] });
    expect((await run(["list"])).text).toContain(`${doc.id}\tnamed: ${h.id("Blair")}\t-\ten: "Guide" (v1, ${PDF("v1").byteLength} bytes) | es-MX: "Guía" (no file)`);

    writeFileSync(file, PDF("version two"));
    expect((await run(["replace", doc.id, "en", file])).text).toContain("dry run");
    expect(written()).toEqual([]);
    expect((await run(["replace", doc.id, "en", file, "--yes"])).code).toBe(0);
    expect(written().map((w) => `${w.method} ${w.path}`)).toEqual([`PUT /api/trip/documents/${doc.id}/files/en`]);
    expect((await run(["replace", doc.id, "es-MX", file, "--yes"])).text).toContain("es-MX is now version 1");
    // --note says what changed, with the replacement only.
    expect((await run(["replace", doc.id, "es-MX", file, "--note", "New map", "--yes"])).code).toBe(0);
    // The file, then the line in a body: no address holds it, because request logs keep addresses.
    expect(written().map((w) => w.method)).toEqual(["PUT", "PATCH"]);
    expect(written().map((w) => decodeURIComponent(`${w.path}${w.search}`.replace(/\+/g, " "))).join()).not.toContain("New map");
    expect((await listed())[0].changeNote).toBe("New map");
    await expect(run(["replace", doc.id, "es-MX", file, "--note", "x".repeat(141), "--yes"])).rejects.toThrow(/--note/);
    await expect(run(["remove", doc.id, "--note", "x"])).rejects.toThrow(/--note is only for replace/);
    expect((await listed())[0].languages.map((l) => l.file?.version)).toEqual([2, 2]);

    // Adding, replacing and removing are for owners: a traveler gets the server's refusal.
    await expect(run(["remove", doc.id, "--yes"], BLAIR)).rejects.toThrow(/not saved \(HTTP 403\)/);
    await expect(run(["replace", doc.id, "en", file, "--yes"], BLAIR)).rejects.toThrow(/not saved \(HTTP 403\)/);
    expect((await run(["remove", doc.id], ALEX)).text).toContain("dry run");
    expect((await run(["remove", doc.id, "--yes"], ALEX)).text).toContain(`removed ${doc.id}`);
    expect(written().map((w) => w.method)).toEqual(["DELETE"]);
    expect(await listed()).toEqual([]);
  });

  it("a follower is refused by the server's gate, with the server's words", async () => {
    const file = join(scratch, "f.pdf");
    writeFileSync(file, PDF("x"));
    await expect(run(["add", file, "--lang", "en", "--title", "en=A", "--title", "es-MX=B", "--yes"], MUM)).rejects.toThrow(/not saved \(HTTP 403\)/);
    expect(await listed()).toEqual([]);
  });
});
