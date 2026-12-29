import { describe, expect, it } from "vitest";
import { ISSUE_LABELS } from "../worker/feedback-issue";
import { ensureLabels, missingLabels } from "./feedback-labels";

/** A stand-in GitHub: what the script lists, creates and the answers it is given. It never reaches the network. */
function fakeGitHub(existing: string[], opts: { refuse?: string; listStatus?: number } = {}) {
  const calls: { method: string; url: string; body?: { name: string; color: string; description: string }; auth: string | null }[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body, auth: headers.get("authorization") });
    if (method === "GET") return opts.listStatus ? new Response("{}", { status: opts.listStatus }) : Response.json(existing.map((name) => ({ name })));
    if (body.name === opts.refuse) return new Response("{}", { status: 403 });
    existing.push(body.name);
    return new Response("{}", { status: 201 });
  };
  return { fetch, calls };
}

describe("feedback-labels", () => {
  it("the labels are the ones the issues carry: from-app, from-routine, bug, enhancement and an area: for each area", () => {
    const names = ISSUE_LABELS.map((l) => l.name);
    expect(names).toEqual(expect.arrayContaining(["from-app", "from-routine", "bug", "enhancement", "area:portal", "area:trip", "area:admin", "area:sign-in", "area:email"]));
    for (const l of ISSUE_LABELS) {
      expect(l.color).toMatch(/^[0-9a-f]{6}$/);
      expect(l.description.length).toBeLessThanOrEqual(100); // GitHub's limit
    }
  });

  it("finds what is missing without regard to case", () => {
    expect(missingLabels(ISSUE_LABELS, ["Bug", "FROM-APP"]).map((l) => l.name)).not.toContain("bug");
    expect(missingLabels(ISSUE_LABELS, ["Bug", "FROM-APP"]).map((l) => l.name)).toContain("enhancement");
  });

  it("creates only the missing labels, with the token, on the named repository", async () => {
    const gh = fakeGitHub(["bug", "from-app", "unrelated"]);
    const done = await ensureLabels({ repo: "someone/some-repo", token: "t0ken", fetch: gh.fetch });
    expect(done).toContain("created enhancement");
    expect(done).not.toContain("created bug");
    const posts = gh.calls.filter((c) => c.method === "POST");
    expect(posts.map((c) => c.body?.name).sort()).toEqual(ISSUE_LABELS.map((l) => l.name).filter((n) => !["bug", "from-app"].includes(n)).sort());
    expect(gh.calls).not.toHaveLength(0);
    for (const c of gh.calls) {
      expect(c.url).toContain("/repos/someone/some-repo/labels");
      expect(c.auth).toBe("Bearer t0ken");
    }
  });

  it("is safe to run again: the second run creates nothing", async () => {
    const gh = fakeGitHub([]);
    await ensureLabels({ repo: "a/b", token: "t", fetch: gh.fetch });
    const again = fakeGitHub(ISSUE_LABELS.map((l) => l.name));
    expect(await ensureLabels({ repo: "a/b", token: "t", fetch: again.fetch })).toEqual(["all labels already exist"]);
    expect(again.calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("stops at a refusal and says which label and the status, never the token", async () => {
    const gh = fakeGitHub([], { refuse: "enhancement" });
    const failure = await ensureLabels({ repo: "a/b", token: "secret-token", fetch: gh.fetch }).catch((e: Error) => e);
    expect(String(failure)).toContain('"enhancement"');
    expect(String(failure)).toContain("403");
    expect(String(failure)).not.toContain("secret-token");
    expect((await ensureLabels({ repo: "a/b", token: "t", fetch: fakeGitHub([], { listStatus: 401 }).fetch }).catch((e: Error) => e)).toString()).toContain("401");
  });

  it("refuses a repository name that is not owner/name before any call", async () => {
    const gh = fakeGitHub([]);
    await expect(ensureLabels({ repo: "not a repo", token: "t", fetch: gh.fetch })).rejects.toThrow(/owner\/name/);
    expect(gh.calls).toEqual([]);
  });
});
