/**
 * Operations (roadmap H.6, audit A3 and A10; docs/development/architecture.md §6, "Operations: id, receipt, replay, fingerprint"): a write sent
 * with an idempotency key stores its change and its receipt in one batch, reads its body once and never past the route's own limit,
 * and is recognised by a fingerprint that covers its query and the headers that change what it means. Uploads stage their file so a
 * request that stops halfway leaves nothing the timer does not clean up.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tripPrefix } from "./files";
import worker from "./index";
import { createHarness, FIXTURE_TRIP, type Harness } from "./test-harness";

let h: Harness;
const BLAIR = "blair@example.com";
const CASEY = "casey@example.com";
const MUM = "mum@example.com";
const key = (k: string) => ({ "x-idempotency-key": k });
const PDF = () => new Uint8Array([37, 80, 68, 70, 45, 49]);
const MB = 1024 * 1024;

beforeAll(async () => {
  // The stop edits below are made on "today" in a trip whose clock is set (as in worker/stop-edits.test.ts).
  h = await createHarness({ settings: { timeZone: "Pacific/Apia" } });
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
  // The bucket is not reset with the databases.
  for (const o of (await h.files.list({ prefix: "trips/" })).objects) await h.files.delete(o.key);
});

const count = async (sql: string, ...binds: unknown[]) => Number((await h.tripDb.prepare(sql).bind(...binds).first<{ n: number }>())?.n ?? 0);
const objects = async (prefix: string) => (await h.files.list({ prefix: tripPrefix(FIXTURE_TRIP.id) + prefix })).objects.map((o) => o.key);
const upload = (target: string, filename: string, k?: string, body: Uint8Array = PDF(), type = "application/pdf", as = BLAIR) =>
  h.call("POST", `/api/attachments?target_id=${encodeURIComponent(target)}&filename=${encodeURIComponent(filename)}`, undefined, { as, raw: body, headers: { "content-type": type, ...(k ? key(k) : {}) } });
const hex = async (bytes: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** A body made as it is read, `size` bytes in `chunk`-byte pieces, that counts how much of it was pulled. */
function lazyBody(size: number, chunk = 64 * 1024) {
  let pulled = 0;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(ctrl) {
        if (pulled >= size) return ctrl.close();
        const n = Math.min(chunk, size - pulled);
        pulled += n;
        ctrl.enqueue(new Uint8Array(n).fill(0x20));
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, pulled: () => pulled };
}

/** A streamed (chunked) request: no Content-Length unless one is given. The harness's `call` sends whole bodies only. */
async function stream(method: string, path: string, body: ReadableStream<Uint8Array>, headers: Record<string, string>) {
  const waits: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
  const req = new Request(`http://${FIXTURE_TRIP.hostname}${path}`, { method, headers: { "cf-connecting-ip": "203.0.113.7", "x-dev-user": BLAIR, ...headers }, body, duplex: "half" } as RequestInit);
  const res = await worker.fetch(req, h.env, ctx);
  await Promise.all(waits);
  return { status: res.status, text: await res.text() };
}

describe("one change for one key", () => {
  it("two simultaneous requests with one key make one comment, and both are answered with it", async () => {
    // Both requests are held at their write, so both have looked for a receipt and found none before either stores anything.
    const first = h.hold(/INSERT INTO comments/);
    const second = h.hold(/INSERT INTO comments/);
    const send = () => h.call("POST", "/api/comments", { target_id: "h-1", body: "At the same moment" }, { as: BLAIR, headers: key("w-race-comment-1") });
    const a = send();
    await first.reached;
    const b = send();
    await second.reached;
    first.release();
    second.release();
    const [ra, rb] = await Promise.all([a, b]);
    expect([ra.status, rb.status]).toEqual([201, 201]);
    expect(rb.json.id).toBe(ra.json.id);
    expect([ra, rb].filter((r) => r.headers.get("x-idempotent-replay") === "1")).toHaveLength(1);
    expect(await count("SELECT COUNT(*) AS n FROM comments WHERE body=?", "At the same moment")).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM write_receipts WHERE key=?", "w-race-comment-1")).toBe(1);
  });

  it("two simultaneous uploads with one key store one row and keep one file", async () => {
    const first = h.hold(/INSERT INTO attachments/);
    const second = h.hold(/INSERT INTO attachments/);
    const a = upload("h-1", "ticket.pdf", "w-race-upload-1");
    await first.reached;
    const b = upload("h-1", "ticket.pdf", "w-race-upload-1");
    await second.reached;
    first.release();
    second.release();
    const [ra, rb] = await Promise.all([a, b]);
    expect([ra.status, rb.status]).toEqual([201, 201]);
    expect(rb.json.id).toBe(ra.json.id);
    expect(await count("SELECT COUNT(*) AS n FROM attachments WHERE target_id='h-1'")).toBe(1);
    // The losing attempt's own object is removed at once; the winner's is the one its row names.
    const kept = (await h.tripDb.prepare("SELECT r2_key FROM attachments WHERE id=?").bind(ra.json.id).first<{ r2_key: string }>())!.r2_key;
    expect(await objects("uploads/")).toEqual([tripPrefix(FIXTURE_TRIP.id) + kept]);
    expect(await count("SELECT COUNT(*) AS n FROM pending_r2_deletions")).toBe(0);
  });

  it("two simultaneous budget rows with one key add one row to the draft", async () => {
    const first = h.hold(/INSERT INTO plan_budget_rows/);
    const second = h.hold(/INSERT INTO plan_budget_rows/);
    const send = () => h.call("POST", "/api/plan/budget", { data: { category: "Food", item: "Night market", est_local: "30" } }, { as: BLAIR, headers: key("w-race-budget-1") });
    const a = send();
    await first.reached;
    const b = send();
    await second.reached;
    first.release();
    second.release();
    const [ra, rb] = await Promise.all([a, b]);
    expect([ra.status, rb.status]).toEqual([201, 201]);
    expect(rb.json).toEqual(ra.json);
    // The stored answer is the whole first answer, H.8's revision and stamp included (putRow makes it in SQL in the same batch).
    const row = await h.tripDb.prepare("SELECT id, revision, updated_at FROM plan_budget_rows").first<{ id: number; revision: number; updated_at: string }>();
    expect(ra.json).toEqual({ id: String(row?.id), changed: true, updated_at: row?.updated_at, revision: row?.revision });
    expect(await count("SELECT COUNT(*) AS n FROM plan_budget_rows")).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM plan_changes WHERE tbl='plan_budget_rows'")).toBe(1);
  });

  it("two simultaneous check-ins with one key (the phone's own id, stored if not there): one row, and the second answers with the first's receipt", async () => {
    const first = h.hold(/INSERT OR IGNORE INTO checkins/);
    const second = h.hold(/INSERT OR IGNORE INTO checkins/);
    const send = () => h.call("POST", "/api/checkins", { id: "ci-race-000001", date: "2027-02-11", stop_key: null, note: "Here" }, { as: BLAIR, headers: key("w-race-checkin-1") });
    const a = send();
    await first.reached;
    const b = send();
    await second.reached;
    first.release();
    second.release();
    const [ra, rb] = await Promise.all([a, b]);
    expect([ra.status, rb.status]).toEqual([200, 200]);
    expect(rb.json).toEqual(ra.json);
    expect([ra, rb].filter((r) => r.headers.get("x-idempotent-replay") === "1")).toHaveLength(1);
    expect(await count("SELECT COUNT(*) AS n FROM checkins WHERE id='ci-race-000001'")).toBe(1);
  });

  it("an interruption after the change and before the answer: the retry gets the original answer, and nothing is added twice", async () => {
    const idea = await h.call("POST", "/api/backlog", { type: "idea", title: "Night market" }, { as: BLAIR });
    expect(idea.status).toBe(201);
    const send = () => h.call("POST", "/api/comments", { target_id: idea.json.id, body: "Count me in" }, { as: CASEY, headers: key("w-cut-off-0001") });
    // The comment is stored, then the request fails before it answers: the read that decides whether to wake triage fails.
    h.failD1(/SELECT 1 FROM backlog WHERE id=\? AND status IN/);
    const cut = await send();
    expect(cut.status).toBe(500);
    expect(await count("SELECT COUNT(*) AS n FROM comments WHERE body=?", "Count me in")).toBe(1);
    const retry = await send();
    expect(retry.status).toBe(201);
    expect(retry.headers.get("x-idempotent-replay")).toBe("1");
    const stored = await h.tripDb.prepare("SELECT id FROM comments WHERE body=?").bind("Count me in").first<{ id: string }>();
    expect(retry.json.id).toBe(stored?.id);
    expect(await count("SELECT COUNT(*) AS n FROM comments WHERE body=?", "Count me in")).toBe(1);
  });

  it("the answer stored with the change is the row as stored (a new idea, then a change to it)", async () => {
    const stored = async (id: string) => ((await h.call("GET", "/api/state", undefined, { as: BLAIR })).json.backlog as { id: string }[]).find((b) => b.id === id);
    const added = await h.call("POST", "/api/backlog", { type: "restaurant", title: "Noodle bar", url: "https://example.com/noodles", city: "harbour" }, { as: BLAIR, headers: key("w-answer-add-1") });
    expect(added.status).toBe(201);
    expect(await stored(added.json.id)).toEqual(added.json);
    const changed = await h.call("PATCH", `/api/backlog/${added.json.id}`, { status: "accepted", resolution_note: "Booked" }, { as: BLAIR, headers: key("w-answer-chg-1") });
    expect(changed.status).toBe(200);
    expect(await stored(added.json.id)).toEqual(changed.json);
  });

  it("a row an operation adds takes an id made from the account and the key, so every retry names the same row", async () => {
    const send = (as: string) => h.call("POST", "/api/backlog", { type: "idea", title: "Hot springs" }, { as, headers: key("w-stable-id-01") });
    const first = await send(BLAIR);
    expect(first.status).toBe(201);
    // Even with the row and its receipt gone (a receipt is kept 60 days), the same operation names the same row again.
    await h.tripDb.prepare("DELETE FROM backlog WHERE id=?").bind(first.json.id).run();
    await h.tripDb.prepare("DELETE FROM write_receipts WHERE key='w-stable-id-01'").run();
    expect((await send(BLAIR)).json.id).toBe(first.json.id);
    // Another account's key is another operation.
    expect((await send(CASEY)).json.id).not.toBe(first.json.id);
  });
});

describe("the body is read once, and never past the route's limit", () => {
  it("an oversized chunked JSON body is refused before it is buffered", async () => {
    const body = lazyBody(8 * MB);
    const res = await stream("POST", "/api/comments", body.stream, { "content-type": "application/json", ...key("w-big-json-001") });
    expect(res.status).toBe(413);
    expect(body.pulled()).toBeLessThanOrEqual(3 * MB + 64 * 1024);
  });

  it("an oversized chunked upload is refused at the upload limit, before it is buffered", async () => {
    const body = lazyBody(17 * MB);
    const res = await stream("POST", "/api/attachments?target_id=h-1&filename=big.pdf", body.stream, { "content-type": "application/pdf", ...key("w-big-file-001") });
    expect(res.status).toBe(413);
    expect(body.pulled()).toBeLessThanOrEqual(15 * MB + 64 * 1024);
    expect(await count("SELECT COUNT(*) AS n FROM attachments")).toBe(0);
  });

  it("a declared length over the limit is refused without reading the body", async () => {
    const body = lazyBody(MB);
    const res = await stream("POST", "/api/comments", body.stream, { "content-type": "application/json", "content-length": String(4 * MB), ...key("w-declared-01") });
    expect(res.status).toBe(413);
    expect(body.pulled()).toBe(0);
  });
});

describe("the fingerprint", () => {
  it("the same key aimed at two upload targets is refused, not replayed", async () => {
    const a = await upload("h-1", "ticket.pdf", "w-two-targets-1");
    expect(a.status).toBe(201);
    const b = await upload("h-2", "ticket.pdf", "w-two-targets-1");
    expect(b.status).toBe(409);
    expect(b.headers.get("x-idempotent-replay")).toBeNull();
    expect(await count("SELECT COUNT(*) AS n FROM attachments WHERE target_id='h-1'")).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM attachments WHERE target_id='h-2'")).toBe(0);
    // The same request again is the same operation, whatever the order of its query.
    const again = await h.call("POST", "/api/attachments?filename=ticket.pdf&target_id=h-1", undefined, { as: BLAIR, raw: PDF(), headers: { "content-type": "application/pdf", ...key("w-two-targets-1") } });
    expect(again.status).toBe(201);
    expect(again.headers.get("x-idempotent-replay")).toBe("1");
    expect(again.json.id).toBe(a.json.id);
  });

  it("a file's name, type and note change what it means: the same key with another is refused", async () => {
    expect((await upload("h-1", "ticket.pdf", "w-meta-00001")).status).toBe(201);
    expect((await upload("h-1", "other.pdf", "w-meta-00001")).status).toBe(409);
    expect((await upload("h-1", "ticket.pdf", "w-meta-00001", PDF(), "image/png")).status).toBe(409);
    const file = (note: string) =>
      h.call("POST", `/api/trip/resources?filename=plan.pdf&note=${note}`, undefined, { as: BLAIR, raw: PDF(), headers: { "content-type": "application/pdf", ...key("w-note-00001") } });
    expect((await file("first")).status).toBe(201);
    expect((await file("second")).status).toBe(409);
    expect(await count("SELECT COUNT(*) AS n FROM resources WHERE kind='file'")).toBe(1);
  });

  it("query permutations: a repeated scalar parameter's order is part of the fingerprint, other order is not (Q.13, R9)", async () => {
    const send = (query: string, k: string) =>
      h.call("POST", `/api/trip/resources?${query}`, undefined, { as: BLAIR, raw: PDF(), headers: { "content-type": "application/pdf", ...key(k) } });
    // The route reads `filename` with .get(): the first value. Two orders select two different files, so they cannot share a receipt.
    const first = await send("filename=one.pdf&filename=two.pdf", "w-q13-order-1");
    expect(first.status).toBe(201);
    const swapped = await send("filename=two.pdf&filename=one.pdf", "w-q13-order-1");
    expect(swapped.status).toBe(409);
    expect(swapped.headers.get("x-idempotent-replay")).toBeNull();
    expect(await count("SELECT COUNT(*) AS n FROM resources WHERE kind='file'")).toBe(1);
    // The same repeated parameters in the same order are the same request.
    const again = await send("filename=one.pdf&filename=two.pdf", "w-q13-order-1");
    expect(again.headers.get("x-idempotent-replay")).toBe("1");
    // Different parameters in another order are still one request.
    const a = await send("note=n&filename=three.pdf", "w-q13-order-2");
    expect(a.status).toBe(201);
    const b = await send("filename=three.pdf&note=n", "w-q13-order-2");
    expect(b.headers.get("x-idempotent-replay")).toBe("1");
    expect(b.json).toEqual(a.json);
    expect(await count("SELECT COUNT(*) AS n FROM resources WHERE kind='file'")).toBe(2);
  });

  it("a receipt from before the fingerprint is compared by the older hash (method, path, body); a new one keeps that hash for a rolled-back Worker", async () => {
    const body = { target_id: "h-1", body: "Older receipt" };
    const a = await h.call("POST", "/api/comments", body, { as: BLAIR, headers: key("w-legacy-0001") });
    const row = await h.tripDb.prepare("SELECT req_hash FROM write_receipts WHERE key='w-legacy-0001'").first<{ req_hash: string }>();
    expect(row?.req_hash).toBe(await hex(new TextEncoder().encode(`POST /api/comments\n${JSON.stringify(body)}`)));
    // As the Worker before H.6 wrote it: the older hash only.
    await h.tripDb.prepare("UPDATE write_receipts SET fingerprint=NULL WHERE key='w-legacy-0001'").run();
    const same = await h.call("POST", "/api/comments", body, { as: BLAIR, headers: key("w-legacy-0001") });
    expect(same.headers.get("x-idempotent-replay")).toBe("1");
    expect(same.json.id).toBe(a.json.id);
    expect((await h.call("POST", "/api/comments", { ...body, body: "Another" }, { as: BLAIR, headers: key("w-legacy-0001") })).status).toBe(409);
    // Older still: no hash at all, compared by method and path.
    await h.tripDb.prepare("UPDATE write_receipts SET req_hash=NULL WHERE key='w-legacy-0001'").run();
    expect((await h.call("POST", "/api/comments", body, { as: BLAIR, headers: key("w-legacy-0001") })).json.id).toBe(a.json.id);
  });
});

describe("which routes take a key", () => {
  it("a key on a write whose route takes none is refused before the route runs; a PUT's key is ignored", async () => {
    const events = await h.call("POST", "/api/events", { events: [{ kind: "view", name: "home", path: "/" }] }, { as: BLAIR, headers: key("w-no-route-01") });
    expect(events.status).toBe(400);
    expect(await count("SELECT COUNT(*) AS n FROM usage_events")).toBe(0);
    const vote = await h.call("PUT", "/api/votes/h-1", { value: 1 }, { as: BLAIR, headers: key("w-a-put-00001") });
    expect(vote.status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM write_receipts")).toBe(0);
  });

  describe("every route the app sends a key to stores its receipt with its change, and replays it", () => {
    const TODAY = "2027-02-11";
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2027-02-10T21:00:00Z")); // 10:00 on the 18th in the trip's time zone
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    type Case = { name: string; as?: string; setup?: () => Promise<Record<string, string>>; send: (v: Record<string, string>, k: string, as: string) => ReturnType<Harness["call"]> };
    const json = (method: string, path: string, body?: unknown) => (_v: Record<string, string>, k: string, as: string) => h.call(method, path, body, { as, headers: key(k) });
    const post = async (path: string, body: unknown, as = BLAIR) => {
      const r = await h.call("POST", path, body, { as });
      expect(r.status, r.text).toBeLessThan(300);
      return r.json;
    };
    const journalPost = async () => {
      expect((await h.call("POST", "/api/journal", { id: "post-op-0001", trip_date: "2026-11-10", body: "A long lunch" }, { as: BLAIR })).status).toBe(201);
      return { post: "post-op-0001" };
    };
    const cases: Case[] = [
      { name: "POST /api/comments", send: json("POST", "/api/comments", { target_id: "h-1", body: "Yes please" }) },
      { name: "DELETE /api/comments/:id", setup: async () => ({ id: (await post("/api/comments", { target_id: "h-1", body: "Gone soon" })).id }), send: (v, k, as) => h.call("DELETE", `/api/comments/${v.id}`, undefined, { as, headers: key(k) }) },
      { name: "POST /api/backlog", send: json("POST", "/api/backlog", { type: "idea", title: "A boat trip" }) },
      { name: "PATCH /api/backlog/:id", setup: async () => ({ id: (await post("/api/backlog", { type: "idea", title: "A walk" })).id }), send: (v, k, as) => h.call("PATCH", `/api/backlog/${v.id}`, { status: "declined", resolution_note: "Too far" }, { as, headers: key(k) }) },
      { name: "DELETE /api/backlog/:id", setup: async () => ({ id: (await post("/api/backlog", { type: "idea", title: "A swim" })).id }), send: (v, k, as) => h.call("DELETE", `/api/backlog/${v.id}`, undefined, { as, headers: key(k) }) },
      {
        name: "DELETE /api/approvals/:changesetId",
        setup: async () => {
          expect((await h.call("PUT", "/api/approvals/2026-10-01-01", { decision: "approve" }, { as: BLAIR })).status).toBe(200);
          return {};
        },
        send: json("DELETE", "/api/approvals/2026-10-01-01"),
      },
      { name: "POST /api/prep/custom", send: json("POST", "/api/prep/custom", { topic: "money", title: "Small notes", who: "group" }) },
      { name: "DELETE /api/prep/custom/:id", setup: async () => ({ id: (await post("/api/prep/custom", { topic: "apps", title: "Maps", who: "me" })).id }), send: (v, k, as) => h.call("DELETE", `/api/prep/custom/${v.id}`, undefined, { as, headers: key(k) }) },
      { name: "POST /api/checkins", send: json("POST", "/api/checkins", { id: "ci-op-000001", date: TODAY, stop_key: `${TODAY}~n0`, note: null }) },
      {
        name: "DELETE /api/checkins/:id",
        setup: async () => ({ id: (await post("/api/checkins", { id: "ci-op-000002", date: TODAY, stop_key: null, note: null })).id }),
        send: (v, k, as) => h.call("DELETE", `/api/checkins/${v.id}`, undefined, { as, headers: key(k) }),
      },
      { name: "POST /api/availability", send: json("POST", "/api/availability", { date: TODAY, start: "09:00", end: "12:00", reason: "Work" }) },
      {
        name: "PATCH /api/availability/:id",
        setup: async () => ({ id: (await post("/api/availability", { date: TODAY, start: "13:00", end: "14:00", reason: "Work" })).id }),
        send: (v, k, as) => h.call("PATCH", `/api/availability/${v.id}`, { end: "15:00" }, { as, headers: key(k) }),
      },
      {
        name: "DELETE /api/availability/:id",
        setup: async () => ({ id: (await post("/api/availability", { date: TODAY, start: "16:00", end: "17:00", reason: "Work" })).id }),
        send: (v, k, as) => h.call("DELETE", `/api/availability/${v.id}`, undefined, { as, headers: key(k) }),
      },
      { name: "POST /api/stops/edits", send: json("POST", "/api/stops/edits", { id: "se-op000001", date: TODAY, action: "drop", stop_key: `${TODAY}~n0` }) },
      { name: "POST /api/stops/changes", setup: async () => {
        await h.db.prepare("INSERT OR IGNORE INTO trip_switches (trip_id,name,turned_on_at,turned_on_by) VALUES (?,'day-in-place','2026-12-31T00:00:00Z','x')").bind(FIXTURE_TRIP.id).run();
        return {};
      }, send: json("POST", "/api/stops/changes", { edits: [{ id: "se-op000004", date: TODAY, action: "day_title", title: "A changed day" }] }) },
      {
        name: "POST /api/stops/edits/:id/revert",
        setup: async () => ({ id: (await post("/api/stops/edits", { id: "se-op000002", date: TODAY, action: "drop", stop_key: `${TODAY}~n2` })).id }),
        send: (v, k, as) => h.call("POST", `/api/stops/edits/${v.id}/revert`, undefined, { as, headers: key(k) }),
      },
      {
        name: "POST /api/stops/edits/:id/restore",
        setup: async () => {
          const id = (await post("/api/stops/edits", { id: "se-op000003", date: TODAY, action: "drop", stop_key: `${TODAY}~sh-pony-up` })).id;
          await post(`/api/stops/edits/${id}/revert`, undefined);
          return { id };
        },
        send: (v, k, as) => h.call("POST", `/api/stops/edits/${v.id}/restore`, undefined, { as, headers: key(k) }),
      },
      { name: "POST /api/plan/budget", send: json("POST", "/api/plan/budget", { data: { category: "Food", item: "Dumplings", est_local: "12" } }) },
      {
        name: "DELETE /api/plan/budget/:id",
        setup: async () => ({ id: (await post("/api/plan/budget", { data: { category: "Food", item: "Noodles", est_local: "9" } })).id }),
        send: (v, k, as) => h.call("DELETE", `/api/plan/budget/${v.id}`, undefined, { as, headers: key(k) }),
      },
      { name: "POST /api/journal/:id/replies", as: MUM, setup: journalPost, send: (v, k, as) => h.call("POST", `/api/journal/${v.post}/replies`, { id: "reply-op-0001", body: "Lovely" }, { as, headers: key(k) }) },
      {
        name: "DELETE /api/journal/:id/replies/:reply",
        as: MUM,
        setup: async () => {
          const v = await journalPost();
          await post(`/api/journal/${v.post}/replies`, { id: "reply-op-0002", body: "Oops" }, MUM);
          return v;
        },
        send: (v, k, as) => h.call("DELETE", `/api/journal/${v.post}/replies/reply-op-0002`, undefined, { as, headers: key(k) }),
      },
      {
        name: "DELETE /api/journal/:id/reactions/:key",
        as: MUM,
        setup: async () => {
          const v = await journalPost();
          expect((await h.call("PUT", `/api/journal/${v.post}/reactions/heart`, undefined, { as: MUM })).status).toBe(200);
          return v;
        },
        send: (v, k, as) => h.call("DELETE", `/api/journal/${v.post}/reactions/heart`, undefined, { as, headers: key(k) }),
      },
      { name: "POST /api/attachments", send: (_v, k, as) => upload("h-1", "ticket.pdf", k, PDF(), "application/pdf", as) },
      { name: "POST /api/trip/resources (a link)", send: json("POST", "/api/trip/resources", { url: "https://example.com/guide", title: "A guide" }) },
      {
        name: "POST /api/trip/resources (a file)",
        send: (_v, k, as) => h.call("POST", "/api/trip/resources?filename=notes.pdf", undefined, { as, raw: PDF(), headers: { "content-type": "application/pdf", ...key(k) } }),
      },
    ];

    for (const [i, t] of cases.entries()) {
      it(t.name, async () => {
        const as = t.as ?? BLAIR;
        const v = (await t.setup?.()) ?? {};
        const k = `w-cover-${String(i).padStart(4, "0")}`;
        const first = await t.send(v, k, as);
        expect(first.status, first.text).toBeLessThan(300);
        // Stored by the batch that made the change: only that path writes the fingerprint.
        const receipt = await h.tripDb.prepare("SELECT status, body, fingerprint FROM write_receipts WHERE key=?").bind(k).first<{ status: number; body: string; fingerprint: string | null }>();
        expect(receipt?.fingerprint).toMatch(/^[0-9a-f]{64}$/);
        expect(receipt?.status).toBe(first.status);
        expect(receipt?.body).toBe(first.text);
        const again = await t.send(v, k, as);
        expect(again.status).toBe(first.status);
        expect(again.headers.get("x-idempotent-replay")).toBe("1");
        expect(again.text).toBe(first.text);
      });
    }
  });
});

describe("files are staged", () => {
  it("an upload whose row, clean-up and queue all fail leaves no file behind once the timer has run", async () => {
    // The row is refused, the object cannot be deleted at once, and the queue cannot be written either.
    h.failD1(/INSERT INTO attachments/);
    h.failR2Delete();
    h.failD1(/INSERT INTO pending_r2_deletions/);
    expect((await upload("h-1", "ticket.pdf")).status).toBe(500);
    await h.tripDb.prepare("UPDATE pending_r2_deletions SET not_before='2026-01-01T00:00:00.000Z' WHERE not_before IS NOT NULL").run();
    await h.scheduled();
    expect(await objects("uploads/")).toEqual([]);
    expect(await count("SELECT COUNT(*) AS n FROM attachments")).toBe(0);
  });

  it("an upload that stops after its file is stored and before its row is cleaned up by the timer, after the staging hour", async () => {
    h.failD1(/INSERT INTO attachments/);
    h.failR2Delete();
    expect((await upload("h-1", "ticket.pdf", "w-staged-00001")).status).toBe(500);
    // The object waits in the deletion queue, not before an hour from now: a request still running is never cut short.
    expect(await objects("uploads/")).toHaveLength(1);
    const queued = await h.tripDb.prepare("SELECT not_before FROM pending_r2_deletions").all<{ not_before: string | null }>();
    expect(queued.results).toHaveLength(1);
    expect(Date.parse(queued.results[0].not_before ?? "")).toBeGreaterThan(Date.now() + 50 * 60_000);
    await h.scheduled();
    expect(await objects("uploads/")).toHaveLength(1);
    await h.tripDb.prepare("UPDATE pending_r2_deletions SET not_before='2026-01-01T00:00:00.000Z'").run();
    await h.scheduled();
    expect(await objects("uploads/")).toEqual([]);
    expect(await count("SELECT COUNT(*) AS n FROM pending_r2_deletions")).toBe(0);
    // Nothing was stored for the key, so the retry runs, and keeps its file.
    const retry = await upload("h-1", "ticket.pdf", "w-staged-00001");
    expect(retry.status).toBe(201);
    expect(retry.headers.get("x-idempotent-replay")).toBeNull();
    expect(await objects("uploads/")).toHaveLength(1);
  });

  it("a resource file whose row and clean-up both fail is still removed later", async () => {
    h.failD1(/INSERT INTO resources/);
    h.failR2Delete();
    const r = await h.call("POST", "/api/trip/resources?filename=plan.pdf", undefined, { as: BLAIR, raw: PDF(), headers: { "content-type": "application/pdf" } });
    expect(r.status).toBe(500);
    await h.tripDb.prepare("UPDATE pending_r2_deletions SET not_before='2026-01-01T00:00:00.000Z' WHERE not_before IS NOT NULL").run();
    await h.scheduled();
    expect(await objects("resources/")).toEqual([]);
  });
});
