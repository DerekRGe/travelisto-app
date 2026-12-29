/**
 * A routine run's report about the engine becomes a GitHub issue (POST /api/agent/runs/:run/reports, worker/agent.ts; delivery
 * worker/github-issues.ts, shared with feedback). GitHub is a stand-in `fetch`: nothing reaches the network and no real token exists.
 * Proved: who may file (the platform token, a run that exists and began within a day, released or not), the checks, the per-run limit,
 * the same title kept once, storage, the issue sent, a report kept when GitHub is not there and delivered by the tick, one issue per
 * report after a timeout, that feedback and reports share the tick's one query, and that the log never carries the text.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type LogLine, setLogSink } from "../src/shared/log-core";
import { ROUTINE_REPORTS_PER_RUN } from "../src/shared/routine-report";
import { readTripSettings } from "../scripts/content-root";
import { retryIssues } from "./github-issues";
import { createHarness, type Harness } from "./test-harness";

const A = "trip-a.example.test";
const PORTAL = "travelisto.example.test";
const AGENT_TOKEN = "test-agent-token";
const REPO = "octo/engine";
const TOKEN = "gh-test-token-not-real";
let h: Harness;

beforeAll(async () => {
  h = await createHarness();
  await h.addTrip("trip-a", A, { ...readTripSettings(), name: "Alpha Trip" });
}, 60_000);
afterAll(() => h.dispose());

let lines: LogLine[];
beforeEach(async () => {
  await h.reset();
  for (const t of ["agent_runs", "routine_reports", "feedback"]) await h.db.prepare(`DELETE FROM ${t}`).run(); // reset() does not know these tables
  Object.assign(h.env, { AGENT_TOKEN, PORTAL_HOST: PORTAL, GITHUB_ISSUES_TOKEN: TOKEN, GITHUB_ISSUES_REPO: REPO });
  lines = [];
  setLogSink((l) => lines.push(l));
});
afterEach(() => {
  setLogSink(() => {});
  vi.restoreAllMocks();
});

type Made = { number: number; title: string; body: string; labels: string[] };
/** A stand-in GitHub that keeps what it is asked to make and lists it back, like the real one. */
function githubThatKeeps(answer?: (made: Made) => Response | Promise<Response>) {
  const issues: Made[] = [];
  const calls = { post: 0, list: [] as string[] };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (url.host !== "api.github.com") return new Response("{}", { status: 503 });
    if (init?.method === "POST") {
      calls.post++;
      const made: Made = { number: 100 + issues.length, ...JSON.parse(String(init.body)) };
      issues.push(made);
      return answer ? answer(made) : Response.json({ number: made.number }, { status: 201 });
    }
    calls.list.push(url.search);
    const labels = url.searchParams.get("labels");
    return Response.json(issues.filter((i) => i.labels.includes(String(labels))));
  });
  return { issues, calls };
}

const bearer = (token: string) => ({ headers: { authorization: `Bearer ${token}` } });
const agent = (method: string, path: string, body?: unknown, token = AGENT_TOKEN) => h.call(method, path, body, { host: PORTAL, ...bearer(token) });
async function claim() {
  const res = await agent("POST", "/api/agent/runs", { trip: "trip-a" });
  expect(res.status).toBe(201);
  return res.json as { run: string; token: string };
}
let n = 0;
const body = (over: Record<string, unknown> = {}) => ({ kind: "problem", title: `plan day refuses a block ${++n}`, body: "Step 4 says to add a block.\nThe command answered 400 for a valid one.", ...over });
const file = (run: string, b: unknown, token?: string) => agent("POST", `/api/agent/runs/${run}/reports`, b, token);
const rows = async () => (await h.db.prepare("SELECT * FROM routine_reports ORDER BY created_at, id").all<Record<string, unknown>>()).results;

describe("POST /api/agent/runs/:run/reports", () => {
  it("keeps the report and makes the issue: Routine: title, from-routine and bug, the run's text quoted, the run and the trip's id, the marker", async () => {
    const gh = githubThatKeeps();
    const { run } = await claim();
    const r = await file(run, body({ title: "plan day refuses a block" }));
    expect(r.status).toBe(201);
    expect(r.json).toEqual({ id: expect.stringMatching(/^rr_[A-Za-z0-9_-]+$/), issue: 100 });
    expect(gh.issues).toHaveLength(1);
    const { title, labels, body: text } = gh.issues[0];
    expect(title).toBe("Routine: plan day refuses a block");
    expect(labels).toEqual(["from-routine", "bug"]);
    expect(text).toBe(
      `### What happened / proposed change\n\n> Step 4 says to add a block.\n> The command answered 400 for a valid one.\n\n### Run\n\nRun \`${run}\`\n\n<!-- trip-engine-routine:${r.json.id} -->\n`,
    );
    // Nothing about the trip but its id: not its name, not its address.
    expect(JSON.stringify(gh.issues)).not.toMatch(/Alpha|example\.test/);
    const [row] = await rows();
    expect(row).toMatchObject({ id: r.json.id, run_id: run, trip_id: "trip-a", kind: "problem", title: "plan day refuses a block", issue_number: 100, issue_tries: 0 });
    // An idea is an enhancement.
    await file(run, body({ kind: "idea" }));
    expect(gh.issues[1].labels).toEqual(["from-routine", "enhancement"]);
  });

  it("is filed after the run is released and after its token expired, within a day of its start; not after that, and not for a run that does not exist", async () => {
    githubThatKeeps();
    const { run } = await claim();
    expect((await agent("POST", `/api/agent/runs/${run}/release`, {})).json.ok).toBe(true);
    await h.db.prepare("UPDATE agent_runs SET expires_at='2000-01-01T00:00:00.000Z' WHERE id=?").bind(run).run();
    expect((await file(run, body())).status).toBe(201);
    await h.db.prepare("UPDATE agent_runs SET created_at=? WHERE id=?").bind(new Date(Date.now() - 25 * 3_600_000).toISOString(), run).run();
    expect((await file(run, body())).status).toBe(403);
    expect((await file("run_nosuchrun", body())).status).toBe(404);
    expect(await rows()).toHaveLength(1);
  });

  it("needs the platform token on the portal host: a run token, the operator's token, none, or a trip's host are refused", async () => {
    const gh = githubThatKeeps();
    const { run, token } = await claim();
    expect((await file(run, body(), token)).status).toBe(401);
    expect((await h.call("POST", `/api/agent/runs/${run}/reports`, body(), { host: PORTAL })).status).toBe(401);
    expect((await h.call("POST", `/api/agent/runs/${run}/reports`, body(), { host: PORTAL, triage: true })).status).toBe(401);
    expect((await h.call("POST", `/api/agent/runs/${run}/reports`, body(), { host: A, ...bearer(AGENT_TOKEN) })).status).toBe(404);
    h.env.AGENT_TOKEN = undefined;
    expect((await file(run, body())).status).toBe(401);
    expect(gh.issues).toEqual([]);
    expect(await rows()).toEqual([]);
  });

  it("refuses a report that is not a title of 1 to 120 characters, a body of up to 8000 and a kind", async () => {
    const gh = githubThatKeeps();
    const { run } = await claim();
    for (const bad of [body({ title: "" }), body({ title: "x".repeat(121) }), body({ body: "" }), body({ body: "x".repeat(8001) }), body({ kind: "skill" }), { ...body(), trip: "trip-b" }, { title: "t", body: "b" }])
      expect((await file(run, bad)).status, JSON.stringify(bad).slice(0, 60)).toBe(400);
    expect((await file(run, body({ title: "x".repeat(120), body: "y".repeat(8000) }))).status).toBe(201);
    expect(gh.issues).toHaveLength(1);
  });

  it(`a run may file ${ROUTINE_REPORTS_PER_RUN}; the next is refused, and the same title again is the same report`, async () => {
    const gh = githubThatKeeps();
    const { run } = await claim();
    const first = body();
    const firstAnswer = await file(run, first);
    expect((await file(run, { ...first, body: "said again, in other words" })).json).toEqual({ id: firstAnswer.json.id, issue: 100, duplicate: true });
    for (let i = 1; i < ROUTINE_REPORTS_PER_RUN; i++) expect((await file(run, body())).status).toBe(201);
    const over = await file(run, body());
    expect(over.status).toBe(429);
    expect(over.json).toMatchObject({ code: "run_limit" });
    expect((await file(run, first)).json).toMatchObject({ id: firstAnswer.json.id, duplicate: true }); // answered even at the limit
    expect(gh.issues).toHaveLength(ROUTINE_REPORTS_PER_RUN);
    expect(await rows()).toHaveLength(ROUTINE_REPORTS_PER_RUN);
    // Another run's share is its own.
    await agent("POST", `/api/agent/runs/${run}/release`, {});
    const second = await claim();
    expect((await file(second.run, body())).status).toBe(201);
  });
});

describe("delivery", () => {
  it("with no token the report is kept and answered with no issue; the tick makes it once the token is set, and never again", async () => {
    const gh = githubThatKeeps();
    h.env.GITHUB_ISSUES_TOKEN = undefined;
    const { run } = await claim();
    const r = await file(run, body());
    expect(r.status).toBe(201);
    expect(r.json.issue).toBeNull();
    expect((await rows())[0]).toMatchObject({ issue_number: null, issue_tries: 0 });
    h.env.GITHUB_ISSUES_TOKEN = TOKEN;
    await h.scheduled();
    expect(gh.issues).toHaveLength(1);
    expect((await rows())[0].issue_number).toBe(100);
    await h.scheduled();
    expect(gh.issues).toHaveLength(1);
  });

  it("when GitHub fails the report waits and is tried again after its wait", async () => {
    let up = false;
    const gh = githubThatKeeps((made) => (up ? Response.json({ number: made.number }, { status: 201 }) : new Response("{}", { status: 422 })));
    const { run } = await claim();
    expect((await file(run, body())).json.issue).toBeNull();
    expect((await rows())[0]).toMatchObject({ issue_number: null, issue_tries: 1 });
    expect(await retryIssues(h.env)).toBe(0); // its wait is not over
    up = true;
    expect(await retryIssues(h.env, Date.now() + 6 * 60_000)).toBe(1);
    expect((await rows())[0].issue_number).toBe(gh.issues.at(-1)!.number);
  });

  it("a timeout after GitHub made the issue: the next try finds it by the report's marker under from-routine, and makes no second one", async () => {
    const gh = githubThatKeeps(() => {
      throw new TypeError("The operation timed out");
    });
    const { run } = await claim();
    const r = await file(run, body());
    expect(r.json.issue).toBeNull();
    expect(gh.issues).toHaveLength(1);
    expect(await retryIssues(h.env, Date.now() + 6 * 60_000)).toBe(1);
    expect(gh.calls.post).toBe(1);
    expect(gh.calls.list.every((q) => q.includes("labels=from-routine"))).toBe(true);
    expect((await rows())[0].issue_number).toBe(gh.issues[0].number);
  });

  it("feedback and routine reports wait in one queue: the tick delivers both, oldest first, each with its own label", async () => {
    const gh = githubThatKeeps();
    h.env.GITHUB_ISSUES_TOKEN = undefined;
    const { run } = await claim();
    await file(run, body());
    const fb = await h.call(
      "POST",
      "/api/feedback",
      { id: "fb-routine-test-1", kind: "idea", text: "An idea", context: { area: "trip", version: "a1b2c3d4", lang: "en", role: "owner", device: "phone", browser: "Chrome 131", width: 390, online: true, at: "2026-11-28T10:00:00.000Z" } },
      { host: A, as: "blair@example.com" },
    );
    expect(fb.status).toBe(200);
    h.env.GITHUB_ISSUES_TOKEN = TOKEN;
    expect(await retryIssues(h.env)).toBe(2);
    expect(gh.issues.map((i) => i.labels[0])).toEqual(["from-routine", "from-app"]);
    expect((await h.db.prepare("SELECT issue_number FROM feedback").first<{ issue_number: number }>())?.issue_number).toBe(101);
  });
});

describe("the log", () => {
  it("says a report was kept, with its kind and outcome only: never the title, the text, the run or the trip", async () => {
    githubThatKeeps();
    const { run } = await claim();
    const secret = "my-very-private-sentence";
    await file(run, body({ title: `title ${secret}`, body: `body ${secret}` }));
    await file(run, body({ title: `title ${secret}` }));
    expect(lines.filter((l) => l.event === "agent.report").map((l) => l.fields)).toEqual([
      { kind: "problem", outcome: "kept" },
      { kind: "problem", outcome: "duplicate" },
    ]);
    expect(lines.find((l) => l.event === "feedback.delivery")?.fields).toEqual({ source: "routine", outcome: "created", reconciled: false });
    const everything = JSON.stringify(lines);
    expect(everything).not.toContain(secret);
    expect(everything).not.toContain(run);
    expect(everything).not.toMatch(/gh-test-token|octo\/engine|trip-engine-routine/);
  });
});
