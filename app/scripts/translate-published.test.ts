/**
 * The command that translates a trip's published plan (scripts/translate-published.ts), against a fake of the Trip API's routes
 * (worker/plan/translated.ts proves those) and a fake model: no network, no `claude`, no model call.
 */
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_ROOT } from "./content-root";
import { hashOf } from "./i18n/segments";
import { collect } from "./i18n/segments";
import { FAILED_LANG, failureText, PROMPT_VERSION, type ModelCall } from "./i18n/run";
import { NO_TRIP_TERMS, starterGlossary } from "./i18n/glossary";
import { writeClaim } from "./run-claim";
import { parseArgs, run } from "./translate-published";

const CONTENT = path.resolve(import.meta.dirname, "..", "public", "content");
const english = (name: string) => JSON.parse(readFileSync(path.join(CONTENT, `${name}.json`), "utf8")) as Record<string, unknown>;
const fixtureNote = (file: string) => readFileSync(path.join(FIXTURE_ROOT, "i18n", file), "utf8");
const settings = { ...JSON.parse(readFileSync(path.join(FIXTURE_ROOT, "trip.json"), "utf8")), languages: ["en", "es-MX"] };

/** What the Worker's routes would answer, in memory. */
function fakeEngine(opts: { version?: number | null; languages?: string[]; overrides?: Record<string, string>; glossary?: boolean; staleAfterFetch?: boolean } = {}) {
  const state = {
    version: opts.version === undefined ? 3 : opts.version,
    cache: new Map<string, string>(),
    stored: new Map<string, { text: string; untranslated: string | null }>(),
    calls: [] as string[],
    origins: new Set<string>(),
    headers: [] as Headers[],
    cacheWrites: 0,
  };
  const notes = [
    ...(opts.glossary === false ? [] : [{ path: "i18n/glossary.es-MX.md", body: fixtureNote("glossary.es-MX.md") }]),
    { path: "i18n/overrides.es-MX.json", body: JSON.stringify(opts.overrides ?? {}) },
  ];
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    state.origins.add(url.origin);
    state.calls.push(`${method} ${url.pathname}${url.search}`);
    state.headers.push(new Headers(init?.headers));
    const p = url.pathname.replace("/api/triage/plan", "");
    if (state.version === null && p === "/published") return json({ error: "Nothing is published yet" }, 404);
    if (p === "/published") return json({ version: state.version, generatedAt: english("content").generatedAt, langs: { "es-MX": { complete: false } } });
    if (p === "/published/settings") return json(opts.languages ? { ...settings, languages: opts.languages } : settings);
    if (p.startsWith("/published/files/")) return json(english(p.split("/").pop()!));
    if (p === "/draft") return json({ source: { notes } });
    if (p === "/translations" && method === "GET") {
      const lang = url.searchParams.get("lang")!;
      return json({ rows: [...state.cache].filter(([k]) => k.startsWith(`${lang}|`)).map(([k, text]) => ({ hash: k.split("|")[1], text })) });
    }
    if (p === "/translations" && method === "PUT") {
      const body = JSON.parse(String(init!.body)) as { lang: string; rows: { hash: string; text: string }[] };
      state.cacheWrites++;
      for (const r of body.rows) state.cache.set(`${body.lang}|${r.hash}`, r.text);
      return json({ stored: body.rows.length });
    }
    const put = /^\/published\/(\d+)\/lang\/([^/]+)\/([a-z]+)$/.exec(p);
    if (put && method === "PUT") {
      if (opts.staleAfterFetch) return json({ error: "Version is not the current one" }, 409);
      state.stored.set(`${put[1]}/${put[2]}/${put[3]}`, { text: String(init!.body), untranslated: new Headers(init!.headers).get("x-untranslated") });
      return json({ stored: true });
    }
    return json({ error: `unexpected ${method} ${p}` }, 500);
  }) as typeof fetch;
  return { state, fetcher };
}

/** A model that answers every segment with its own wire, the first words marked, so the answer passes the checks and is visibly "Spanish". */
const marking = (sent: string[][]): ((system: string, model?: string) => ModelCall) => () => async (wires) => {
  sent.push(wires.map((w) => w.wire));
  return Object.fromEntries(wires.map((w, i) => [String(i), w.wire.replace(/^(\s*)([A-Za-z])/, "$1¡$2").replace(/>([A-Za-z])/, ">¡$1")]));
};

// Never the real ~/.trip-engine claim: a file that is not there unless a test writes it.
const claimFile = () => path.join(mkdtempSync(path.join(tmpdir(), "tp-claim-")), "claim.json");

async function cli(argv: string[], engine: ReturnType<typeof fakeEngine>, model: ReturnType<typeof marking> | undefined, extra: { env?: Record<string, string>; trip?: string[] } = {}) {
  const lines: string[] = [];
  const code = await run([...(extra.trip ?? ["--trip", "https://trip.test"]), "--concurrency", "1", ...argv], { env: { TRIAGE_TOKEN: "tok", TRIP_CLAIM_FILE: claimFile(), ...extra.env }, fetch: engine.fetcher, out: (l) => lines.push(l), now: () => Date.now(), model });
  return { code, text: lines.join("\n") };
}

describe("which command line the published plan goes to (roadmap G.3)", () => {
  let dir: string;
  beforeEach(() => {
    // Stand-ins that say they were started, then fail: which one ran is the question, not what it answers.
    dir = mkdtempSync(path.join(tmpdir(), "fake-cli-"));
    for (const name of ["claude", "codex"]) {
      writeFileSync(path.join(dir, name), `#!/bin/sh\ncat > /dev/null\ntouch "${dir}/ran-${name}"\nexit 1\n`);
      chmodSync(path.join(dir, name), 0o755);
    }
    vi.stubEnv("PATH", `${dir}${path.delimiter}${process.env.PATH}`);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });
  const ran = () => readdirSync(dir).filter((f) => f.startsWith("ran-"));

  it.each([
    [{}, [], "claude"],
    [{ ASSISTANT: "chatgpt" }, [], "codex"],
    [{ ASSISTANT: "chatgpt" }, ["--assistant", "claude"], "claude"],
    [{}, ["--assistant", "chatgpt"], "codex"],
  ] as [Record<string, string>, string[], string][])("%j %j: %s", async (env, argv, command) => {
    const r = await cli(["--limit", "1", ...argv], fakeEngine(), undefined, { env });
    expect(ran()).toEqual([`ran-${command}`]);
    expect(r.text).toContain(`batch failed: ${command} ended with exit code 1`);
  });

  it("refuses Gemini and an unknown name before anything is sent or stored", async () => {
    const engine = fakeEngine();
    await expect(cli(["--assistant", "gemini"], engine, undefined)).rejects.toThrow(/Gemini is not built/);
    await expect(cli(["--assistant", "chatgtp"], engine, undefined)).rejects.toThrow(/must be one of/);
    expect(ran()).toEqual([]);
    expect(engine.state.stored.size).toBe(0);
  });
});

describe("translate-published", () => {
  it("translates what is missing, stores the four files for the published version, and caches the answers", async () => {
    const engine = fakeEngine();
    const sent: string[][] = [];
    const r = await cli([], engine, marking(sent));
    expect(r.code, r.text).toBe(0);
    expect(sent.length).toBeGreaterThan(0);
    expect([...engine.state.stored.keys()].sort()).toEqual(["3/es-MX/content", "3/es-MX/family", "3/es-MX/pages", "3/es-MX/private"]);
    const content = JSON.parse(engine.state.stored.get("3/es-MX/content")!.text);
    expect(content.generatedAt).toBe(english("content").generatedAt);
    expect(JSON.stringify(content)).toContain("¡");
    expect(JSON.stringify(content)).not.toEqual(JSON.stringify(english("content")));
    expect(engine.state.cache.size).toBeGreaterThan(0);
    // Every cached row is under its language, and the facts are in them (the answers were checked before they were kept).
    expect([...engine.state.cache.keys()].every((k) => k.startsWith("es-MX|"))).toBe(true);
    // It signed in as the triage token, on the triage routes only.
    expect(engine.state.calls.every((c) => c.includes("/api/triage/plan/"))).toBe(true);
    expect(engine.state.headers.every((h) => h.get("authorization") === "Bearer tok")).toBe(true);
    expect(engine.state.stored.get("3/es-MX/family")).toBeDefined();
    expect(r.text).toMatch(/stored for version 3/);
  });

  it("a second run sends nothing new to the model and stores the same files", async () => {
    const engine = fakeEngine();
    const first: string[][] = [];
    await cli([], engine, marking(first));
    const storedFirst = new Map([...engine.state.stored].map(([k, v]) => [k, v.text]));
    const cachedAfterFirst = engine.state.cache.size;
    const second: string[][] = [];
    const r = await cli([], engine, marking(second));
    expect(r.code, r.text).toBe(0);
    // Everything the first run translated is cached, so nothing goes to the model again.
    const sentAgain = second.flat();
    expect(sentAgain).toHaveLength(0);
    expect(engine.state.cache.size).toBeGreaterThanOrEqual(cachedAfterFirst);
    expect(storedFirst).not.toHaveLength(0);
    for (const [k, text] of storedFirst) expect(engine.state.stored.get(k)!.text, k).toBe(text);
  });

  it("a hand-fixed line in the plan's notes wins over the model's", async () => {
    const bundles = ["content", "pages", "private"].map(english);
    const segs = collect(bundles, PROMPT_VERSION).filter((s) => !s.html && /^[A-Za-z ]{12,60}$/.test(s.text));
    expect(segs.length).toBeGreaterThan(0);
    const seg = segs[0];
    const engine = fakeEngine({ overrides: { [seg.hash]: `Reescrito a mano ${seg.text}` } });
    const r = await cli([], engine, marking([]));
    expect(r.code, r.text).toBe(0);
    expect(engine.state.stored.get("3/es-MX/content")!.text + engine.state.stored.get("3/es-MX/pages")!.text + engine.state.stored.get("3/es-MX/private")!.text).toContain(`Reescrito a mano ${seg.text}`);
    expect(hashOf(seg.text, PROMPT_VERSION)).toBe(seg.hash);
  });

  it("keeps English for anything the model fails, and still stores the files; the count of what was left is sent along", async () => {
    const engine = fakeEngine();
    const failing: (s: string, m?: string) => ModelCall = () => async () => {
      throw new Error("not signed in");
    };
    const r = await cli([], engine, failing);
    expect(r.code, r.text).toBe(0);
    expect(r.text).toMatch(/batch failed: not signed in/);
    expect(JSON.parse(engine.state.stored.get("3/es-MX/content")!.text)).toEqual(english("content"));
    expect(Number(engine.state.stored.get("3/es-MX/content")!.untranslated)).toBeGreaterThan(0);
    expect(engine.state.cache.size).toBe(0);
  });

  it("stores the English family file when the Spanish one breaks the family contract, so the version leaves the work queue", async () => {
    const engine = fakeEngine();
    // Answers that read as a booking detail to the family checks ("Reservado por <name>"), which the English never said.
    const leaky: (s: string, m?: string) => ModelCall = () => async (wires) => Object.fromEntries(wires.map((w, i) => [String(i), w.wire.trimStart().startsWith("<") ? w.wire : `Reservado por Ana. ${w.wire}`]));
    const r = await cli([], engine, leaky);
    expect(r.code, r.text).toBe(0);
    expect(r.text).toMatch(/breaks the family contract, so the English one is stored for it/);
    expect([...engine.state.stored.keys()].sort()).toEqual(["3/es-MX/content", "3/es-MX/family", "3/es-MX/pages", "3/es-MX/private"]);
    const family = engine.state.stored.get("3/es-MX/family")!;
    expect(JSON.parse(family.text)).toEqual(english("family"));
    expect(Number(family.untranslated)).toBeGreaterThan(0);
  });

  it("a line refused twice is left in English, unless earlier checks refused it: then it is sent again", async () => {
    const line = collect([english("content")], PROMPT_VERSION)[0];
    const sent = async (count: string) => {
      const engine = fakeEngine();
      engine.state.cache.set(`${FAILED_LANG}|${line.hash}`, count);
      const wires: string[][] = [];
      const r = await cli([], engine, marking(wires));
      return { left: /(\d+) left in English: their answers failed/.exec(r.text)?.[1], translated: engine.state.cache.has(`es-MX|${line.hash}`) };
    };
    expect(await sent(failureText(2))).toEqual({ left: "1", translated: false });
    expect(await sent("2")).toEqual({ left: undefined, translated: true }); // written before the counts said which checks they were from
  });

  it("refuses ASSISTANT=none without --assistant before anything is asked or sent", async () => {
    const engine = fakeEngine();
    const sent: string[][] = [];
    await expect(cli([], engine, marking(sent), { env: { ASSISTANT: "none" } })).rejects.toThrow(/--assistant/);
    expect(engine.state.calls).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("counts each refused answer in the cache, and after two does not send the line again", async () => {
    const engine = fakeEngine();
    const sent: string[] = [];
    // Answers nothing, so every line sent is refused.
    const silent: (s: string, m?: string) => ModelCall = () => async (wires) => {
      sent.push(...wires.map((w) => w.wire));
      return {};
    };
    const once = () => cli(["--limit", "1"], engine, silent);
    await once();
    expect([...engine.state.cache.values()]).toEqual([failureText(1)]);
    await once();
    expect([...engine.state.cache.values()]).toEqual([failureText(2)]);
    await once();
    expect(sent).toHaveLength(3);
    expect(sent[1]).toBe(sent[0]);
    expect(sent[2]).not.toBe(sent[0]);
  });

  it("--limit translates at most that many segments", async () => {
    const engine = fakeEngine();
    const sent: string[][] = [];
    await cli(["--limit", "3"], engine, marking(sent));
    expect(sent.flat().length).toBeLessThanOrEqual(3);
    expect(engine.state.cache.size).toBeLessThanOrEqual(3);
  });

  it("stops without storing when a newer version was published meanwhile (409), and says so", async () => {
    const engine = fakeEngine({ staleAfterFetch: true });
    const r = await cli([], engine, marking([]));
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/was not stored: Version is not the current one/);
    expect(engine.state.stored.size).toBe(0);
    expect(engine.state.cache.size).toBeGreaterThan(0); // the work is kept for the next run
  });

  it("does nothing, and says so, with nothing published", async () => {
    const none = await cli([], fakeEngine({ version: null }), marking([]));
    expect(none.code).toBe(1);
    expect(none.text).toMatch(/nothing is published/);
  });

  it("does nothing, and says so, for a trip that does not offer the language: no model call, nothing stored", async () => {
    const engine = fakeEngine({ languages: ["en"] });
    const sent: string[][] = [];
    const r = await cli([], engine, marking(sent));
    expect(r.code).toBe(0);
    expect(r.text).toMatch(/es-MX is not one of the trip's languages: nothing to translate/);
    expect(sent).toEqual([]);
    expect(engine.state.calls.filter((c) => !c.startsWith("GET "))).toEqual([]);
  });

  it("refuses a trip's id with no address anywhere, naming what is missing, and asks no server", async () => {
    const engine = fakeEngine();
    await expect(cli([], engine, marking([]), { trip: ["--trip", "some-trip"] })).rejects.toThrow(/address of the trip "some-trip" is missing: add --url/);
    expect(engine.state.calls).toEqual([]);
    for (const [trip, env] of [[["--trip", "some-trip", "--url", "https://trip.test"], {}], [["--trip", "some-trip"], { TRIP_API_URL: "https://trip.test" }]] as [string[], Record<string, string>][]) {
      const named = fakeEngine();
      expect((await cli(["--limit", "1"], named, marking([]), { trip, env })).code).toBe(0);
      expect([...named.state.origins]).toEqual(["https://trip.test"]);
    }
  });

  it("a saved claim is not the address of a trip named by its id: it may be another trip's", async () => {
    const env = { TRIP_CLAIM_FILE: claimFile() };
    writeClaim({ api_url: "https://other.test", run: "run-1", token: "run-tok", expires_at: "2099-01-01T00:00:00Z" }, env);
    const engine = fakeEngine();
    await expect(cli([], engine, marking([]), { env, trip: ["--trip", "some-trip"] })).rejects.toThrow(/address of the trip "some-trip" is missing/);
    expect(engine.state.calls).toEqual([]);
  });

  it("translates a trip that has no glossary note (one made with the setup form) with the engine's starter glossary, and says so", async () => {
    const engine = fakeEngine({ glossary: false });
    const prompts: string[] = [];
    const r = await cli([], engine, (system, model) => (prompts.push(system), marking([])(system, model)));
    expect(r.code, r.text).toBe(0);
    expect(r.text).toMatch(/no note i18n\/glossary\.es-MX\.md: translating with the engine's starter glossary alone/);
    expect(engine.state.cache.size).toBeGreaterThan(0);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain(starterGlossary("es-MX"));
    expect(prompts[0]).toContain(NO_TRIP_TERMS);
  });

  it("gives the model the starter glossary, then the trip's own note after it", async () => {
    const prompts: string[] = [];
    const r = await cli([], fakeEngine(), (system, model) => (prompts.push(system), marking([])(system, model)));
    expect(r.code, r.text).toBe(0);
    const [prompt] = prompts;
    const starterAt = prompt.indexOf(starterGlossary("es-MX"));
    const noteAt = prompt.indexOf(fixtureNote("glossary.es-MX.md").trim());
    expect(starterAt).toBeGreaterThan(0);
    expect(noteAt).toBeGreaterThan(starterAt);
    expect(prompt).not.toContain(NO_TRIP_TERMS);
    expect(r.text).not.toMatch(/no note i18n/);
  });

  it("takes the trip and the token from the saved claim when --trip is absent or empty (a fresh shell after `agent claim`)", async () => {
    const env = { TRIP_CLAIM_FILE: claimFile() };
    writeClaim({ api_url: "https://trip.test", run: "run-1", token: "run-tok", expires_at: "2099-01-01T00:00:00Z" }, env);
    for (const trip of [[], ["--trip", ""]]) {
      const engine = fakeEngine();
      const r = await cli([], engine, marking([]), { env, trip });
      expect(r.code, r.text).toBe(0);
      expect(engine.state.stored.size).toBe(4);
      expect(engine.state.headers.every((h) => h.get("authorization") === "Bearer run-tok")).toBe(true);
    }
  });

  it("says what to do when there is no --trip and no saved claim", async () => {
    await expect(cli([], fakeEngine(), marking([]), { trip: [] })).rejects.toThrow(/claim/);
  });

  it("reads its sign-in from the environment, never an argument, and --as only against a local Worker", () => {
    expect(() => parseArgs(["--trip", "https://trip.test", "--token", "x"])).toThrow(/environment/);
    expect(() => parseArgs(["--trip", "https://trip.test", "--as", "a@example.com"])).toThrow(/local development/);
    expect(parseArgs(["--trip", "http://localhost:5173", "--as", "a@example.com"]).as).toBe("a@example.com");
    expect(parseArgs([]).trip).toBe("");
    expect(() => parseArgs(["--trip", "t", "--lang", "fr"])).toThrow(/Only es-MX/);
    expect(parseArgs(["--trip", "t", "--minutes", "2", "--limit", "9"])).toMatchObject({ minutes: 2, limit: 9, lang: "es-MX" });
  });
});
