/** Spend and settle up. */
import { z } from "zod";
import { EXPENSE_CATEGORIES } from "../src/shared/api";
import { lockFx } from "../src/shared/fx";
import { checkShares } from "../src/shared/shares";
import { all, expenseOut, now, type Row } from "./db";
import { recordChange } from "./events";
import type { App, Ctx } from "./env";
import { fxFor } from "./fx";
import { log } from "./log";
import { chargedFields, checkCharged, err, isoDate, optText, parse, targetId } from "./http";
import { enterableCurrencyField } from "../src/shared/trip-settings";
import { resolveMember } from "./people";
import { tripData } from "./trip-context";

// ---------- spend and settle up ----------
const expenseBody = z
  .object({
    kind: z.enum(["expense", "payment"]),
    paid_by: z.string().min(1).max(50),
    amount: z.number().finite().positive("amount must be > 0").max(1_000_000),
    currency: enterableCurrencyField,
    description: z.string().trim().min(1).max(200),
    category: z.enum(EXPENSE_CATEGORIES),
    date: isoDate,
    split: z.array(z.string().min(1).max(50)).min(1).max(10),
    // Unequal split (src/shared/shares.ts): exactly the people in `split`, each a positive amount, adding up to `amount`.
    shares: z.record(z.string().min(1).max(50), z.number().finite().positive().max(1_000_000)).nullish(),
    city: optText(100),
    // The plan item it was for (src/lib/spend-prompts.ts). Format only: an offline spend must still sync after the plan changes.
    item_id: targetId.nullish(),
    ...chargedFields,
  })
  .superRefine(checkCharged)
  .superRefine((d, ctx) => {
    // Whether the shares fit the split is checked by `peopleOf`, once everyone is an account id: two names for one person are one person.
    if (d.kind === "payment" && d.shares) ctx.addIssue({ code: "custom", path: ["shares"], message: "a payment has no shares" });
  });

/**
 * The people a spend names, as account ids: each a traveler of this trip, given as an id or (an app build from before ids, or a
 * request queued offline by one) a display name, in any case and with stray spaces. Order of work (audit A11): every identity
 * (payer, split, share keys) becomes an account id first; the same person named twice (an id and a name, or two spellings of a
 * name) is refused, never merged; only then do the shares have to fit the split and the amount. `error` is a sentence for a 400.
 */
type SpendPeople = { paidId: string; splitIds: string[]; sharesById: Record<string, number> | null };
function peopleOf(d: { amount: number; paid_by: string; split: string[]; shares?: Record<string, number> | null }, what = "paid_by and split"): SpendPeople | { error: string } {
  const opts = { travelersOnly: true };
  const paidId = resolveMember(d.paid_by, opts);
  const splitIds: string[] = [];
  for (const n of d.split) {
    const id = resolveMember(n, opts);
    if (!id) return { error: `${what} must be travelers` };
    if (splitIds.includes(id)) return { error: "split names the same person twice" };
    splitIds.push(id);
  }
  if (!paidId) return { error: `${what} must be travelers` };
  let sharesById: Record<string, number> | null = null;
  if (d.shares) {
    sharesById = {};
    for (const [n, v] of Object.entries(d.shares)) {
      const id = resolveMember(n, opts);
      if (!id) return { error: `${what} must be travelers` };
      if (id in sharesById) return { error: "shares names the same person twice" };
      sharesById[id] = v;
    }
    const bad = checkShares(d.amount, splitIds, sharesById);
    if (bad) return { error: bad };
  }
  return { paidId, splitIds, sharesById };
}

/** The stored shares of a row, when exactly these people are still in it (an older client's edit that doesn't know about shares). */
function jsonKeep(row: Row, split: string[]): string | null {
  if (typeof row.shares_by_id !== "string" || !row.shares_by_id) return null;
  try {
    const names = Object.keys(JSON.parse(row.shares_by_id));
    return names.length === split.length && names.every((n) => split.includes(n)) ? row.shares_by_id : null;
  } catch {
    return null;
  }
}

type Receipt = { expense_id: string; method: string; payload_hash: string };
const revisionHeader = "x-expense-revision";
const baseHeader = "x-expense-base-version";

/** Which version of the row the client's edit started from. Undefined: an older cached client that doesn't say. */
function baseFor(c: Ctx): number | undefined | Response {
  const v = c.req.header(baseHeader);
  if (v === undefined) return undefined;
  return /^\d{1,9}$/.test(v) ? Number(v) : err(c, 400, "Invalid base version");
}

/** 409 with what's there now: the row, or that it was deleted. The client keeps its edit and asks what to do. */
function conflict(c: Ctx, current: Row | null) {
  return current
    ? c.json({ error: "This spend was changed on another device", code: "expense_conflict", row: expenseOut(current) }, 409)
    : c.json({ error: "This spend was deleted on another device", code: "expense_deleted", deleted: true }, 409);
}

function revisionFor(c: Ctx): string | null | Response {
  const rev = c.req.header(revisionHeader);
  if (rev === undefined) return null; // Older clients keep their existing behavior.
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(rev)) return err(c, 400, "Invalid expense revision");
  return rev;
}

async function payloadHash(method: "PUT" | "DELETE", id: string, body?: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify({ method, id, body }));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The receipt, written only if `onlyIf` still holds: a write that lost a version race leaves no receipt. */
const receiptStmt = (c: Ctx, revision: string, id: string, method: string, hash: string, onlyIf: string, binds: unknown[]) =>
  tripData().prepare(`INSERT INTO expense_receipts (user_id,revision,expense_id,method,payload_hash,created_at,added_by_id) SELECT ?,?,?,?,?,?,? WHERE ${onlyIf}`)
    .bind(c.get("userId"), revision, id, method, hash, now(), c.get("userId"), ...binds);

/** A repeated key returns the current row or a safe no-op, without applying the old mutation again. */
async function replay(c: Ctx, revision: string, id: string, method: "PUT" | "DELETE", hash: string, alsoHash?: string): Promise<Response | null> {
  const receipt = await tripData().prepare("SELECT expense_id,method,payload_hash FROM expense_receipts WHERE user_id=? AND revision=?")
    .bind(c.get("userId"), revision).first<Receipt>();
  if (!receipt) return null;
  if (receipt.expense_id !== id || receipt.method !== method || receipt.payload_hash !== hash && receipt.payload_hash !== alsoHash) return err(c, 409, "Expense revision was used for a different request");
  const row = await tripData().prepare("SELECT * FROM expenses WHERE id=?").bind(id).first<Row>();
  if (method === "DELETE") return c.json({ ok: true, replayed: true, row: row ? expenseOut(row) : null });
  return row ? c.json(expenseOut(row)) : conflict(c, null);
}

/**
 * Whether a write based on `base` is allowed against what's stored. A current client's base must match.
 * An older client (no base) may only create a row that never existed, or change one still at version 1.
 */
async function versionCheck(c: Ctx, id: string, base: number | undefined): Promise<{ row: Row | null; tomb: boolean; ok: boolean }> {
  const [row, tomb] = await Promise.all([
    tripData().prepare("SELECT * FROM expenses WHERE id=?").bind(id).first<Row>(),
    tripData().prepare("SELECT id FROM expense_tombstones WHERE id=?").bind(id).first(),
  ]);
  const version = row ? Number(row.version) : 0;
  const ok = base === undefined ? (!row && !tomb) || version === 1 : !tomb && version === base && (!!row || base === 0);
  return { row, tomb: !!tomb, ok };
}


// ---------- triage: spends imported for a traveler (e.g. a bank or card export) ----------
/** Who the import is recorded as (shown as "added by"), so that traveler can still edit or delete it in the app. */
const triageExpenseBody = z.object({ expense: expenseBody, created_by: z.string().min(1).max(50) }).strict();

function registerTriageExpenseRoutes(app: App) {
  // Every spend, oldest first: lets an import check for duplicates before adding anything.
  app.get("/triage/expenses", async (c) => {
    const rows = await all<Row>(tripData(), "SELECT * FROM expenses ORDER BY date ASC, created_at ASC");
    return c.json({ expenses: rows.map(expenseOut) });
  });

  // Insert-only and idempotent by id: a retried import returns the stored row unchanged, and a spend
  // deleted in the app is never brought back. Edits stay in the app, where versions are checked.
  app.put("/triage/expenses/:id", async (c) => {
    const id = c.req.param("id");
    if (!/^ex-[a-z0-9]{6,24}$/.test(id)) return err(c, 400, "Invalid expense id");
    const [body, bad] = await parse(c, triageExpenseBody);
    if (bad) return bad;
    const d = body.expense;
    const who = peopleOf(d, "paid_by, created_by and split");
    if ("error" in who) return err(c, 400, who.error);
    const creatorId = resolveMember(body.created_by, { travelersOnly: true });
    if (!creatorId) return err(c, 400, "paid_by, created_by and split must be travelers");
    const { paidId, splitIds: split, sharesById } = who;
    if (d.kind === "payment" && (split.length !== 1 || split[0] === paidId)) return err(c, 400, "A payment goes to one other person");
    const db = tripData();
    const [existing, tomb] = await Promise.all([
      db.prepare("SELECT * FROM expenses WHERE id=?").bind(id).first<Row>(),
      db.prepare("SELECT id FROM expense_tombstones WHERE id=?").bind(id).first(),
    ]);
    if (tomb) return c.json({ error: "This spend was deleted in the app", code: "expense_deleted", deleted: true }, 409);
    if (existing) return c.json(expenseOut(existing));
    const { fx, local } = lockFx(await fxFor(c.env, d.date), d.amount, d.currency, d);
    const item = d.kind === "expense" ? (d.item_id ?? null) : null;
    const res = await db
      .prepare(
        `INSERT INTO expenses (id,kind,paid_by_id,amount,currency,description,category,date,split_ids,city,created_by_id,created_at,fx,amount_local,charged_amount,charged_currency,item_id,shares_by_id,version)
         SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1 WHERE NOT EXISTS (SELECT 1 FROM expenses WHERE id=?) AND NOT EXISTS (SELECT 1 FROM expense_tombstones WHERE id=?)`,
      )
      .bind(id, d.kind, paidId, d.amount, d.currency, d.description, d.category, d.date, JSON.stringify(split), d.city ?? null, creatorId, now(),
        fx ? JSON.stringify(fx) : null, local, d.charged_amount ?? null, d.charged_currency ?? null, item, d.kind === "expense" && sharesById ? JSON.stringify(sharesById) : null, id, id)
      .run();
    const row = await db.prepare("SELECT * FROM expenses WHERE id=?").bind(id).first<Row>();
    if (!row) return c.json({ error: "This spend was deleted in the app", code: "expense_deleted", deleted: true }, 409);
    return c.json(expenseOut(row), res.meta.changes > 0 ? 201 : 200);
  });
}

export function registerExpenseRoutes(app: App) {
  registerTriageExpenseRoutes(app);
  // PUT so a phone that saved a spend offline can retry safely: the client picks the id.
  app.put("/expenses/:id", async (c) => {
    const id = c.req.param("id");
    if (!/^ex-[a-z0-9]{6,24}$/.test(id)) return err(c, 400, "Invalid expense id");
    const revision = revisionFor(c);
    if (revision instanceof Response) return revision;
    const [d, bad] = await parse(c, expenseBody);
    if (bad) return bad;
    const who = peopleOf(d);
    if ("error" in who) return err(c, 400, who.error);
    const { paidId, splitIds: split, sharesById } = who;
    if (d.kind === "payment" && (split.length !== 1 || split[0] === paidId)) return err(c, 400, "A payment goes to one other person");
    const base = baseFor(c);
    if (base instanceof Response) return base;
    // The hash is over the canonical form (account ids), so a retry means the same however the people were spelled. A receipt written before
    // this (a hash of the body as sent) still matches a retry of that same body: `replay` takes both.
    const canon = { ...d, paid_by: paidId, split, shares: d.shares === undefined ? undefined : sharesById };
    const hash = revision ? await payloadHash("PUT", id, canon) : "";
    const legacy = revision ? await payloadHash("PUT", id, d) : "";
    if (revision) {
      const repeated = await replay(c, revision, id, "PUT", hash, legacy);
      if (repeated) return repeated;
    }
    // An app from before uneven shares works out balances as even splits, so its "Mark as paid" amount is wrong
    // whenever a spend has shares: refuse it and tell it to reload (R10c).
    if (d.kind === "payment" && !(c.req.header("x-app-caps") ?? "").split(/[\s,]+/).includes("shares")) {
      const uneven = await tripData().prepare("SELECT 1 AS x FROM expenses WHERE shares_by_id IS NOT NULL LIMIT 1").first();
      if (uneven) {
        log.reject("app_outdated");
        return c.json({ error: "This copy of the app is out of date. Reload it, then mark it paid again.", code: "app_outdated" }, 426);
      }
    }
    const userId = c.get("userId");
    const check = await versionCheck(c, id, base);
    const existing = check.row;
    if (existing && existing.created_by_id !== userId && existing.paid_by_id !== userId) return err(c, 403, "Only the person who added it or paid can change it");
    if (!check.ok) return conflict(c, check.tomb ? null : existing);
    // Lock the rate of the day it was paid. Re-locking on edit is stable: a past day's rates don't change.
    const { fx, local } = lockFx(await fxFor(c.env, d.date), d.amount, d.currency, d);
    // Applies only if the row is still as checked: a racing write leaves it (and the receipt) untouched.
    const version = existing ? Number(existing.version) : 0;
    // A settle-up payment is never for a plan item. Left out (an older client's edit): keep the link it had.
    const item = d.kind !== "expense" ? null : d.item_id === undefined ? ((existing?.item_id as string | null | undefined) ?? null) : d.item_id;
    // Shares left out (an older client): keep them while the same people are still in it, else equal again.
    const sameWho = (existing && !d.shares ? jsonKeep(existing, split) : null);
    const shares = d.kind !== "expense" ? null : d.shares === undefined ? sameWho : sharesById ? JSON.stringify(sharesById) : null;
    const matches = existing ? "EXISTS (SELECT 1 FROM expenses WHERE id=? AND version=?)" : "NOT EXISTS (SELECT 1 FROM expenses WHERE id=?) AND NOT EXISTS (SELECT 1 FROM expense_tombstones WHERE id=?)";
    const binds = existing ? [id, version] : [id, id];
    const mutation = existing
      ? tripData().prepare(
          `UPDATE expenses SET kind=?, paid_by_id=?, amount=?, currency=?, description=?, category=?, date=?, split_ids=?, city=?, fx=?, amount_local=?, charged_amount=?, charged_currency=?, item_id=?, shares_by_id=?, version=version+1
           WHERE id=? AND version=?`,
        ).bind(d.kind, paidId, d.amount, d.currency, d.description, d.category, d.date, JSON.stringify(split), d.city ?? null, fx ? JSON.stringify(fx) : null, local, d.charged_amount ?? null, d.charged_currency ?? null, item, shares, id, version)
      : tripData().prepare(
          `INSERT INTO expenses (id,kind,paid_by_id,amount,currency,description,category,date,split_ids,city,created_by_id,created_at,fx,amount_local,charged_amount,charged_currency,item_id,shares_by_id,version)
           SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1 WHERE ${matches}`,
        ).bind(id, d.kind, paidId, d.amount, d.currency, d.description, d.category, d.date, JSON.stringify(split), d.city ?? null, userId, now(),
          fx ? JSON.stringify(fx) : null, local, d.charged_amount ?? null, d.charged_currency ?? null, item, shares, ...binds);
    let applied: boolean;
    if (revision) {
      try {
        const [written] = await tripData().batch([receiptStmt(c, revision, id, "PUT", hash, matches, binds), mutation]);
        applied = written.meta.changes > 0;
      } catch (e) {
        // Concurrent requests with the same revision race on the unique receipt. The losing
        // transaction rolls back; inspect the committed receipt before deciding it was a DB fault.
        const repeated = await replay(c, revision, id, "PUT", hash, legacy);
        if (repeated) return repeated;
        throw e;
      }
    } else applied = (await mutation.run()).meta.changes > 0;
    if (!applied) {
      if (revision) {
        const repeated = await replay(c, revision, id, "PUT", hash, legacy);
        if (repeated) return repeated;
      }
      const [latest, tomb] = await Promise.all([
        tripData().prepare("SELECT * FROM expenses WHERE id=?").bind(id).first<Row>(),
        tripData().prepare("SELECT id FROM expense_tombstones WHERE id=?").bind(id).first(),
      ]);
      return conflict(c, tomb ? null : latest);
    }
    const row = await tripData().prepare("SELECT * FROM expenses WHERE id=?").bind(id).first<Row>();
    return c.json(expenseOut(row!));
  });

  app.delete("/expenses/:id", async (c) => {
    const id = c.req.param("id");
    const revision = revisionFor(c);
    if (revision instanceof Response) return revision;
    if (revision && !/^ex-[a-z0-9]{6,24}$/.test(id)) return err(c, 400, "Invalid expense id");
    const hash = revision ? await payloadHash("DELETE", id) : "";
    if (revision) {
      const repeated = await replay(c, revision, id, "DELETE", hash);
      if (repeated) return repeated;
    }
    const base = baseFor(c);
    if (base instanceof Response) return base;
    const { row, tomb, ok } = await versionCheck(c, id, base);
    const userId = c.get("userId");
    if (row && row.created_by_id !== userId && row.paid_by_id !== userId) return err(c, 403, "Only the person who added it or paid can delete it");
    if (!row && !tomb) {
      // Nothing to delete and it never existed here (an unsynced create, or an older client's repeat).
      if (base !== undefined && base !== 0) return conflict(c, null);
      if (!revision) return err(c, 404, "Not found");
      try {
        await receiptStmt(c, revision, id, "DELETE", hash, "1", []).run();
      } catch (e) {
        const repeated = await replay(c, revision, id, "DELETE", hash);
        if (repeated) return repeated;
        throw e;
      }
      return c.json({ ok: true });
    }
    if (!ok || !row) return conflict(c, tomb ? null : row);
    const version = Number(row.version);
    const matches = "EXISTS (SELECT 1 FROM expenses WHERE id=? AND version=?)";
    const binds = [id, version];
    const db = tripData();
    const writes = [
      // In order, each still checked against the row before it's deleted: the receipt, the tombstone, then the row.
      ...(revision ? [receiptStmt(c, revision, id, "DELETE", hash, matches, binds)] : []),
      db.prepare(`INSERT OR REPLACE INTO expense_tombstones (id,version,deleted_by_id,deleted_at) SELECT ?,?,?,? WHERE ${matches}`).bind(id, version, userId, now(), ...binds),
      db.prepare("DELETE FROM expenses WHERE id=? AND version=?").bind(...binds),
    ];
    let applied: boolean;
    try {
      const results = await db.batch(writes);
      applied = (results.at(-1)?.meta.changes ?? 0) > 0;
    } catch (e) {
      if (revision) {
        const repeated = await replay(c, revision, id, "DELETE", hash);
        if (repeated) return repeated;
      }
      throw e;
    }
    if (!applied) {
      if (revision) {
        const repeated = await replay(c, revision, id, "DELETE", hash);
        if (repeated) return repeated;
      }
      const latest = await db.prepare("SELECT * FROM expenses WHERE id=?").bind(id).first<Row>();
      return conflict(c, latest);
    }
    await recordChange(c, "expense", id, "delete", row);
    return c.json({ ok: true });
  });
}
