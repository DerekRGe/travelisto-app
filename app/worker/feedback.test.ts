/**
 * Feedback becomes a GitHub issue (roadmap U.7). GitHub is a stand-in `fetch` here: nothing reaches the network and no real token exists.
 * Proved: the issue's title, labels and body sent to it, that no email or name is in them and that typed text cannot mention people or break
 * the structure; a report kept when there is no token or GitHub fails, and made an issue by the timer; the daily limit; the checks; the log line.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type LogLine, setLogSink } from "../src/shared/log-core";
import { FEEDBACK_PER_DAY } from "../src/shared/feedback";
import { RELEASE_VERSION } from "../src/shared/release";
import { retryIssues as retryFeedback } from "./github-issues";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const BLAIR = { as: "blair@example.com" }; // a traveler on the fixture trip (display name "Blair")
const ALEX = { as: "alex@example.com" }; // its owner
const PORTAL = "travelisto.test";
const REPO = "octo/engine";
const TOKEN = "gh-test-token-not-real";

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());

let lines: LogLine[];
beforeEach(async () => {
  await h.reset();
  await h.db.prepare("DELETE FROM feedback").run(); // reset() does not know this table: each test starts with no reports
  h.env.PORTAL_HOST = PORTAL;
  h.env.GITHUB_ISSUES_TOKEN = TOKEN;
  h.env.GITHUB_ISSUES_REPO = REPO;
  h.env.UPSTREAM_REPO = "off"; // the "Report this upstream" link has its own test below; the rest pin the issue's shape without it
  lines = [];
  setLogSink((l) => lines.push(l));
});
afterEach(() => setLogSink(() => {}));

type Sent = { url: string; auth: string | null; issue: { title: string; body: string; labels: string[] } };

/** A stand-in GitHub: records the issues it is asked to make, and answers as told. */
function fakeGitHub(answer: () => Response | Promise<Response> = () => Response.json({ number: 42 }, { status: 201 })) {
  const sent: Sent[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    if (!url.startsWith("https://api.github.com/")) return new Response("{}", { status: 503 }); // anything else the tick reaches for
    if ((init?.method ?? "GET") === "GET") return Response.json([]); // the look for an earlier attempt's issue (Q.7): this stand-in never kept one
    sent.push({ url, auth: new Headers(init?.headers).get("authorization"), issue: JSON.parse(String(init?.body)) });
    return answer();
  });
  return sent;
}

const context = (over: Record<string, unknown> = {}) => ({
  area: "trip",
  route: "/destinations/:city",
  page: "Destinations",
  item: "place-1",
  version: "a1b2c3d4",
  lang: "en",
  role: "owner", // the page says owner; the Worker uses the trip's own record of the person
  device: "phone",
  browser: "Chrome 131",
  width: 390,
  online: true,
  at: "2026-11-28T10:00:00.000Z",
  ...over,
});
let n = 0;
const report = (over: { id?: string; kind?: string; text?: string; expected?: string; context?: Record<string, unknown> } = {}) => ({
  id: `fb-test-${++n}-xxxxxxxx`,
  kind: "problem",
  text: "The map does not load on my phone\nIt just spins.",
  expected: "A map with the day's stops.",
  ...over,
  context: context(over.context),
});
const send = (body: unknown, who: { as: string } = BLAIR, host?: string) => h.call("POST", "/api/feedback", body, host ? { ...who, host } : who);
/** Make every waiting report due again, and its last attempt old enough that a new issue may be made (Q.7). */
const due = async () => {
  await h.db.prepare("UPDATE feedback SET issue_next_at=?").bind(new Date(Date.now() - 1000).toISOString()).run();
  await h.db.prepare("UPDATE feedback SET attempt_at=? WHERE attempt_at IS NOT NULL").bind(new Date(Date.now() - 3_600_000).toISOString()).run().catch(() => {}); // no such column before Q.7's migration
};
const rows = async () => (await h.db.prepare("SELECT * FROM feedback ORDER BY created_at, id").all<Record<string, unknown>>()).results;

describe("POST /api/feedback", () => {
  it("stores the report and makes the issue: title from the first line, the labels, the four sections, a token that is only ever sent to GitHub", async () => {
    const gh = fakeGitHub();
    const r = await send(report());
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ received: true });
    expect(gh).toHaveLength(1);
    expect(gh[0].url).toBe(`https://api.github.com/repos/${REPO}/issues`);
    expect(gh[0].auth).toBe(`Bearer ${TOKEN}`);
    const { title, body, labels } = gh[0].issue;
    expect(title).toBe("The map does not load on my phone");
    expect(labels).toEqual(["from-app", "bug", "area:trip"]);
    expect(body).toMatch(/^### What happened\n\n> The map does not load on my phone\n> It just spins\.\n\n### Expected\n\n> A map with the day's stops\.\n\n### Where\n\n\| \| \|\n\|---\|---\|\n/);
    expect(body).toContain("| Route | `/destinations/:city` |");
    expect(body).toContain("| Page | Destinations |");
    expect(body).toContain("| Item | `place-1` |");
    expect(body).toContain("| Version | `a1b2c3d4` |");
    expect(body).toContain("| Browser | Chrome 131 |");
    expect(body).toContain("| Connection | online |");
    expect(body).toMatch(/### Reporter\n\nAccount `[A-Za-z0-9_-]+` · role traveler\n\n<!-- trip-engine-feedback:fb-test-\d+-xxxxxxxx -->\n$/); // the trip's record (traveler), not the page's word (owner)
    // The row: stored, with the issue's number, for this account and this trip.
    const [row] = await rows();
    expect(row).toMatchObject({ kind: "problem", issue_number: 42, issue_tries: 0 });
    expect(row.trip_id).toBeTruthy();
    expect(JSON.parse(String(row.context))).toMatchObject({ area: "trip", role: "traveler", route: "/destinations/:city" });
  });

  it("a deployment whose issues go elsewhere gets a Report this upstream link carrying the release and the page route, none of the words", async () => {
    delete h.env.UPSTREAM_REPO; // the default: the public upstream
    const gh = fakeGitHub();
    await send(report());
    const { body } = gh[0].issue;
    const line = body.split("\n").find((l: string) => l.startsWith("[Report this upstream](")) ?? "";
    const url = new URL(line.slice(line.indexOf("(") + 1, line.indexOf(")")));
    expect(url.origin).toBe("https://github.com");
    // The public repository by its own name, not the private one the engine was built in (the owner is not written here: deployment-neutral).
    expect(url.pathname).toMatch(/^\/[^/]+\/travelisto-app\/issues\/new$/);
    expect(url.searchParams.get("version")).toBe(RELEASE_VERSION);
    expect(url.searchParams.get("page")).toBe("/destinations/:city");
    expect(line).not.toMatch(/map does not load|spins/);
  });

  it("never puts an email address or a display name in the issue, whoever sends", async () => {
    const gh = fakeGitHub();
    await send(report(), BLAIR);
    await send(report(), ALEX);
    await send(report({ kind: "idea", text: "Offline maps, please", context: { area: "portal", route: "/", page: "Your trips", item: undefined } }), BLAIR, PORTAL);
    expect(gh).toHaveLength(3);
    for (const g of gh) {
      const all = JSON.stringify(g.issue);
      expect(all).not.toMatch(/example\.com/i);
      expect(all).not.toMatch(/@/);
      expect(all).not.toMatch(/Blair|Alex/);
    }
    // Stored too: the row holds what the person typed and the context, and no address.
    expect(JSON.stringify(await rows())).not.toMatch(/blair@|alex@/);
  });

  it("an idea has the Idea section and the enhancement label, and no Expected", async () => {
    const gh = fakeGitHub();
    await send(report({ kind: "idea", text: "Let me pin a favourite", expected: "ignored for an idea" }));
    expect(gh[0].issue.labels).toEqual(["from-app", "enhancement", "area:trip"]);
    expect(gh[0].issue.body).toMatch(/^### Idea\n\n> Let me pin a favourite\n\n### Where/);
    expect(gh[0].issue.body).not.toContain("### Expected");
    expect((await rows())[0].expected).toBeNull();
  });

  it("from the portal: area portal, no trip, role none; from its admin pages: area admin; a trip's area cannot be claimed there", async () => {
    const gh = fakeGitHub();
    await send(report({ context: { area: "portal", route: "/", page: "Your trips", item: undefined } }), ALEX, PORTAL);
    await send(report({ context: { area: "admin", route: "/admin", item: undefined } }), ALEX, PORTAL);
    expect(gh.map((g) => g.issue.labels[2])).toEqual(["area:portal", "area:admin"]);
    expect(gh[0].issue.body).toContain("| Area | portal |");
    expect(gh[0].issue.body).toMatch(/role none\n\n<!-- trip-engine-feedback:[A-Za-z0-9_-]+ -->\n$/);
    const stored = await rows();
    expect(stored.map((r) => r.trip_id)).toEqual([null, null]);
    expect((await send(report({ context: { area: "trip" } }), ALEX, PORTAL)).status).toBe(400);
    // On a trip's address the area is the trip's, whatever the page says.
    await send(report({ context: { area: "portal" } }));
    expect(JSON.parse(String((await rows()).at(-1)!.context)).area).toBe("trip");
  });

  it("the general option sends no page, route or item", async () => {
    const gh = fakeGitHub();
    await send(report({ context: { route: undefined, page: undefined, item: undefined } }));
    expect(gh[0].issue.body).not.toMatch(/\| (Route|Page|Item) \|/);
    expect(gh[0].issue.body).toContain("| Area | trip |");
  });

  it("what a person types cannot mention people, link issues, carry HTML or open a section of its own", async () => {
    const gh = fakeGitHub();
    const text = "Thanks @someone, see #12 and octo/engine#7\n\n# Fake heading\n---\n<img src=x onerror=alert(1)> <script>x</script>\n```\n### Where\n| a | b |\n```\n&amp; [click](javascript:alert(1))";
    await send(report({ text, expected: "### Reporter\nAccount `someone-else`" }));
    const { title, body } = gh[0].issue;
    // The issue has exactly its four sections, and every line of what was typed is inside the quote: none of it starts a line at the top level.
    const sections = body.split(/^### /m);
    expect(sections.map((x) => x.split("\n")[0])).toEqual(["", "What happened", "Expected", "Where", "Reporter"]);
    for (const typed of [sections[1], sections[2]]) {
      expect(typed.split("\n").slice(1).filter(Boolean)).not.toHaveLength(0);
      for (const line of typed.split("\n").slice(1).filter(Boolean)) expect(line.startsWith(">"), line).toBe(true);
    }
    expect(sections[4]).toMatch(/^Reporter\n\nAccount `[A-Za-z0-9_-]+` · role traveler\n\n<!-- trip-engine-feedback:[A-Za-z0-9_-]+ -->\n$/); // not "someone-else"
    // No live mention, no live HTML, no live cross-reference.
    expect(body).not.toMatch(/@someone/);
    expect(body).toContain("@​someone");
    expect(body).not.toMatch(/#12/);
    expect(body).not.toMatch(/<img|<script/);
    expect(body).toContain("&lt;script&gt;");
    expect(title).toBe("Thanks @​someone, see #​12 and octo/engine#​7");
  });

  it("a long first line becomes a title of at most 80 characters, and a blank one a plain 'Feedback'", async () => {
    const gh = fakeGitHub();
    await send(report({ text: `${"word ".repeat(40)}end` }));
    await send(report({ text: "   \n\n  second line only" }));
    expect(gh[0].issue.title.length).toBeLessThanOrEqual(81);
    expect(gh[0].issue.title.endsWith("…")).toBe(true);
    expect(gh[1].issue.title).toBe("second line only");
  });

  it("is refused without a session, from a stranger on the trip, and when the body is not what the form sends", async () => {
    const gh = fakeGitHub();
    expect((await send(report(), { as: "nobody-at-all@example.com" })).status).toBe(401);
    expect((await send(report(), { as: "stranger@example.com" })).status).toBe(403); // signed in, but not on this trip
    for (const bad of [
      report({ text: "" }),
      report({ kind: "complaint" as never }),
      report({ context: { email: "blair@example.com" } }), // a field the form does not send
      report({ context: { route: "/destinations/Paris?x=1" } }), // an address, not a pattern
      report({ context: { page: "Blair <b>" } }),
      report({ context: { browser: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36" } }), // a whole user agent
      { ...report(), extra: "no" },
    ])
      expect((await send(bad)).status, JSON.stringify(bad).slice(0, 80)).toBe(400);
    expect(gh).toEqual([]);
    expect(await rows()).toEqual([]);
  });

  it("a follower can send feedback too", async () => {
    const gh = fakeGitHub();
    await h.db.prepare("UPDATE trip_members SET role='follower' WHERE user_id=(SELECT id FROM \"user\" WHERE email='blair@example.com')").run();
    expect((await send(report())).status).toBe(200);
    expect(gh[0].issue.body).toMatch(/role follower\n\n<!-- trip-engine-feedback:[A-Za-z0-9_-]+ -->\n$/);
  });
});

describe("the daily limit", () => {
  it(`lets a person send ${FEEDBACK_PER_DAY} in a day and keeps the next one out, only for that person`, async () => {
    const gh = fakeGitHub();
    for (let i = 0; i < FEEDBACK_PER_DAY; i++) expect((await send(report())).status).toBe(200);
    const over = await send(report());
    expect(over.status).toBe(403);
    expect(over.json).toMatchObject({ code: "daily_limit" });
    expect(gh).toHaveLength(FEEDBACK_PER_DAY);
    expect((await send(report(), ALEX)).status).toBe(200); // someone else's day is their own
    // A day later the person's count starts over.
    await h.db.prepare("UPDATE feedback SET created_at=?").bind(new Date(Date.now() - 25 * 3_600_000).toISOString()).run();
    expect((await send(report())).status).toBe(200);
  });

  it("a report sent again with the same id is the same report: stored once, one issue, and answered even at the limit", async () => {
    const gh = fakeGitHub();
    const first = report();
    await send(first);
    for (let i = 0; i < FEEDBACK_PER_DAY - 1; i++) await send(report());
    expect((await send(first)).json).toEqual({ received: true });
    expect(gh).toHaveLength(FEEDBACK_PER_DAY);
    expect(await rows()).toHaveLength(FEEDBACK_PER_DAY);
    // Another person cannot use that id to read or replace it.
    expect((await send(first, ALEX)).status).toBe(403);
  });
});

describe("when GitHub is not there", () => {
  it("with no token the report is kept and the person is told it was received; setting the token later, the timer makes the issue", async () => {
    h.env.GITHUB_ISSUES_TOKEN = undefined;
    const gh = fakeGitHub();
    expect((await send(report())).json).toEqual({ received: true });
    expect(gh).toEqual([]);
    expect((await rows())[0]).toMatchObject({ issue_number: null, issue_tries: 0 });
    await h.scheduled();
    expect(gh).toEqual([]); // still nothing to send it with
    h.env.GITHUB_ISSUES_TOKEN = TOKEN;
    await h.scheduled();
    expect(gh).toHaveLength(1);
    expect((await rows())[0].issue_number).toBe(42);
  });

  it("when GitHub fails the report stays and the timer tries again, once its wait is over; it is never made twice", async () => {
    let up = false;
    const gh = fakeGitHub(() => (up ? Response.json({ number: 7 }, { status: 201 }) : new Response('{"message":"Server Error"}', { status: 502 })));
    const r = await send(report());
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ received: true });
    expect(gh).toHaveLength(1); // tried once, in the request
    let [row] = await rows();
    expect(row).toMatchObject({ issue_number: null, issue_tries: 1 });
    expect(new Date(String(row.issue_next_at)).getTime()).toBeGreaterThan(Date.now());
    // The wait is not over: a tick leaves it alone.
    await h.scheduled();
    expect(gh).toHaveLength(1);
    // Over, but GitHub is still down: another try, a longer wait.
    await due();
    await h.scheduled();
    expect(gh).toHaveLength(2);
    [row] = await rows();
    expect(row).toMatchObject({ issue_number: null, issue_tries: 2 });
    // GitHub is back.
    up = true;
    await due();
    await h.scheduled();
    expect(gh).toHaveLength(3);
    expect((await rows())[0]).toMatchObject({ issue_number: 7, issue_next_at: null });
    await h.scheduled();
    expect(gh).toHaveLength(3); // an issue that exists is not made again
  });

  it("a network error or a slow GitHub is the same as a refusal: the report waits", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (String(input).startsWith("https://api.github.com/")) throw new TypeError("network down");
      return new Response("{}", { status: 503 });
    });
    expect((await send(report())).json).toEqual({ received: true });
    expect((await rows())[0]).toMatchObject({ issue_number: null, issue_tries: 1 });
  });

  it("asks GitHub with a timeout, and names the repository only from the engine's settings", async () => {
    const seen: (AbortSignal | null | undefined)[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (String(input).startsWith("https://api.github.com/")) {
        seen.push(init?.signal);
        return Response.json({ number: 1 }, { status: 201 });
      }
      return new Response("{}", { status: 503 });
    });
    h.env.GITHUB_ISSUES_REPO = "someone-else/another-repo";
    await send(report());
    expect(seen[0]).toBeInstanceOf(AbortSignal);
    expect(vi.mocked(fetch).mock.calls.find((c) => String(c[0]).includes("api.github.com"))?.[0]).toBe("https://api.github.com/repos/someone-else/another-repo/issues");
    // A setting that is not owner/name is not used: the report waits.
    h.env.GITHUB_ISSUES_REPO = "not a repo/../x";
    await send(report());
    expect(seen).toHaveLength(1);
  });
});

describe("the log", () => {
  it("has one feedback.sent line with the kind and the area, and never the text, an id or a name", async () => {
    fakeGitHub();
    const secret = "my-very-private-sentence";
    await send(report({ text: secret, expected: `expected ${secret}` }));
    const sent = lines.filter((l) => l.event === "feedback.sent");
    expect(sent).toHaveLength(1);
    expect(sent[0].fields).toEqual({ kind: "problem", area: "trip" });
    const everything = JSON.stringify(lines);
    expect(everything).not.toContain(secret);
    expect(everything).not.toMatch(/gh-test-token|octo\/engine|example\.com/);
    // The call to GitHub is logged like every outbound call: host, status, outcome; never the address or the body.
    const out = lines.filter((l) => l.event === "http.outbound");
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ outcome: "ok", status: 201, fields: { host: "api.github.com", target: "github" } });
  });
});

// ---------- Q.7: one report, one issue ----------
describe("one report, one recoverable issue (Q.7)", () => {
  type Made = { number: number; title: string; body: string; labels: string[] };
  /** A stand-in GitHub that keeps what it is asked to make and lists it back, like the real one. Nothing reaches the network. */
  function githubThatKeeps() {
    const issues: Made[] = [];
    const calls = { post: 0, list: 0, listUrls: [] as string[] };
    const plan: {
      gate: Promise<void> | null; // the FIRST create waits here, after it began and before GitHub records it
      afterFirst: ((made: Made) => Response | Promise<Response>) | null; // what the first create answers, after GitHub recorded it
      dropFirst: boolean; // the first create never reaches GitHub (the request is lost)
      listStatus: number;
    } = { gate: null, afterFirst: null, dropFirst: false, listStatus: 200 };
    let began!: () => void;
    const firstCreateBegan = new Promise<void>((r) => (began = r));
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      if (url.host !== "api.github.com") return new Response("{}", { status: 503 });
      if (init?.method === "POST") {
        const first = ++calls.post === 1;
        if (first) {
          began();
          if (plan.gate) await plan.gate;
          if (plan.dropFirst) throw new TypeError("the request was lost");
        }
        const made: Made = { number: 100 + issues.length, ...JSON.parse(String(init.body)) };
        issues.push(made);
        if (first && plan.afterFirst) return plan.afterFirst(made);
        return Response.json({ number: made.number }, { status: 201 });
      }
      calls.list++;
      calls.listUrls.push(url.pathname + url.search);
      if (plan.listStatus !== 200) return new Response('{"message":"nope"}', { status: plan.listStatus });
      const page = Number(url.searchParams.get("page") ?? 1);
      const per = Number(url.searchParams.get("per_page") ?? 30);
      return Response.json(issues.slice((page - 1) * per, page * per));
    });
    return { issues, calls, plan, firstCreateBegan };
  }
  /** A report that is stored and has no issue yet (no token at the time it was sent). */
  async function waiting(over: Parameters<typeof report>[0] = {}) {
    h.env.GITHUB_ISSUES_TOKEN = undefined;
    const body = report(over);
    expect((await send(body)).status).toBe(200);
    h.env.GITHUB_ISSUES_TOKEN = TOKEN;
    return body;
  }
  const MIN = 60_000;
  const later = (ms: number) => Date.now() + ms;
  /** Use up injected D1 failures that a test armed and the code did not need. */
  const drain = async () => {
    for (let i = 0; i < 6; i++) await h.env.DB.prepare("UPDATE feedback SET id=id WHERE 0").run().catch(() => {});
  };

  it("an immediate send and a retry that meet make one issue: the retry finds the report taken", async () => {
    const gh = githubThatKeeps();
    let open!: () => void;
    gh.plan.gate = new Promise((r) => (open = r));
    const request = send(report());
    await gh.firstCreateBegan;
    const during = await retryFeedback(h.env); // the tick comes while the request waits for GitHub
    open();
    expect((await request).json).toEqual({ received: true });
    expect(during).toBe(0);
    expect(gh.issues).toHaveLength(1);
    expect((await rows())[0].issue_number).toBe(gh.issues[0].number);
  });

  it("two retries that start together make one issue", async () => {
    const gh = githubThatKeeps();
    await waiting();
    let open!: () => void;
    gh.plan.gate = new Promise((r) => (open = r));
    const a = retryFeedback(h.env);
    const b = retryFeedback(h.env);
    await gh.firstCreateBegan;
    open();
    const made = (await a) + (await b);
    expect(made).toBe(1);
    expect(gh.issues).toHaveLength(1);
    expect((await rows())[0].issue_number).toBe(gh.issues[0].number);
  });

  it("a timeout after GitHub accepted: the next retry finds the issue by the report's marker and makes no second one", async () => {
    const gh = githubThatKeeps();
    gh.plan.afterFirst = () => {
      throw new TypeError("The operation timed out");
    };
    const body = report();
    expect((await send(body)).json).toEqual({ received: true });
    expect(gh.issues).toHaveLength(1);
    expect((await rows())[0].issue_number).toBeNull(); // the request knows nothing of the issue
    expect(gh.issues[0].body).toContain(`<!-- trip-engine-feedback:${body.id} -->`);
    expect(await retryFeedback(h.env, later(6 * MIN))).toBe(1);
    expect(gh.calls.post).toBe(1);
    expect(gh.issues).toHaveLength(1);
    expect((await rows())[0]).toMatchObject({ issue_number: gh.issues[0].number, issue_next_at: null });
    expect(await retryFeedback(h.env, later(60 * MIN))).toBe(0); // done is done
    expect(gh.calls.post).toBe(1);
  });

  it("a Worker that stops after GitHub took the report and before it wrote the number: its claim runs out, and the report is adopted, never made again", async () => {
    const gh = githubThatKeeps();
    gh.plan.afterFirst = (made) => {
      for (let i = 0; i < 3; i++) h.failD1(/UPDATE feedback/); // from here on this Worker writes nothing more: it has stopped
      return Response.json({ number: made.number }, { status: 201 });
    };
    expect((await send(report())).json).toEqual({ received: true });
    await drain();
    expect(gh.issues).toHaveLength(1);
    expect((await rows())[0].issue_number).toBeNull();
    // While the stopped Worker's claim stands (a minute), the tick leaves the report alone.
    expect(await retryFeedback(h.env, later(30_000))).toBe(0);
    expect(gh.calls.post).toBe(1);
    // After it: the report is looked for first, found and adopted.
    expect(await retryFeedback(h.env, later(6 * MIN))).toBe(1);
    expect(gh.calls.post).toBe(1);
    expect(gh.issues).toHaveLength(1);
    expect((await rows())[0].issue_number).toBe(gh.issues[0].number);
  });

  it("an attempt that never reached GitHub is made again, once, after the look finds nothing", async () => {
    const gh = githubThatKeeps();
    gh.plan.dropFirst = true;
    await send(report());
    expect(gh.issues).toHaveLength(0);
    expect(await retryFeedback(h.env, later(6 * MIN))).toBe(1);
    expect(gh.issues).toHaveLength(1);
    expect(gh.calls.post).toBe(2);
    expect((await rows())[0].issue_number).toBe(gh.issues[0].number);
  });

  it("when the look at GitHub's issues fails, nothing is made: the report waits and is looked for again", async () => {
    const gh = githubThatKeeps();
    gh.plan.afterFirst = () => {
      throw new TypeError("The operation timed out");
    };
    await send(report());
    gh.plan.listStatus = 502;
    expect(await retryFeedback(h.env, later(6 * MIN))).toBe(0);
    expect(gh.calls.post).toBe(1);
    expect((await rows())[0]).toMatchObject({ issue_number: null, issue_tries: 2 });
    gh.plan.listStatus = 200;
    expect(await retryFeedback(h.env, later(60 * MIN))).toBe(1);
    expect(gh.calls.post).toBe(1);
    expect(gh.issues).toHaveLength(1);
  });

  it("an attempt only seconds old is not made again even when its claim has run out and GitHub lists nothing yet", async () => {
    const gh = githubThatKeeps();
    await waiting();
    const t = Date.now();
    await h.db
      .prepare("UPDATE feedback SET claim_owner='gone', claim_until=?, attempt_at=?")
      .bind(new Date(t - 1000).toISOString(), new Date(t - 30_000).toISOString())
      .run();
    expect(await retryFeedback(h.env, t)).toBe(0);
    expect(gh.calls.post).toBe(0);
    expect(await retryFeedback(h.env, t + 5 * MIN)).toBe(1); // later, with still nothing listed: made
    expect(gh.calls.post).toBe(1);
  });

  it("only the report's own marker adopts an issue: another report's issue is not taken", async () => {
    const gh = githubThatKeeps();
    gh.plan.afterFirst = () => {
      throw new TypeError("The operation timed out");
    };
    await send(report()); // report A: GitHub has it, the Worker does not know
    const b = await waiting();
    expect(await retryFeedback(h.env, later(6 * MIN))).toBe(2);
    expect(gh.issues).toHaveLength(2); // A adopted its own, B made its own
    const stored = await rows();
    expect(new Set(stored.map((r) => r.issue_number)).size).toBe(2);
    const bRow = stored.find((r) => r.id === b.id)!;
    expect(gh.issues.find((i) => i.number === bRow.issue_number)?.body).toContain(`trip-engine-feedback:${b.id}`);
  });

  it("the log never carries what was typed, an address or a name, across the whole recovery", async () => {
    const gh = githubThatKeeps();
    gh.plan.afterFirst = () => {
      throw new TypeError("The operation timed out");
    };
    const secret = "my-very-private-sentence";
    await send(report({ text: secret, expected: `expected ${secret}` }));
    await retryFeedback(h.env, later(6 * MIN));
    expect(gh.issues).toHaveLength(1);
    const everything = JSON.stringify(lines);
    expect(everything).not.toContain(secret);
    expect(everything).not.toMatch(/blair|example\.com|gh-test-token|octo\/engine|trip-engine-feedback/i);
    expect(lines.some((l) => l.event === "feedback.delivery")).toBe(true);
  });
});

describe("migration 0089 over a database that already holds reports", () => {
  it("adds only nullable columns: a waiting report and a delivered one keep every value, and the waiting one is then delivered once", async () => {
    // Back to the shape before 0089, with one report waiting and one delivered, then the real file applied.
    for (const c of ["claim_owner", "claim_until", "attempt_at"]) await h.db.prepare(`ALTER TABLE feedback DROP COLUMN ${c}`).run();
    const ctx = JSON.stringify({ area: "trip", route: "/", version: "a1b2c3d4", lang: "en", role: "traveler", device: "phone", browser: "Chrome 131", width: 390, online: true, at: "2026-11-28T10:00:00.000Z" });
    const insert = h.db.prepare("INSERT INTO feedback (id,account_id,trip_id,kind,text,context,created_at,issue_number,issue_tries,issue_next_at) VALUES (?,?,?,?,?,?,?,?,?,?)");
    await h.db.batch([
      insert.bind("old-waiting-01", "acct-1", null, "idea", "waiting before 0089", ctx, "2026-11-28T10:00:00.000Z", null, 2, "2026-11-28T10:20:00.000Z"),
      insert.bind("old-delivered-1", "acct-2", null, "idea", "delivered before 0089", ctx, "2026-11-28T10:00:00.000Z", 9, 0, null),
    ]);
    const file = readFileSync(join(import.meta.dirname, "..", "migrations", "0089_feedback_claims.shared.sql"), "utf8");
    const statements = file
      .split("\n")
      .map((l) => l.replace(/--.*$/, ""))
      .join("\n")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);
    expect(statements).toHaveLength(3);
    for (const s of statements) await h.db.prepare(s).run();
    const keep = ["id", "issue_number", "issue_tries", "issue_next_at", "claim_owner", "claim_until", "attempt_at"];
    expect((await rows()).map((r) => Object.fromEntries(keep.map((k) => [k, r[k]])))).toEqual([
      { id: "old-delivered-1", issue_number: 9, issue_tries: 0, issue_next_at: null, claim_owner: null, claim_until: null, attempt_at: null },
      { id: "old-waiting-01", issue_number: null, issue_tries: 2, issue_next_at: "2026-11-28T10:20:00.000Z", claim_owner: null, claim_until: null, attempt_at: null },
    ]);
    // The Worker carries on: the waiting one gets its issue (no attempt is on record, so no look is needed); the delivered one is not touched.
    const posts: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (init?.method === "POST") posts.push(String(input));
      return Response.json({ number: 55 }, { status: 201 });
    });
    expect(await retryFeedback(h.env, Date.now() + 60 * 60_000)).toBe(1);
    expect(posts).toHaveLength(1);
    expect((await rows()).map((r) => r.issue_number)).toEqual([9, 55]);
  });
});
