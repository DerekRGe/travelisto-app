/**
 * Operations: a write the app may send more than once is answered once (docs/development/architecture.md §6, "Operations: id, receipt, replay,
 * fingerprint"; roadmap H.6, audit A3 and A10; the receipts are migrations 0041, 0043 and 0076).
 *
 * The write queue (src/lib/write-queue.ts) sends a write again until it gets an answer, with the same `x-idempotency-key` each time.
 * Only a route registered with `operation()` takes a key, and then:
 *
 *  - `operation()` reads the body once, never past the route's own limit (413 before more of it is held), and works out the
 *    request's fingerprint: method, path, the query sorted by name (a repeated name keeps its values' order), the content type, the action time and the body. The route reads the same bytes.
 *  - A receipt for (account, key) with that fingerprint is answered at once, with `x-idempotent-replay: 1`, and the route does not run;
 *    a receipt with another fingerprint is refused (409), never replayed.
 *  - Otherwise the route runs and stores its change with `commit` (or `commitIfChanged`): the change's statements and the receipt in ONE
 *    batch, the receipt last, by a plain INSERT. Of two simultaneous requests with one key only one batch commits: the other fails on the
 *    receipt's key (or on its new row's: `entityId`), rolls back whole, and answers with the receipt the first one stored. A request
 *    that stops after its batch committed is answered from its receipt when it is sent again.
 *  - A refusal is never stored, and neither is an answer that changed nothing: a retry works those out again.
 *
 * `writeIdempotency`, mounted for every route, refuses a key on a POST, PATCH or DELETE whose route is not an operation: a receipt
 * stored apart from its change is lost to a crash in between, and the retry makes the change twice. A PUT is an operation where its
 * route is registered as one (a plan row's, roadmap H.9); a key on any other PUT is ignored, and the triage routes ignore keys.
 */
import type { MiddlewareHandler } from "hono";
import { matchedRoutes } from "hono/route";
import { newId, now } from "./db";
import type { AppEnv, Ctx } from "./env";
import { ACTION_AT_HEADER, BodyTooLarge, err, JSON_BODY_MAX_BYTES, keepBody, readAtMost } from "./http";
import { bodyFence } from "./trip-life-guard";
import { log } from "./log";
import { tripData } from "./trip-context";

export const IDEMPOTENCY_HEADER = "x-idempotency-key";
const KEY = /^[A-Za-z0-9_-]{8,64}$/;
/** A key on one of these to a route that is not an operation is refused. */
const CHECKED = new Set(["POST", "PATCH", "DELETE"]);
/** What an operation's route may be (a PUT where its route is registered as one: a plan row's, roadmap H.9). */
const OPERATION_METHODS = new Set(["POST", "PATCH", "DELETE", "PUT"]);
/** Receipts older than this are swept now and then: a queued write is retried within days, not months. */
const KEEP_MS = 60 * 24 * 60 * 60 * 1000;
/** The fingerprint's recipe, hashed with it: a later recipe never matches an earlier one by accident. */
const RECIPE = "op/1";
const RECEIPT_COLS = "user_id,key,method,path,status,body,created_at,req_hash,fingerprint";

interface Operation {
  /** The account the key belongs to: a key counts per account. */
  userId: string;
  key: string;
  method: string;
  /** As routed (`c.req.path`): stored and compared, as receipts before H.6 were. */
  path: string;
  /** SHA-256 of the recipe: method, path, the sorted query, the content type, the action time, the body. */
  fingerprint: string;
  /** SHA-256 of method, path and body: what a receipt from before H.6 holds, and what a Worker rolled back to then compares. */
  legacy: string;
  /** From SHA-256 of account and key: the id of what this operation adds, the same on every retry. */
  idSuffix: string;
  /** Its one batch has been sent: a second would store a change with no receipt. */
  sent?: boolean;
}
type Receipt = { method: string; path: string; status: number; body: string; req_hash: string | null; fingerprint: string | null };

/** The operation of each request that has one, from `operation()` to the route's `commit`. */
const operations = new WeakMap<object, Operation>();
/** The `operation()` handlers, so `writeIdempotency` can tell an operation's route by what was matched. */
const operationHandlers = new WeakSet<object>();

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
function sha256(head: string, body: Uint8Array = new Uint8Array()): Promise<ArrayBuffer> {
  const text = new TextEncoder().encode(head);
  const all = new Uint8Array(text.byteLength + body.byteLength);
  all.set(text);
  all.set(body, text.byteLength);
  return crypto.subtle.digest("SHA-256", all);
}

/**
 * The query parameters sorted by name, each name's values kept in the order sent (Q.13, audit R9). Different parameters in another
 * order are the same request; `?limit=1&limit=2` is not `?limit=2&limit=1`, because a route that reads a scalar (`.get`) takes the first.
 */
export function canonicalQuery(url: string): string {
  const pairs = [...new URL(url).searchParams].map((pair, i) => ({ pair, i }));
  // Equal names keep their sent order (the index makes the stability explicit).
  pairs.sort((a, b) => (a.pair[0] < b.pair[0] ? -1 : a.pair[0] > b.pair[0] ? 1 : a.i - b.i));
  return new URLSearchParams(pairs.map((x) => x.pair)).toString();
}

async function newOperation(c: Ctx, key: string, body: Uint8Array): Promise<Operation> {
  const method = c.req.method;
  const path = c.req.path;
  const type = (c.req.header("content-type") ?? "").split(";", 1)[0].trim().toLowerCase();
  const head = [RECIPE, method, new URL(c.req.url).pathname, canonicalQuery(c.req.url), type, (c.req.header(ACTION_AT_HEADER) ?? "").trim()].join("\n");
  const userId = c.get("userId");
  const [fingerprint, legacy, entity] = await Promise.all([sha256(`${head}\n\n`, body), sha256(`${method} ${path}\n`, body), sha256(`entity\n${userId}\n${key}`)]);
  // The same alphabet and length as newId (worker/db.ts), so an id an operation makes passes every check a random one does.
  const idSuffix = [...new Uint8Array(entity, 0, 8)].map((b) => (b % 36).toString(36)).join("");
  return { userId, key, method, path, fingerprint: hex(fingerprint), legacy: hex(legacy), idSuffix };
}

const readReceipt = (db: D1Database, op: Operation) =>
  db.prepare("SELECT method, path, status, body, req_hash, fingerprint FROM write_receipts WHERE user_id=? AND key=?").bind(op.userId, op.key).first<Receipt>();

/** The answer to a key that has a receipt: the stored answer for the same request, a refusal for another. */
function answerFrom(c: Ctx, op: Operation, seen: Receipt): Response {
  const same =
    seen.method === op.method &&
    seen.path === op.path &&
    // A receipt from before H.6 has only the older hash, or (before 0043) none: compared as it was then.
    (seen.fingerprint !== null ? seen.fingerprint === op.fingerprint : seen.req_hash === null || seen.req_hash === op.legacy);
  if (!same) {
    log.reject("idempotency_conflict");
    return err(c, 409, "This idempotency key was used for another request");
  }
  log.annotate({ replay: true });
  return new Response(seen.body, { status: seen.status, headers: { "content-type": "application/json", "x-idempotent-replay": "1", "cache-control": "no-store" } });
}

/** What an operation route takes: its body's most (the route's own limit) and what a longer one is told. */
export interface OperationLimits {
  maxBytes?: number;
  tooLarge?: string;
}

/**
 * Register a route as an operation: `app.post("/comments", operation(), handler)`. Its handler stores its change with `commit` or
 * `commitIfChanged`, never with a statement of its own, and a row it adds takes `entityId`.
 */
export function operation(limits: OperationLimits = {}): MiddlewareHandler<AppEnv> {
  const max = limits.maxBytes ?? JSON_BODY_MAX_BYTES;
  const tooLarge = limits.tooLarge ?? "JSON body is too large";
  const handler: MiddlewareHandler<AppEnv> = async (c, next) => {
    const key = c.req.header(IDEMPOTENCY_HEADER);
    if (!key || !OPERATION_METHODS.has(c.req.method) || c.req.path.startsWith("/api/triage/")) return next();
    if (!KEY.test(key)) {
      log.reject("bad_idempotency_key");
      return err(c, 400, "Invalid idempotency key");
    }
    // The body, once and never past the limit: a declared length over it is refused before any of it is read.
    const declared = Number(c.req.header("content-length"));
    if (Number.isFinite(declared) && declared > max) return err(c, 413, tooLarge);
    const hasBody = c.req.raw.body !== null;
    let bytes: Uint8Array;
    try {
      bytes = await readAtMost(c.req.raw.body, max);
    } catch (e) {
      if (e instanceof BodyTooLarge) return err(c, 413, tooLarge);
      throw e;
    }
    if (hasBody) keepBody(c, bytes);
    // A body that took long to arrive: is the trip still open? Asked before the receipt is read (Q.17 R-a, worker/trip-life-guard.ts).
    const shut = await bodyFence(c);
    if (shut) return shut;
    const op = await newOperation(c, key, bytes);
    const seen = await readReceipt(tripData(), op);
    if (seen) return answerFrom(c, op, seen);
    operations.set(c, op);
    await next();
  };
  operationHandlers.add(handler);
  return handler;
}

/** Is this handler (an entry of `app.routes`) an operation's? For the test that matches the app's keyed requests to their routes. */
export const isOperationHandler = (handler: unknown): boolean => typeof handler === "function" && operationHandlers.has(handler);

/** Mounted for every route: a key on a POST, PATCH or DELETE whose route is not an operation is refused before the route runs. */
export const writeIdempotency: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.req.header(IDEMPOTENCY_HEADER) || !CHECKED.has(c.req.method) || c.req.path.startsWith("/api/triage/")) return next();
  const matched = matchedRoutes(c);
  if (matched.some((r) => r.method !== "ALL") && !matched.some((r) => operationHandlers.has(r.handler))) {
    log.reject("bad_idempotency_key");
    return err(c, 400, "This request takes no idempotency key");
  }
  return next();
};

/** The id of a row this request adds: made from the account and the key in an operation, so every retry names the same row; else random. */
export function entityId(c: Ctx, prefix: string): string {
  const op = operations.get(c);
  return op ? `${prefix}-${op.idSuffix}` : newId(prefix);
}

function receiptStmt(db: D1Database, op: Operation, status: number, body: string, ifChanged: boolean): D1PreparedStatement {
  const values = [op.userId, op.key, op.method, op.path, status, body, now(), op.legacy, op.fingerprint];
  return ifChanged
    ? db.prepare(`INSERT INTO write_receipts (${RECEIPT_COLS}) SELECT ?,?,?,?,?,?,?,?,? WHERE changes() > 0`).bind(...values)
    : db.prepare(`INSERT INTO write_receipts (${RECEIPT_COLS}) VALUES (?,?,?,?,?,?,?,?,?)`).bind(...values);
}

/** Now and then (about one write in fifty), forget old receipts. */
async function sweep(db: D1Database) {
  if (Math.random() >= 0.02) return;
  try {
    await db.prepare("DELETE FROM write_receipts WHERE created_at < ?").bind(new Date(Date.now() - KEEP_MS).toISOString()).run();
  } catch (e) {
    log.error("db.write_failed", e, { part: "write_receipt" });
  }
}

/** A write's answer: what the route says once its change is stored, and what its receipt replays. */
export interface Answer {
  status: 200 | 201;
  body: unknown;
  headers?: Record<string, string>;
}
/** The change is stored (with its receipt, in an operation): answer with `response`. `results`: the change's statements' own. */
export type Stored = { kind: "stored"; response: Response; results: D1Result[] };
/** A simultaneous request with this key stored its change first: `response` is its answer (or 409, if it was another request). */
export type Replayed = { kind: "replayed"; response: Response };
/** `commitIfChanged` only: the last statement changed nothing, so nothing is stored for this request. The route answers. */
export type Unchanged = { kind: "unchanged"; results: D1Result[] };

export interface CommitOptions {
  /** Undo what was done outside the database for this attempt (a staged file), when its batch did not store it. */
  discard?: () => Promise<void>;
}

/**
 * Store a write: its statements and, in an operation, its receipt (`answer`), in ONE batch. Run after-effects (a notification, the
 * triage mark) only when the result is `stored`; answer with its `response` either way.
 */
export async function commit(c: Ctx, statements: D1PreparedStatement[], answer: Answer, opts: CommitOptions = {}): Promise<Stored | Replayed> {
  return (await store(c, statements, answer, false, opts)) as Stored | Replayed;
}

/**
 * `commit` for a write whose last statement may change nothing (an INSERT OR IGNORE of a row the phone names, which may be there):
 * the receipt is written only when that statement changed a row, and `unchanged` says it did not.
 */
export function commitIfChanged(c: Ctx, statements: D1PreparedStatement[], answer: Answer, opts: CommitOptions = {}): Promise<Stored | Replayed | Unchanged> {
  return store(c, statements, answer, true, opts);
}

async function store(c: Ctx, statements: D1PreparedStatement[], answer: Answer, ifChanged: boolean, opts: CommitOptions): Promise<Stored | Replayed | Unchanged> {
  const db = tripData();
  const op = operations.get(c);
  if (op?.sent) throw new Error("An operation stores its change in one commit, with its receipt (worker/idempotency.ts)");
  if (op) op.sent = true;
  const batch = op ? [...statements, receiptStmt(db, op, answer.status, JSON.stringify(answer.body), ifChanged)] : statements;
  let results: D1Result[];
  try {
    results = batch.length ? await db.batch(batch) : [];
  } catch (e) {
    // A simultaneous request with this key committed first, so this batch failed on its key and stored nothing: its receipt answers.
    const seen = op ? await readReceipt(db, op).catch(() => null) : null;
    await opts.discard?.();
    if (!op || !seen) throw e;
    return { kind: "replayed", response: answerFrom(c, op, seen) };
  }
  if (ifChanged && !((results.at(-1)?.meta.changes ?? 0) > 0)) {
    await opts.discard?.();
    // The row was there already: if a simultaneous request with this key put it there, its receipt is the answer.
    const seen = op ? await readReceipt(db, op) : null;
    if (op && seen) return { kind: "replayed", response: answerFrom(c, op, seen) };
    return { kind: "unchanged", results: results.slice(0, statements.length) };
  }
  if (op) await sweep(db);
  return { kind: "stored", response: c.json(answer.body, answer.status, answer.headers), results: results.slice(0, statements.length) };
}

/**
 * For a write whose one batch is made by code that takes the receipt as a statement (the plan's `putRow` and `deleteRow`,
 * worker/plan/write.ts): `statement` turns SQL that yields the receipt's `status` and `body` (no row: nothing changed, nothing stored)
 * into the receipt's INSERT, which that code adds as the last statement of its batch. Outside an operation `statement` is undefined.
 * `replay()`: after that batch threw, the answer a simultaneous request with this key stored, if it did.
 */
export function receiptFor(c: Ctx): { statement?: (answer: { sql: string; binds: unknown[] }) => D1PreparedStatement; replay: () => Promise<Response | null> } {
  const db = tripData();
  const op = operations.get(c);
  if (!op) return { replay: async () => null };
  return {
    statement: (answer) => {
      if (op.sent) throw new Error("An operation stores its change in one batch, with its receipt (worker/idempotency.ts)");
      op.sent = true;
      return db
        .prepare(`INSERT INTO write_receipts (${RECEIPT_COLS}) SELECT ?,?,?,?,s.status,s.body,?,?,? FROM (${answer.sql}) AS s`)
        .bind(op.userId, op.key, op.method, op.path, now(), op.legacy, op.fingerprint, ...answer.binds);
    },
    replay: async () => {
      const seen = await readReceipt(db, op).catch(() => null);
      return seen ? answerFrom(c, op, seen) : null;
    },
  };
}
