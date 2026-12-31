/**
 * The logging contract (docs/logging.md), enforced. Fails when:
 *   - a log call names an event that isn't in src/shared/log-events.ts, or passes a field key it doesn't declare,
 *     or uses another level than the registry's (error is always allowed), or a runtime logs another's events;
 *   - a registry entry is never used, an event name isn't `noun.verb`, or a field is named like personal data;
 *   - the redactor lets an email, a token, a booking reference, money, Chinese free text or a URL through;
 *   - a request doesn't produce exactly one `api.request` line with the full envelope;
 *   - a cron step doesn't log start and finish under the tick's one trace, or a quiet tick logs more than one line.
 * The client's calls are checked by src/lib/log.contract.test.ts.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanFields, cleanRoute, errorInfo, LogContractError, type LogLine, redactStack, setLogLevel, setLogSink, tripDay } from "../src/shared/log-core";
import { CRON_STEPS, LOG_EVENT_NAME, LOG_EVENTS, LOG_SERVICES, type LogEventName, type LogFieldType } from "../src/shared/log-events";
import { type LogCall, scanLogCalls } from "../src/test/log-scan";
import { actorFor, cronStep, emit, log, MAX_DURABLE_PER_DAY, MAX_DURABLE_PER_SCOPE, newScope, persistScope, runScope, SERVER_RESERVE_PER_DAY } from "./log";
import { CLIENT_LINES_PER_DAY } from "./log-routes";
import { createHarness, type Harness } from "./test-harness";
import { tripCurrencies } from "../src/shared/trip-settings";
import worker from "./index";

const APP = join(import.meta.dirname, "..");
function files(dir: string, keep: (f: string) => boolean): string[] {
  return readdirSync(join(APP, dir)).flatMap((n) => {
    const p = join(APP, dir, n);
    if (statSync(p).isDirectory()) return n === "node_modules" || n === "content" ? [] : files(relative(APP, p), keep);
    return keep(p) ? [relative(APP, p)] : [];
  });
}
const source = (f: string) => !/\.test\.tsx?$/.test(f) && /\.(ts|tsx|js)$/.test(f) && !f.includes(`${"src"}/test/`);
const ALL_CALLS: LogCall[] = [
  ...files("worker", source),
  ...files("src", source),
  ...files("scripts", source),
  ...files("public", (f) => /\/sw-[a-z-]+\.js$/.test(f)),
].flatMap((f) => scanLogCalls(f, readFileSync(join(APP, f), "utf8")));
const where = (c: LogCall) => `${c.file}:${c.line} ${c.event}`;
const SERVICE_OF: Record<LogCall["logger"], readonly string[]> = {
  log: ["api", "cron", "email", "notify", "triage", "inherit"],
  emit: ["api", "cron", "email", "notify", "triage", "inherit"],
  time: ["api", "cron", "email", "notify", "triage", "inherit"],
  cronStep: ["cron"],
  outbound: ["inherit"],
  clientLog: ["client"],
  swLog: ["sw"],
  scriptLog: ["script"],
};

describe("the registry", () => {
  it("names every event noun.verb, for a known service, with typed fields only", () => {
    for (const [name, def] of Object.entries(LOG_EVENTS)) {
      expect(name, name).toMatch(LOG_EVENT_NAME);
      expect([...LOG_SERVICES, "inherit"], name).toContain(def.service);
    }
    // Some events carry no fields, so collect the ones that exist across events and show there are some.
    const fields = Object.entries(LOG_EVENTS).flatMap(([name, def]) => Object.entries(def.fields as Record<string, LogFieldType>).map(([key, type]) => ({ name, key, type })));
    expect(fields).not.toHaveLength(0);
    for (const { name, key, type } of fields) {
      expect(key, `${name}.${key}`).toMatch(/^[a-z][a-z0-9_]{0,30}$/);
      expect(Array.isArray(type) || ["num", "bool", "id", "host", "hosts"].includes(type as string), `${name}.${key}`).toBe(true);
    }
  });

  it("declares no field named like personal data, money or free text", () => {
    const forbidden = /email|name|title|note|body|text|query|search|token|secret|cookie|^ip$|agent|^ua$|lat|lng|lon|coord|amount|cost|price|money|url|path|address|phone|message|comment|caption|(^|_)ref(_|$)|reference|confirmation/;
    const fields = Object.entries(LOG_EVENTS).flatMap(([name, def]) => Object.keys(def.fields).map((key) => ({ name, key })));
    expect(fields).not.toHaveLength(0);
    for (const { name, key } of fields) expect(key, `${name}.${key}`).not.toMatch(forbidden);
  });

  it("has no entry that nothing logs", () => {
    const used = new Set(ALL_CALLS.map((c) => c.event));
    const unused = Object.keys(LOG_EVENTS).filter((e) => !used.has(e));
    expect(unused).toEqual([]);
  });

  it("covers every cron step the tick runs", () => {
    const steps = new Set([...readFileSync(join(APP, "worker/index.ts"), "utf8").matchAll(/cronStep\("([a-z_]+)"/g)].map((m) => m[1]));
    expect([...steps].sort()).toEqual([...CRON_STEPS].sort());
  });
});

describe("every log call in the code", () => {
  it("finds the calls (the scanner works)", () => {
    expect(ALL_CALLS.length).toBeGreaterThan(60);
    expect(ALL_CALLS.some((c) => c.logger === "clientLog")).toBe(true);
    expect(ALL_CALLS.some((c) => c.logger === "swLog")).toBe(true);
    expect(ALL_CALLS.some((c) => c.logger === "scriptLog")).toBe(true);
  });

  it("names a registered event", () => {
    expect(ALL_CALLS.filter((c) => !Object.hasOwn(LOG_EVENTS, c.event)).map(where)).toEqual([]);
  });

  it("passes only declared field keys, as a literal object", () => {
    const bad: string[] = [];
    for (const c of ALL_CALLS) {
      if (!Object.hasOwn(LOG_EVENTS, c.event)) continue;
      const declared = Object.keys(LOG_EVENTS[c.event as LogEventName].fields);
      // A non-literal is allowed only where the value is built from a registry type (LogFields<…>), never a raw object.
      if (c.keys === null) continue;
      for (const k of c.keys) if (!declared.includes(k)) bad.push(`${where(c)}: "${k}"`);
    }
    expect(bad).toEqual([]);
  });

  it("uses the registry's level (or error), and only its own runtime's events", () => {
    const bad: string[] = [];
    for (const c of ALL_CALLS) {
      if (!Object.hasOwn(LOG_EVENTS, c.event)) continue;
      const def = LOG_EVENTS[c.event as LogEventName];
      if (["log", "clientLog", "scriptLog", "swLog"].includes(c.logger) && c.level !== def.level && c.level !== "error") bad.push(`${where(c)}: ${c.level}, registry says ${def.level}`);
      if (!SERVICE_OF[c.logger].includes(def.service)) bad.push(`${where(c)}: a ${def.service} event logged by ${c.logger}`);
    }
    expect(bad).toEqual([]);
  });

  it("never calls console.* outside the two log modules (worker, src)", () => {
    const raw = [...files("worker", source), ...files("src", source)]
      .filter((f) => f !== "worker/log.ts" && f !== "src/lib/log.ts")
      .filter((f) => /\bconsole\.(log|info|warn|error|debug|trace)\(/.test(readFileSync(join(APP, f), "utf8")));
    expect(raw).toEqual([]);
  });
});

// ---------- the redactor ----------
const FORBIDDEN = [
  "alex@example.com",
  "Blair <blair@example.com>",
  "eyJhbGciOiJSUzI1NiJ9.eyJlbWFpbCI6ImRlcmVrQGV4YW1wbGUuY29tIn0.c2lnbmF0dXJl",
  "Bearer s3cr3t-token",
  "QX7K2P",
  "ABC12345",
  "E2V9TR",
  "¥1,200",
  "$450.00",
  "NZD900",
  "4111111111111111",
  "+8613800138000",
  "天坛门票",
  "我们明天去长城",
  "Dinner at the hot pot place",
  "https://trip.example/api/journal/jp-1?token=abc",
  "39.9042,116.4074",
  "a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5",
];

describe("the redactor", () => {
  it("throws in tests on an undeclared key", () => {
    expect(() => cleanFields("db.read_degraded", { part: "prep", email: "alex@example.com" } as never)).toThrow(LogContractError);
  });

  it("never lets a forbidden value through an id, host or closed-list field, and drops it in production", () => {
    for (const value of FORBIDDEN) {
      expect(() => cleanFields("script.api_failed", { command: value }), value).toThrow(LogContractError);
      expect(() => cleanFields("http.outbound", { host: value }), value).toThrow(LogContractError);
      expect(() => cleanFields("db.read_degraded", { part: value } as never), value).toThrow(LogContractError);
      const lenient = cleanFields("script.api_failed", { command: value }, true);
      expect(lenient.fields, value).toBeUndefined();
      expect(lenient.redacted, value).toBe(1);
    }
  });

  it("keeps an error's message out: class, code and a message class only, and frames only in the stack", () => {
    for (const value of FORBIDDEN) {
      const e = new Error(`failed for ${value}`);
      e.stack = `Error: failed for ${value}\n    at handler (worker/journal.ts:12:3)\n    at https://trip.example/assets/index.js?token=${value}:1:2`;
      const info = errorInfo(e, true);
      expect(JSON.stringify(info), value).not.toContain(value);
      expect(info.stack).toContain("at handler (journal.ts:12:3)");
      expect(info.stack).not.toContain("trip.example");
    }
    expect(errorInfo(Object.assign(new Error("x"), { code: "alex@example.com" })).code).toBeUndefined();
    expect(redactStack("TypeError: alex@example.com\n    at f (a.ts:1:1)")).toBe("at f (a.ts:1:1)");
  });

  it("turns anything that isn't a route pattern into /*", () => {
    for (const value of FORBIDDEN) expect(cleanRoute(`/api/${value}`), value).not.toContain(value);
    expect(cleanRoute("/api/journal/:id/photos/:photo")).toBe("/api/journal/:id/photos/:photo");
  });

  it("writes none of them in a whole line, whatever the call", () => {
    const lines: LogLine[] = [];
    setLogSink((l) => lines.push(l));
    try {
      for (const value of FORBIDDEN) {
        emit("warn", "db.read_degraded", undefined, { err: new Error(value), route: `/x/${value}` });
        emit("error", "api.error", undefined, { err: Object.assign(new TypeError(value), { code: value }) });
      }
    } finally {
      setLogSink(() => {});
    }
    const out = JSON.stringify(lines);
    for (const value of FORBIDDEN) expect(out, value).not.toContain(value);
  });

  it("gives a stable pseudonymous actor, only with the key", async () => {
    const a = await actorFor("k1", "alex@example.com");
    expect(a).toMatch(/^[0-9a-f]{8}$/);
    expect(await actorFor("k1", "Alex@Example.com")).toBe(a);
    expect(await actorFor("k2", "alex@example.com")).not.toBe(a);
    expect(await actorFor(undefined, "alex@example.com")).toBeUndefined();
  });
});

// ---------- the worker, end to end ----------
let h: Harness;
let lines: LogLine[];
beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h?.dispose());
beforeEach(async () => {
  await h.reset();
  lines = [];
  setLogSink((l) => lines.push(l));
});
afterEach(() => {
  setLogSink(() => {});
  setLogLevel(null);
  h.env.LOG_ACTOR_KEY = undefined;
});

const ENVELOPE = ["ts", "level", "service", "event", "outcome", "request_id", "trace", "route", "method", "status", "duration_ms", "version", "phase"];

describe("requests", () => {
  const cases: [string, string, Parameters<Harness["call"]>[3], number, string, string?][] = [
    ["GET", "/api/health", {}, 200, "/api/health"],
    ["GET", "/api/me", { as: "blair@example.com" }, 200, "/api/me", "traveler"],
    ["GET", "/api/journal", { as: "mum@example.com" }, 200, "/api/journal", "family"],
    ["GET", "/api/state", { as: "mum@example.com" }, 403, "/api/state", "family"],
    ["GET", "/api/attachments/at-123456", { as: "alex@example.com" }, 404, "/api/attachments/:id", "traveler"],
    ["GET", "/api/no-such-thing", {}, 404, "/api/*", "traveler"],
    ["GET", "/api/triage/pending", {}, 401, "/api/triage/pending"],
    ["GET", "/api/triage/pending", { triage: true }, 200, "/api/triage/pending", "triage"],
  ];
  it.each(cases)("%s %s → exactly one api.request line with the full envelope", async (method, path, opts, status, route, role) => {
    const res = await h.call(method, path, undefined, opts);
    expect(res.status).toBe(status);
    const req = lines.filter((l) => l.event === "api.request");
    expect(req).toHaveLength(1);
    const line = req[0];
    for (const k of ENVELOPE) expect(line, k).toHaveProperty(k);
    expect(line).toMatchObject({ service: "api", method, status, route, outcome: status >= 500 ? "failed" : status >= 400 ? "rejected" : "ok" });
    if (role) expect(line.role).toBe(role);
    expect(line.request_id).toBe(res.headers.get("x-request-id"));
    expect(line.duration_ms).toBeGreaterThanOrEqual(0);
    // Every line of the request carries its id.
    expect(lines.every((l) => l.request_id === line.request_id)).toBe(true);
    expect(JSON.stringify(lines)).not.toMatch(/@example\.com/);
  });

  it("says why a request was refused", async () => {
    await h.call("GET", "/api/state", undefined, { as: "mum@example.com" });
    await h.call("GET", "/api/triage/pending", undefined, { headers: { authorization: "Bearer wrong" } });
    await h.call("GET", "/api/me", undefined, { as: "stranger@example.com" });
    expect(lines.filter((l) => l.event === "api.request").map((l) => l.fields?.reason)).toEqual(["family_forbidden", "bad_token", "not_on_trip"]);
  });

  it("marks an idempotent replay", async () => {
    const headers = { "x-idempotency-key": "replay-key-1" };
    await h.call("POST", "/api/backlog", { type: "idea", title: "Try the dumplings" }, { as: "blair@example.com", headers });
    const again = await h.call("POST", "/api/backlog", { type: "idea", title: "Try the dumplings" }, { as: "blair@example.com", headers });
    expect(again.headers.get("x-idempotent-replay")).toBe("1");
    const req = lines.filter((l) => l.event === "api.request");
    expect(req.at(-1)?.fields?.replay).toBe(true);
    expect(JSON.stringify(lines)).not.toContain("dumplings");
  });

  it("a 500 carries its request id in the body and the header, and is kept in D1", async () => {
    for (let i = 0; i < 2; i++) h.failD1(/FROM backlog/); // the call, and its second try (worker/reads.ts)
    const res = await h.call("GET", "/api/state", undefined, { as: "blair@example.com" });
    expect(res.status).toBe(500);
    expect(res.json).toEqual({ error: "Internal error", request_id: res.headers.get("x-request-id") });
    expect(lines.map((l) => l.event)).toEqual(["api.error", "api.request"]);
    expect(lines[0]).toMatchObject({ level: "error", error: { class: "Error", msg: "injected" } });
    const kept = await h.db.prepare("SELECT event, level, request_id, route, status FROM log_lines ORDER BY id").all();
    expect(kept.results).toEqual([
      { event: "api.error", level: "error", request_id: res.headers.get("x-request-id"), route: "/api/state", status: null },
      { event: "api.request", level: "error", request_id: res.headers.get("x-request-id"), route: "/api/state", status: 500 },
    ]);
    const roll = await h.db.prepare("SELECT n, status_class FROM log_rollup_trip WHERE event='api.request'").first();
    expect(roll).toEqual({ n: 1, status_class: "5xx" });
  });

  it("uses Cloudflare's ray id when there is one, and a pseudonymous actor when the key is set", async () => {
    h.env.LOG_ACTOR_KEY = "test-actor-key";
    const res = await h.call("GET", "/api/me", undefined, { as: "blair@example.com", headers: { "cf-ray": "8f1a2b3c4d5e6f70-SYD" } });
    expect(res.headers.get("x-request-id")).toBe("8f1a2b3c4d5e6f70-SYD");
    const line = lines.find((l) => l.event === "api.request");
    expect(line?.actor).toBe(await actorFor("test-actor-key", "blair@example.com"));
  });

  it("rolls every request up by day, route, role and status class", async () => {
    await h.call("GET", "/api/me", undefined, { as: "blair@example.com" });
    await h.call("GET", "/api/me", undefined, { as: "casey@example.com" });
    const roll = await h.db.prepare("SELECT route, role, status_class, n, dur_n FROM log_rollup_trip WHERE event='api.request'").all();
    expect(roll.results).toEqual([{ route: "/api/me", role: "traveler", status_class: "2xx", n: 2, dur_n: 2 }]);
    expect(await h.db.prepare("SELECT COUNT(*) n FROM log_lines").first()).toEqual({ n: 0 });
  });
});

describe("the cron", () => {
  /** Today's rates are stored, so the fx step has nothing to fetch. */
  async function quietFx() {
    const day = tripDay(); // the trip's own date, as the fx step reads it: a fixed UTC offset here is wrong for part of every day
    const rates = JSON.stringify(Object.fromEntries(tripCurrencies().map((c) => [c, 0.2])));
    await h.tripDb.prepare("INSERT OR REPLACE INTO fx_days (date,rate_date,rates,source,fetched_at) VALUES (?,?,?,'ecb',?)").bind(day, day, rates, new Date().toISOString()).run();
  }

  it("logs each step's start and finish, and one tick line, under one trace", async () => {
    await quietFx();
    setLogLevel("debug");
    await h.scheduled();
    const trace = lines[0]?.trace;
    expect(trace).toMatch(/^[0-9a-f]{16}$/);
    expect(lines.every((l) => l.trace === trace && l.service === "cron")).toBe(true);
    for (const step of CRON_STEPS) {
      expect(lines.filter((l) => l.event === "cron.step.start" && l.fields?.step === step), step).toHaveLength(1);
      expect(lines.filter((l) => l.event === "cron.step.finish" && l.fields?.step === step), step).toHaveLength(1);
    }
    expect(lines.filter((l) => l.event === "cron.tick")).toHaveLength(1);
  });

  // The feedback step runs once for the platform (it sends GitHub issues for every trip), not once per trip: the tick line counts the trip steps.
  it("a quiet tick writes one line", async () => {
    await quietFx();
    await h.scheduled();
    expect(lines.map((l) => l.event)).toEqual(["cron.tick"]);
    expect(lines[0]).toMatchObject({ outcome: "skipped", fields: { steps: CRON_STEPS.length - 1, worked: 0, failed: 0 } });
  });

  it("a failing step is an error line; the others still run", async () => {
    const scope = newScope("cron");
    await runScope(scope, async () => {
      const a = await cronStep("fx", async () => {
        throw new Error("injected");
      });
      const b = await cronStep("weather", async () => 3);
      expect([a.outcome, b.outcome]).toEqual(["failed", "ok"]);
    });
    expect(lines.map((l) => [l.event, l.level, l.outcome])).toEqual([
      ["cron.step.finish", "error", "failed"],
      ["cron.step.finish", "info", "ok"],
    ]);
  });
  it("a step that throws, even synchronously, doesn't stop the steps run with it, and all share the tick's trace (R6)", async () => {
    const scope = newScope("cron", { trace: "feedfacefeedface" });
    const out = await runScope(scope, () =>
      Promise.all([
        cronStep("fx", (() => {
          throw new Error("sync");
        }) as unknown as () => Promise<number>),
        cronStep("weather", async () => {
          throw new Error("async");
        }),
        cronStep("purge", async () => 2),
      ]),
    );
    expect(out.map((s) => s.outcome)).toEqual(["failed", "failed", "ok"]);
    expect(lines.filter((l) => l.event === "cron.step.finish").map((l) => [l.fields?.step, l.trace])).toEqual([
      ["fx", "feedfacefeedface"],
      ["weather", "feedfacefeedface"],
      ["purge", "feedfacefeedface"],
    ]);
  });

  it("photo requests keep one console line each, but their roll-up reaches D1 with the tick, not per request (R6)", async () => {
    await quietFx();
    await h.scheduled(); // flush anything earlier tests left in this isolate
    await h.db.prepare("DELETE FROM log_rollup_trip").run();
    lines.length = 0;
    for (let i = 0; i < 3; i++) await h.call("GET", `/api/img/${"0".repeat(15)}${i}.jpg`, undefined, { as: "blair@example.com" });
    expect(lines.filter((l) => l.event === "api.request" && l.route === "/api/img/:name")).toHaveLength(3);
    const rows = () => h.db.prepare("SELECT SUM(n) AS n FROM log_rollup_trip WHERE route='/api/img/:name'").first<{ n: number | null }>();
    expect((await rows())?.n ?? 0).toBe(0);
    await h.scheduled();
    expect((await rows())?.n).toBe(3);
  });

  it("the scheduled handler awaits the whole tick rather than handing it to waitUntil (R6)", async () => {
    await quietFx();
    const waits: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
    await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: Date.now(), noRetry() {} } as ScheduledController, h.env, ctx);
    expect(waits).toHaveLength(0);
    expect(lines.filter((l) => l.event === "cron.tick")).toHaveLength(1);
  });
});

describe("the durable copy", () => {
  it("is capped per request, with one log.dropped line", async () => {
    const scope = newScope("api", { request_id: "cap-test-0001" });
    runScope(scope, () => {
      for (let i = 0; i < MAX_DURABLE_PER_SCOPE + 5; i++) log.warn("db.read_degraded", { part: "prep" });
    });
    await persistScope(h.env.DB, scope);
    expect(await h.db.prepare("SELECT COUNT(*) n FROM log_lines").first()).toEqual({ n: MAX_DURABLE_PER_SCOPE });
    expect(lines.filter((l) => l.event === "log.dropped").map((l) => l.fields)).toEqual([{ count: 5, cap: "request" }]);
  });

  it("never fails the caller when D1 does", async () => {
    const scope = newScope("api");
    runScope(scope, () => log.warn("db.read_degraded", { part: "prep" }));
    h.failD1(/log_lines/);
    await expect(persistScope(h.env.DB, scope)).resolves.toBeUndefined();
    expect(lines.at(-1)?.event).toBe("log.persist_failed");
  });
});

describe("POST /api/logs and reading logs", () => {
  const line = (over: Record<string, unknown> = {}) => ({ event: "client.uncaught", level: "error", fields: { source: "error", online: true }, error: { class: "TypeError", msg: "other" }, ref: "c1a2b3c4", session: "abc123def", ...over });

  it("caps each person's lines a day, and phones can't use the worker's reserve of the day's budget (R10d)", async () => {
    const twenty = { lines: Array.from({ length: 20 }, () => line()) };
    let status = 0;
    let posted = 0;
    for (let i = 0; i < 8 && status !== 429; i++) {
      status = (await h.call("POST", "/api/logs", twenty, { as: "casey@example.com" })).status;
      if (status === 201) posted += 20;
      // The per-minute limit is another thing: reset it so only the day's cap is tested here.
      await h.db.prepare("DELETE FROM api_rate_limits WHERE key LIKE '%:logs'").run();
    }
    expect(status).toBe(429);
    expect(posted).toBeLessThanOrEqual(CLIENT_LINES_PER_DAY);
    expect((await h.call("POST", "/api/logs", { lines: [line()] }, { as: "blair@example.com" })).status).toBe(201); // someone else isn't affected

    // Fill the phones' share of the day; then a phone's line is dropped and the worker's own still kept.
    await h.db.prepare("DELETE FROM log_lines").run();
    const day = new Date().toISOString().slice(0, 10);
    const fill = MAX_DURABLE_PER_DAY - SERVER_RESERVE_PER_DAY;
    await h.db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<${fill}) INSERT INTO log_lines (ts,day,level,service,event) SELECT ?,?,'error','client','client.uncaught' FROM n`).bind(`${day}T00:00:00.000Z`, day).run();
    await h.call("POST", "/api/logs", { lines: [line()] }, { as: "alex@example.com" });
    expect(await h.db.prepare("SELECT COUNT(*) n FROM log_lines").first()).toEqual({ n: fill });
    const scope = newScope("api", { request_id: "reserve-0001" });
    runScope(scope, () => log.warn("db.read_degraded", { part: "prep" }));
    await persistScope(h.env.DB, scope);
    expect(await h.db.prepare("SELECT COUNT(*) n FROM log_lines").first()).toEqual({ n: fill + 1 });
  }, 20_000);

  it("takes a phone's registered lines (family too), with who from the session", async () => {
    const res = await h.call("POST", "/api/logs", { lines: [line(), line({ event: "api.request" }), line({ event: "client.write_refused", level: "info" })] }, { as: "mum@example.com" });
    expect(res.status).toBe(201);
    expect(res.json).toEqual({ ok: true, accepted: 1 });
    const got = lines.find((l) => l.event === "client.uncaught");
    expect(got).toMatchObject({ service: "client", role: "family", request_id: "c1a2b3c4", trace: "abc123def", error: { class: "TypeError", msg: "other" } });
    const kept = await h.db.prepare("SELECT event, role, service FROM log_lines WHERE event='client.uncaught'").all();
    expect(kept.results).toEqual([{ event: "client.uncaught", role: "family", service: "client" }]);
  });

  it("drops what the registry doesn't allow instead of storing it", async () => {
    await h.call("POST", "/api/logs", { lines: [line({ fields: { source: "error", note: "alex@example.com" } }), line({ event: "client.write_refused", level: "warn", fields: { kind: "Dinner with Blair" } })] }, { as: "blair@example.com" });
    const out = JSON.stringify(lines);
    expect(out).not.toContain("alex@example.com");
    expect(out).not.toContain("Dinner");
    expect(lines.filter((l) => l.service === "client").every((l) => (l.redacted ?? 0) >= 1)).toBe(true);
  });

  it("refuses a body that isn't log lines", async () => {
    expect((await h.call("POST", "/api/logs", { lines: [{ ...line(), message: "free text" }] })).status).toBe(400);
    expect((await h.call("POST", "/api/logs", { lines: [] })).status).toBe(400);
  });

  it("only the triage token reads logs", async () => {
    for (let i = 0; i < 2; i++) h.failD1(/FROM backlog/); // the call, and its second try (worker/reads.ts)
    const failed = await h.call("GET", "/api/state", undefined, { as: "blair@example.com" });
    const ref = String(failed.headers.get("x-request-id")).slice(0, 8);
    expect((await h.call("GET", "/api/triage/logs", undefined, { as: "alex@example.com" })).status).toBe(401);
    expect((await h.call("GET", "/api/triage/logs/rollup", undefined, { as: "alex@example.com" })).status).toBe(401);
    const r = await h.call("GET", `/api/triage/logs?request_id=${ref}`, undefined, { triage: true });
    expect(r.status).toBe(200);
    expect(r.json.lines.map((l: LogLine) => l.event).sort()).toEqual(["api.error", "api.request"]);
    expect(r.json.lines.find((l: LogLine) => l.event === "api.error").error).toMatchObject({ msg: "injected" });
    const roll = await h.call("GET", "/api/triage/logs/rollup?sum=1&event=api.request", undefined, { triage: true });
    expect(roll.json.rows.find((x: { route: string }) => x.route === "/api/state")).toMatchObject({ n: 1, status_class: "5xx", p50_ms: expect.any(Number) });
  });
});

describe("outbound calls", () => {
  it("log host, status, duration and outcome", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 503 }));
    await log.outbound("api.frankfurter.dev", () => fetch("https://api.frankfurter.dev/v1/latest?base=NZD"), { target: "ecb_fx" });
    expect(lines).toEqual([expect.objectContaining({ event: "http.outbound", level: "warn", outcome: "failed", status: 503, fields: { host: "api.frankfurter.dev", target: "ecb_fx" } })]);
    expect(JSON.stringify(lines)).not.toContain("base=NZD");
  });
});
