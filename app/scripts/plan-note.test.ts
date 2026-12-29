/**
 * `plan note` (scripts/plan.ts): a plan note in i18n/, such as a trip's own translation terms, read, written and removed over the notes
 * route of the Trip API, against a fake of that route. The route itself (its checks, the draft it writes) is worker/plan/routes.ts's,
 * proved in the Worker tests.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { plan, UsageError } from "./plan";

const scratch = mkdtempSync(join(tmpdir(), "plan-note-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function fakeTrip(notes: { path: string; body: string }[] = [], stamps: Record<string, string> = {}) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const p = url.pathname.replace("/api/triage/plan", "");
    calls.push({ method, path: p, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    if (p === "/draft") return Response.json({ source: { notes }, stamps: { notes: stamps }, budgetIds: [] });
    if (p.startsWith("/notes/") && method === "PUT") return Response.json({ changed: true }, { status: notes.some((n) => `/notes/${n.path}` === p) ? 200 : 201 });
    if (p.startsWith("/notes/") && method === "DELETE") return Response.json({ removed: true });
    return Response.json({ error: `unexpected ${method} ${p}` }, { status: 500 });
  }) as typeof fetch;
  return { calls, fetcher };
}

async function run(argv: string[], trip: ReturnType<typeof fakeTrip>) {
  const lines: string[] = [];
  const code = await plan(argv, { base: "https://trip.test", env: { TRIAGE_TOKEN: "tok" }, fetch: trip.fetcher }, { out: (l) => lines.push(l) });
  return { code, text: lines.join("\n") };
}

describe("plan note", () => {
  it("writes a note from a file as it is, over the notes route, with the stamp it read", async () => {
    const file = join(scratch, "glossary.md");
    writeFileSync(file, "# Terms\n\n| English | Español (MX) |\n|---|---|\n| the harbour walk | el paseo del puerto |\n");
    const added = fakeTrip();
    const r = await run(["note", "i18n/glossary.es-MX.md", "--file", file], added);
    expect(r).toEqual({ code: 0, text: "added note i18n/glossary.es-MX.md" });
    expect(added.calls.at(-1)).toEqual({ method: "PUT", path: "/notes/i18n/glossary.es-MX.md", body: { body: "# Terms\n\n| English | Español (MX) |\n|---|---|\n| the harbour walk | el paseo del puerto |\n" } });

    const existing = fakeTrip([{ path: "i18n/glossary.es-MX.md", body: "old" }], { "i18n/glossary.es-MX.md": "2026-11-24T00:00:00.000Z" });
    const u = await run(["note", "i18n/glossary.es-MX.md", "--file", file], existing);
    expect(u.text).toBe("updated note i18n/glossary.es-MX.md");
    expect((existing.calls.at(-1)?.body as { base?: string }).base).toBe("2026-11-24T00:00:00.000Z");
  });

  it("lists the notes, prints one and removes one", async () => {
    const trip = fakeTrip([{ path: "i18n/glossary.es-MX.md", body: "Terms here" }]);
    expect((await run(["note"], trip)).text).toBe("i18n/glossary.es-MX.md\t10 characters");
    expect((await run(["note", "i18n/glossary.es-MX.md"], trip)).text).toBe("Terms here");
    expect((await run(["note", "i18n/glossary.es-MX.md", "--remove"], trip)).text).toBe("removed note i18n/glossary.es-MX.md");
    expect(trip.calls.at(-1)).toEqual({ method: "DELETE", path: "/notes/i18n/glossary.es-MX.md" });
  });

  it("refuses a path the notes route would refuse, a missing note and a .json note that is not JSON, before writing anything", async () => {
    const trip = fakeTrip();
    const file = join(scratch, "x.md");
    writeFileSync(file, "x");
    for (const bad of ["glossary.es-MX.md", "research/terms.md", "i18n/../trip.json", "i18n/sub/terms.md", "i18n/terms.html"])
      await expect(run(["note", bad, "--file", file], trip)).rejects.toThrow(/not a note path.*a \.md, \.json or \.txt file in i18n\//);
    await expect(run(["note", "i18n/glossary.es-MX.md"], trip)).rejects.toThrow(UsageError);
    await expect(run(["note", "i18n/glossary.es-MX.md", "--remove"], trip)).rejects.toThrow(/no note/);
    const notJson = join(scratch, "overrides.json");
    writeFileSync(notJson, "{ not json");
    await expect(run(["note", "i18n/overrides.es-MX.json", "--file", notJson], trip)).rejects.toThrow(/not valid JSON/);
    expect(trip.calls.every((c) => c.method === "GET")).toBe(true);
  });
});
