/**
 * Every request the app sends with an idempotency key reaches a route registered with `operation()` (roadmap H.6,
 * docs/development/architecture.md §6, "Operations"). The Worker refuses a key on any other POST, PATCH or DELETE with a 400, and the write
 * queue treats a 400 as final: a keyed write to an unregistered route would be thrown away on the phone.
 *
 * Mechanical on both sides: the app's side is every write kind the modules that send the key export, each sent with stand-in arguments,
 * every plan op the edit screens make, and the journal's direct keyed calls, captured at `fetch`; the Worker's side is `app.routes`
 * with each route's handlers. A file that starts sending the key must be added to SENDERS below, or the first test fails.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "./api-apps";
import { isOperationHandler } from "./idempotency";

const ROOT = join(import.meta.dirname, "..");
const HEADER = "x-idempotency-key";
const KEY = "w-audit-0000000001";

/** The files that send the key, and so are exercised below (src/ and scripts/, tests aside). */
// scripts/plan-documents.ts is the command-line tool: its keyed requests are driven against the real Worker in worker/plan-documents-tool.test.ts,
// and they go to the same document routes this test shows are operations.
const SENDERS = ["scripts/plan-documents.ts", "src/lib/availability-writes.ts", "src/lib/documents.ts", "src/lib/journal-social.ts","src/lib/people-writes.ts", "src/lib/photo-request-writes.ts", "src/lib/plan-writes.ts", "src/lib/stop-edit-writes.ts", "src/lib/write-queue.ts"];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (n === "node_modules") return [];
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return /\.(ts|tsx)$/.test(n) && !/\.test\.tsx?$/.test(n) ? [p] : [];
  });
}

/**
 * Stand-in arguments: any field is another stand-in, as text it is `x1`, and it has no keys of its own. Every field is truthy, so a
 * send that picks its method or path from a flag is run a second time with `falsy()`, whose every field is `false`.
 */
const anything = (): unknown =>
  new Proxy(() => {}, {
    get: (_t, p) => (p === Symbol.toPrimitive || p === "toJSON" || p === "toString" ? () => "x1" : p === "then" ? undefined : anything()),
    ownKeys: () => [],
    getOwnPropertyDescriptor: () => undefined,
  });

const falsy = (): unknown => new Proxy({}, { get: (_t, p) => (p === "then" ? undefined : false), ownKeys: () => [], getOwnPropertyDescriptor: () => undefined });

/** `send`: which call made it (one write kind's send, one plan op, one journal call), to tell a key two requests share. */
type Sent = { method: string; path: string; key: string | null; send?: number };
let sent: Sent[] = [];
beforeEach(() => {
  sent = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: (init.method ?? "GET").toUpperCase(), path: new URL(url, "https://trip.example").pathname, key: new Headers(init.headers).get(HEADER) });
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * Which of the app's routes a request reaches, worked out by Hono's own router: a stand-in app registers every route of `app.routes`
 * at its own path and method, with a handler that notes the route's index and passes on. So a route syntax is matched exactly as the
 * Worker matches it, never by a copy of the rules here.
 */
const stand = new Hono();
const hits: number[] = [];
app.routes.forEach((r, i) => {
  const note = (_c: unknown, next: () => Promise<void>) => {
    hits.push(i);
    return next();
  };
  if (r.method === "ALL") stand.all(r.path, note);
  else stand.on(r.method, r.path, note);
});

/** What the Worker's `writeIdempotency` decides for a keyed request: the route it reaches, and whether that route is an operation. */
async function verdict(s: Sent): Promise<{ routed: boolean; operation: boolean }> {
  hits.length = 0;
  await stand.request(s.path, { method: s.method });
  const matched = hits.map((i) => app.routes[i]);
  return { routed: matched.some((r) => r.method !== "ALL"), operation: matched.some((r) => isOperationHandler(r.handler)) };
}

/**
 * The app's modules, loaded at run time: the Worker's tsconfig does not compile them (JSX, the `@/` paths), so they are imported by a
 * name tsc does not follow and typed here by the little this test uses.
 */
type Kind = { kind: string; def: { send: (args: unknown, key: string) => Promise<unknown> } };
type Post = { id: string; reactions: unknown[]; replies: unknown[] };
const appModule = (name: string) => import(/* @vite-ignore */ `../src/lib/${name}`);

async function everyKeyedRequest(): Promise<Sent[]> {
  // As the app loads them (people-actions registers every queued kind; write-queue and people-writes import each other through it).
  await appModule("people-actions");
  const kinds = new Set<Kind>();
  // Every write kind each sending module exports (write-queue only defines the header; documents sends direct calls, below).
  for (const name of SENDERS.filter((f) => f.startsWith("src/lib/") && f !== "src/lib/write-queue.ts" && f !== "src/lib/documents.ts").map((f) => f.replace(/^src\/lib\/|\.ts$/g, "")))
    for (const v of Object.values(await appModule(name))) if (v && typeof v === "object" && "kind" in v && "def" in v) kinds.add(v as Kind);
  const { planWrite } = (await appModule("plan-writes")) as { planWrite: Kind };
  const { COLLECTIONS, deletable } = (await appModule("plan-fields")) as { COLLECTIONS: { id: string }[]; deletable: (c: unknown) => boolean };
  const journal = (await appModule("journal-social")) as {
    toggleReaction: (post: Post, key: string, me: string) => Promise<void>;
    sendReply: (post: Post, body: string, me: string, opts: { lang: string; family: boolean }) => Promise<boolean>;
    deleteReply: (post: Post, reply: { id: string }) => Promise<void>;
  };

  const out: Sent[] = [];
  let sends = 0;
  const take = () => {
    sends++;
    out.push(...sent.map((s) => ({ ...s, send: sends })));
    sent = [];
  };
  // Every write kind, with stand-in arguments. The plan's kind sends what its op says: every op below.
  expect(kinds.size).toBeGreaterThan(20);
  for (const kind of kinds) {
    if (kind === planWrite) continue;
    await kind.def.send(anything(), KEY);
    take();
    // The other side of any flag. A send that cannot build a request from all-false arguments (it reads into a list) has no flag
    // there to flip: what it did send, if anything, is kept.
    await kind.def.send(falsy(), KEY).catch(() => undefined);
    take();
  }
  const ops = [
    { type: "add-budget", tmp: "tmp-1", row: {} },
    ...COLLECTIONS.flatMap((c) => [
      { type: "put", coll: c.id, key: c.id === "aliases" ? "x1/x2" : "x1", row: {} },
      ...(deletable(c) ? [{ type: "delete", coll: c.id, key: c.id === "aliases" ? "x1/x2" : c.id === "pages" || c.id === "notes" ? "x1/x2" : "x1" }] : []),
      { type: "order", coll: c.id, ids: [] },
    ]),
    { type: "put-doc", coll: "days", key: "2027-02-08", data: {}, body: "" },
    { type: "put-doc", coll: "changesets", key: "x1", data: {}, body: "" },
    { type: "put-page", key: "x1/x2", data: {}, body: "" },
    { type: "put-note", key: "x1", body: "" },
  ];
  for (const op of ops) {
    await planWrite.def.send({ op }, KEY);
    take();
  }
  // The journal's direct calls, each with its own key: a reaction put on and taken off, a reply sent and deleted.
  const post: Post = { id: "post-1", reactions: [], replies: [] };
  await journal.toggleReaction(post, "heart", "acc-1");
  take();
  await journal.toggleReaction({ ...post, reactions: [{ key: "heart", by: ["acc-1"], mine: true }] }, "heart", "acc-1");
  take();
  await journal.sendReply(post, "Lovely", "acc-1", { lang: "en", family: false });
  take();
  await journal.deleteReply(post, { id: "reply-1" });
  take();
  // Trip documents' direct calls (src/lib/documents.ts), each request with its own key: a document added in two languages (two
  // requests), a file replaced, a change, the order, a removal. The stand-in answers `{}`, so the second file goes to `undefined`'s id.
  const docs = (await appModule("documents")) as {
    addDocument: (input: unknown) => Promise<unknown>;
    putDocumentFile: (id: string, lang: string, file: Blob, title?: string) => Promise<unknown>;
    changeDocument: (id: string, change: unknown) => Promise<unknown>;
    reorderDocuments: (ids: string[]) => Promise<unknown>;
    removeDocument: (id: string) => Promise<unknown>;
  };
  const pdf = new Blob(["%PDF-1.4"], { type: "application/pdf" });
  await docs.addDocument({ files: { en: pdf, "es-MX": pdf }, titles: { en: "x1", "es-MX": "x1" } });
  take();
  await docs.putDocumentFile("doc-1", "en", pdf, "x1");
  take();
  await docs.changeDocument("doc-1", { topic: null });
  take();
  await docs.reorderDocuments(["doc-1"]);
  take();
  await docs.removeDocument("doc-1");
  take();
  return out;
}

describe("every keyed request the app sends reaches an operation route", () => {
  it("the files that send the key are the ones exercised here", () => {
    const found = [...sourceFiles(join(ROOT, "src")), ...sourceFiles(join(ROOT, "scripts"))]
      .filter((p) => /writeHeaders\(|IDEMPOTENCY_HEADER|x-idempotency-key/.test(readFileSync(p, "utf8")))
      .map((p) => relative(ROOT, p))
      .sort();
    expect(found, "A new file sends the idempotency key: exercise it in this test (and register its routes with operation())").toEqual(SENDERS);
  });

  it("no keyed POST, PATCH or DELETE goes to a route that would refuse the key (400, which the queue takes as final)", async () => {
    const keyed = await everyKeyedRequest();
    const table = [...new Set(keyed.filter((s) => s.key).map((s) => `${s.method} ${s.path}`))].sort();
    // Sanity: the requests are captured (comments, plan rows, journal replies...).
    expect(table).toContain("POST /api/comments");
    expect(table).toContain("POST /api/plan/budget");
    expect(table).toContain("DELETE /api/plan/pages/x1/x2");
    expect(table).toContain("POST /api/journal/post-1/replies");
    expect(table).toContain("PUT /api/plan/items/x1");
    expect(table).toEqual(expect.arrayContaining(["POST /api/trip/documents", "PATCH /api/trip/documents/doc-1", "DELETE /api/trip/documents/doc-1"]));
    const refused: string[] = [];
    // One at a time: `verdict` reads what the stand-in app noted for the request just made.
    for (const s of keyed.filter((x) => x.key && ["POST", "PATCH", "DELETE"].includes(x.method))) {
      const v = await verdict(s);
      if (!v.routed || !v.operation) refused.push(`${s.method} ${s.path}`);
    }
    expect(refused, "register these routes with operation() (receipt in the change's batch), or stop sending the key").toEqual([]);
  });

  it("a row's PUT sends a key and reaches an operation (roadmap H.9); an order's PUT sends none; the matcher is not vacuous", async () => {
    const keyed = await everyKeyedRequest();
    const planPuts = keyed.filter((s) => s.method === "PUT" && s.path.startsWith("/api/plan/"));
    expect(planPuts.filter((s) => s.path.startsWith("/api/plan/order/")).length).toBeGreaterThan(0);
    for (const s of planPuts) {
      if (s.path.startsWith("/api/plan/order/")) expect(s.key, s.path).toBeNull();
      else expect({ path: s.path, key: s.key, ...(await verdict(s)) }).toEqual({ path: s.path, key: KEY, routed: true, operation: true });
    }
    // A key on a PUT that is not an operation is ignored (a journal reaction's set-to-value PUT sends one, harmlessly); a plan row's
    // PUT must reach an operation, or a retry after a lost answer would be refused for its moved base. A route the app sends no key
    // to is found and is not an operation.
    expect(await verdict({ method: "POST", path: "/api/events", key: KEY })).toEqual({ routed: true, operation: false });
    expect(await verdict({ method: "POST", path: "/api/plan/publish", key: KEY })).toEqual({ routed: true, operation: false });
    expect(await verdict({ method: "PUT", path: "/api/plan/order/restaurants", key: KEY })).toEqual({ routed: true, operation: false });
    expect(await verdict({ method: "DELETE", path: "/api/plan/items/x1", key: KEY })).toEqual({ routed: true, operation: true });
  });

  it("a key names one request: no write sends one key on two requests (stop.went_checkin's PUT carries none)", async () => {
    const keyed = (await everyKeyedRequest()).filter((s) => s.key);
    const bySend = new Map<string, string[]>();
    for (const s of keyed) bySend.set(`${s.send} ${s.key}`, [...(bySend.get(`${s.send} ${s.key}`) ?? []), `${s.method} ${s.path}`]);
    const shared = [...bySend.values()].filter((list) => list.length > 1).map((list) => list.join(" + "));
    expect(shared).toEqual([]);
  });
});
