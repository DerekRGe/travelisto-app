/** Request parsing and validation shared by the routes. */
import { z } from "zod";
import { LANGS } from "../src/shared/api";
import type { Ctx } from "./env";
import { bodyFence } from "./trip-life-guard";
import { enterableCurrencyField } from "../src/shared/trip-settings";

export const err = (c: Ctx, status: 400 | 401 | 403 | 404 | 405 | 409 | 413 | 415 | 422 | 429 | 500 | 503, message: string) => c.json({ error: message }, status);

export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD")
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
  }, "date must be a real calendar date");

// Static content owns the target catalogue. Until the build publishes that catalogue to D1, reject
// ambiguous/control-character IDs here and let the client and triage validate existence.
export const targetId = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), "target id contains invalid characters");

export const httpUrl = z
  .string()
  .max(2000)
  .refine((u) => {
    try {
      const p = new URL(u).protocol;
      return p === "http:" || p === "https:";
    } catch {
      return false;
    }
  }, "url must be http(s)");

export const optText = (max: number) => z.string().max(max).optional();

/** What the card actually charged, in another currency than the amount. Both or neither. */
export const chargedFields = {
  charged_amount: z.number().finite().positive().max(10_000_000).optional(),
  charged_currency: enterableCurrencyField.optional(),
};
export const checkCharged = (v: { charged_amount?: number; charged_currency?: string; currency?: string }, ctx: z.RefinementCtx) => {
  if ((v.charged_amount === undefined) !== (v.charged_currency === undefined))
    ctx.addIssue({ code: "custom", path: ["charged_currency"], message: "charged_amount and charged_currency go together" });
  if (v.charged_currency && v.charged_currency === v.currency)
    ctx.addIssue({ code: "custom", path: ["charged_currency"], message: "the charge must be in a different currency" });
};

/** The most a JSON body may weigh (an upload route has its own, larger limit). */
export const JSON_BODY_MAX_BYTES = 3 * 1024 * 1024;

export class BodyTooLarge extends Error {}

/** Bodies an earlier step already read from their request (worker/idempotency.ts reads a keyed write's once, to fingerprint it). */
const readBodies = new WeakMap<Request, Uint8Array>();

/**
 * Hand the route a request that carries `bytes`, the body just read from `c`'s own: a stream is read once, so the route reads these
 * same bytes (`readBody`) instead of a second copy.
 */
export function keepBody(c: Ctx, bytes: Uint8Array) {
  // Made from the address, method and headers, not from the request itself, whose body has been read.
  const req = new Request(c.req.raw.url, { method: c.req.raw.method, headers: c.req.raw.headers, body: bytes });
  readBodies.set(req, bytes);
  c.req.raw = req;
}

/** A request's body, never more than `max` bytes (else BodyTooLarge): the bytes an earlier step read (`keepBody`), or its stream. */
export async function readBody(req: Request, max: number): Promise<Uint8Array> {
  const read = readBodies.get(req);
  if (!read) return readAtMost(req.body, max);
  if (read.byteLength > max) throw new BodyTooLarge();
  return read;
}

/** Read a request stream without ever buffering more than `max` bytes. */
export async function readAtMost(body: ReadableStream<Uint8Array> | null, max: number): Promise<Uint8Array> {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel("body too large");
        throw new BodyTooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** Parse a size-capped JSON body with a zod schema; returns [data] or [undefined, errorResponse]. */
export async function parse<S extends z.ZodType>(c: Ctx, schema: S): Promise<[z.infer<S>, undefined] | [undefined, Response]> {
  const contentType = (c.req.header("content-type") ?? "").split(";", 1)[0].trim().toLowerCase();
  if (contentType !== "application/json") return [undefined, err(c, 415, "Content-Type must be application/json")];
  const declared = Number(c.req.header("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > JSON_BODY_MAX_BYTES) return [undefined, err(c, 413, "JSON body is too large")];
  let json: unknown;
  try {
    const bytes = await readBody(c.req.raw, JSON_BODY_MAX_BYTES);
    json = JSON.parse(new TextDecoder().decode(bytes));
  } catch (e) {
    if (e instanceof BodyTooLarge) return [undefined, err(c, 413, "JSON body is too large")];
    return [undefined, err(c, 400, "Invalid JSON body")];
  }
  // A body that took long to arrive: is the trip still open? (Q.17 R-a, worker/trip-life-guard.ts)
  const shut = await bodyFence(c);
  if (shut) return [undefined, shut];
  const r = schema.safeParse(json);
  if (!r.success) {
    const msg = r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
    return [undefined, err(c, 400, msg)];
  }
  return [r.data, undefined];
}

export const lang = z.enum(LANGS);

// ---------- when the person acted (R5) ----------
/** A queued write made offline carries the phone's action time (src/lib/write-queue.ts). */
export const ACTION_AT_HEADER = "x-action-at";
/** A phone's clock may run this far ahead. */
export const ACTION_SKEW_MS = 2 * 60_000;
/** An action older than this is judged as made now: a queue waits hours offline, not days. */
export const ACTION_MAX_AGE_MS = 48 * 3_600_000;

/**
 * When the person acted: the request's `x-action-at` when it is plausible (not ahead of the server by more than
 * ACTION_SKEW_MS, not older than ACTION_MAX_AGE_MS), else now. `claimed`: the header was used. Time-bound rules
 * (the stop edit window, a proposal's close) judge the action by it, so a change made in time but sent late counts.
 */
export function actionTime(c: Ctx, t = Date.now()): { at: number; claimed: boolean } {
  const raw = c.req.header(ACTION_AT_HEADER);
  const at = raw ? Date.parse(raw) : Number.NaN;
  if (Number.isNaN(at) || at > t + ACTION_SKEW_MS || at < t - ACTION_MAX_AGE_MS) return { at: t, claimed: false };
  return { at: Math.min(at, t), claimed: true };
}
