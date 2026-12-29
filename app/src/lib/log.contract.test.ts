/**
 * The logging contract on the app's side (docs/logging.md; the worker's twin is worker/log.contract.test.ts):
 * every clientLog call names a registered client event with declared keys, the logger redacts like the worker,
 * sends warn/error in batches with the ref and route pattern, deduplicates, caps per launch and never recurses.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LogContractError } from "@/shared/log-core";
import { LOG_EVENTS, type LogEventName } from "@/shared/log-events";
import { scanLogCalls } from "@/test/log-scan";
import { clientLog, flushLogs, MAX_PER_SESSION, pendingLines, resetClientLog, setClientLogEnabled, setLogRoute } from "./log";
import { ApiError, friendlyError, request } from "./people-api";

const SOURCES = import.meta.glob(["/src/**/*.{ts,tsx}", "!/src/**/*.test.{ts,tsx}", "!/src/test/**"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const CALLS = Object.entries(SOURCES).flatMap(([file, text]) => scanLogCalls(file, text));

describe("every clientLog call", () => {
  it("is found, and no other logger is used in the app", () => {
    expect(CALLS.filter((c) => c.logger === "clientLog").length).toBeGreaterThan(15);
    expect(CALLS.filter((c) => c.logger !== "clientLog").map((c) => `${c.file}:${c.line}`)).toEqual([]);
  });

  it("names a client event, at its registry level (or error), with declared keys", () => {
    const bad: string[] = [];
    for (const c of CALLS) {
      const def = LOG_EVENTS[c.event as LogEventName];
      if (!def) bad.push(`${c.file}:${c.line} ${c.event} is not registered`);
      else {
        if (def.service !== "client") bad.push(`${c.file}:${c.line} ${c.event} is a ${def.service} event`);
        if (c.level !== def.level && c.level !== "error") bad.push(`${c.file}:${c.line} ${c.event} at ${c.level}`);
        for (const k of c.keys ?? []) if (!Object.hasOwn(def.fields, k)) bad.push(`${c.file}:${c.line} ${c.event}.${k}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("never calls console.* outside src/lib/log.ts", () => {
    const raw = Object.entries(SOURCES)
      .filter(([f]) => f !== "/src/lib/log.ts")
      .filter(([, text]) => /\bconsole\.(log|info|warn|error|debug|trace)\(/.test(text))
      .map(([f]) => f);
    expect(raw).toEqual([]);
  });
});

describe("clientLog", () => {
  let posted: { lines: Record<string, unknown>[] }[];
  beforeEach(() => {
    resetClientLog();
    setClientLogEnabled(true);
    posted = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      posted.push(JSON.parse(String(init?.body)));
      return new Response(null, { status: 201 });
    });
  });
  afterEach(() => {
    setClientLogEnabled(false);
    resetClientLog();
  });

  it("throws in tests on a value that looks like personal data or free text", () => {
    expect(() => clientLog.warn("client.write_refused", { kind: "blair@example.com" })).toThrow(LogContractError);
    expect(() => clientLog.warn("client.write_refused", { kind: "Dinner at the hot pot place" })).toThrow(LogContractError);
    expect(() => clientLog.warn("client.write_refused", { kind: "QX7K2P" })).toThrow(LogContractError);
    expect(() => clientLog.warn("client.offline_cache_full", { count: 3, note: "x" } as never)).toThrow(LogContractError);
  });

  it("sends warn and error lines with the route pattern, online flag, ref and a message class, never the message", async () => {
    setLogRoute("/itinerary/:date");
    const ref = clientLog.error("client.route_error", new TypeError("Cannot read 'alex@example.com'"), { chunk: false });
    clientLog.info("client.offline_cache_full", { count: 1 }); // info stays on the phone
    await flushLogs();
    expect(posted).toHaveLength(1);
    const [line] = posted[0].lines;
    expect(line).toMatchObject({ event: "client.route_error", level: "error", outcome: "failed", route: "/itinerary/:date", ref, fields: { chunk: false, online: true }, error: { class: "TypeError", msg: "other" } });
    expect(ref).toMatch(/^c[0-9a-f]{7}$/);
    expect(JSON.stringify(posted)).not.toContain("alex@example.com");
  });

  it("uses the server's request id as the ref when the error came from the API", () => {
    const e = new ApiError("Internal error", 500, false, undefined, undefined, true, "8f1a2b3c4d5e6f70-SYD");
    expect(clientLog.warn("client.write_refused", { kind: "vote.set", status: 500 }, { err: e, ref: e.requestId })).toBe("8f1a2b3c4d5e6f70-SYD");
  });

  it("sends the same error once, and at most MAX_PER_SESSION lines a launch", async () => {
    const e = new Error("boom");
    clientLog.error("client.uncaught", e, { source: "error" });
    clientLog.error("client.uncaught", e, { source: "error" });
    expect(pendingLines()).toHaveLength(1);
    for (let i = 0; i < MAX_PER_SESSION + 10; i++) clientLog.warn("client.offline_cache_full", { count: i });
    expect(pendingLines().length).toBeLessThanOrEqual(MAX_PER_SESSION);
    await flushLogs();
    await flushLogs();
    expect(posted.flatMap((p) => p.lines)).toHaveLength(MAX_PER_SESSION);
  });

  it("drops a batch it can't send, silently: a log POST never logs", async () => {
    vi.mocked(fetch).mockRejectedValue(new Error("offline"));
    clientLog.error("client.chunk_failed", new Error("Failed to fetch dynamically imported module"));
    await expect(flushLogs()).resolves.toBeUndefined();
    expect(pendingLines()).toHaveLength(0);
  });

  it("sends nothing while disabled (tests by default)", async () => {
    setClientLogEnabled(false);
    clientLog.error("client.uncaught", new Error("x"), { source: "rejection" });
    await flushLogs();
    expect(posted).toEqual([]);
  });
});

describe("the request id reaches the person", () => {
  it("is read from x-request-id and shown on a server error toast", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ error: "Internal error", request_id: "8f1a2b3c4d5e6f70-SYD" }), { status: 500, headers: { "content-type": "application/json", "x-request-id": "8f1a2b3c4d5e6f70-SYD" } }));
    const e = await request("GET", "/api/state").catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).requestId).toBe("8f1a2b3c4d5e6f70-SYD");
    expect(friendlyError(e)).toMatch(/Ref: 8f1a2b3c$/);
  });

  it("isn't added to a refusal (4xx): the person can act on that one", () => {
    expect(friendlyError(new ApiError("Nope", 409, false, undefined, undefined, true, "8f1a2b3c4d5e6f70-SYD"))).not.toContain("Ref");
  });
});
