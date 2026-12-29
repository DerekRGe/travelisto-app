/**
 * `npm run agent -- report <file.md> [--kind problem|idea]` with the Worker faked: the request it sends (the portal, the platform token,
 * the run from TRIP_RUN_ID, the file read as title and body), what it prints for a delivered, a kept and a repeated report, and what it
 * refuses before sending anything. The Worker side is worker/routine-reports.test.ts.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { agent } from "./agent";
import { ApiError } from "./import/api";
import { UsageError } from "./plan";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function reportFile(text: string) {
  const dir = mkdtempSync(path.join(tmpdir(), "agent-report-test-"));
  dirs.push(dir);
  const f = path.join(dir, "report.md");
  writeFileSync(f, text);
  return f;
}

const ENV = { AGENT_TOKEN: "agent-token-not-real", PORTAL_URL: "https://portal.example.test/", TRIP_RUN_ID: "run_abc" };
type Call = { url: string; method?: string; auth: string | null; body: unknown };
function fakeWorker(answer: Response | (() => Response) = Response.json({ id: "rr_1", issue: 7 }, { status: 201 })) {
  const calls: Call[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method, auth: new Headers(init?.headers).get("authorization"), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return typeof answer === "function" ? answer() : answer.clone();
  };
  return { calls, fetch };
}
async function run(argv: string[], w: ReturnType<typeof fakeWorker>, env: Record<string, string | undefined> = ENV) {
  const out: string[] = [];
  const code = await agent(argv, { base: "https://trip.example.test", env, fetch: w.fetch as typeof fetch }, { out: (l) => out.push(l) });
  return { code, text: out.join("\n") };
}

describe("npm run agent -- report", () => {
  it("sends the file's first line as the title and the rest as the body, for the run in TRIP_RUN_ID, to the portal with the platform token", async () => {
    const w = fakeWorker();
    const f = reportFile("# plan day refuses a block\n\nStep 4 says to add a block.\nThe command answered 400.\n");
    const r = await run(["report", f], w);
    expect(r.code).toBe(0);
    expect(w.calls).toEqual([
      {
        url: "https://portal.example.test/api/agent/runs/run_abc/reports",
        method: "POST",
        auth: "Bearer agent-token-not-real",
        body: { kind: "problem", title: "plan day refuses a block", body: "Step 4 says to add a block.\nThe command answered 400." },
      },
    ]);
    expect(r.text).toBe("rr_1: filed as issue #7");
    // --kind idea, before or after the file.
    await run(["report", "--kind", "idea", f], w);
    await run(["report", f, "--kind", "idea"], w);
    expect(w.calls.slice(1).map((c) => (c.body as { kind: string }).kind)).toEqual(["idea", "idea"]);
  });

  it("says plainly when the report is kept but its issue is not made yet, and when the run filed that title already", async () => {
    const f = reportFile("Title\nBody");
    expect((await run(["report", f], fakeWorker(Response.json({ id: "rr_2", issue: null }, { status: 201 })))).text).toMatch(/^rr_2: kept, but NOT delivered yet/);
    expect((await run(["report", f], fakeWorker(Response.json({ id: "rr_2", issue: null, duplicate: true })))).text).toMatch(/^rr_2: this run filed that title already \(kept, its issue not made yet\)/);
    expect((await run(["report", f, "--json"], fakeWorker())).text).toBe('{"id":"rr_1","issue":7}');
  });

  it("refuses before sending: no file, an unreadable one, a bad kind, an empty title or body, a title too long, no run, no token", async () => {
    const w = fakeWorker();
    const ok = reportFile("Title\nBody");
    for (const [argv, env] of [
      [["report"], ENV],
      [["report", "/no/such/file.md"], ENV],
      [["report", ok, "--kind", "skill"], ENV],
      [["report", ok, "--kind"], ENV],
      [["report", reportFile("Only a title")], ENV],
      [["report", reportFile("   \n")], ENV],
      [["report", reportFile(`${"x".repeat(121)}\nBody`)], ENV],
      [["report", ok], { ...ENV, TRIP_RUN_ID: undefined }],
      [["report", ok], { ...ENV, AGENT_TOKEN: undefined }],
    ] as [string[], Record<string, string | undefined>][])
      await expect(run(argv, w, env), argv.join(" ")).rejects.toThrow(UsageError);
    expect(w.calls).toEqual([]);
  });

  it("a refusal from the Worker (the run's limit, a run too old) is an error with its status", async () => {
    const w = fakeWorker(() => Response.json({ error: "This run has filed 5 reports, the most one run may", code: "run_limit" }, { status: 429 }));
    const err = await run(["report", reportFile("Title\nBody")], w).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(String(err.message)).toMatch(/429: This run has filed 5 reports/);
  });
});
