/**
 * Storing one plan write (roadmap 3.2): a row put, a row deleted, an order set, or the whole draft replaced. What a row may hold is
 * `collections.ts`; this file is the database half. Rules every write here keeps:
 *
 *  - the change and its line in `plan_changes` (the row before and after, `version` NULL until a publish stamps it) are ONE `db.batch`,
 *    so the log cannot disagree with the tables;
 *  - a write that changes nothing writes nothing (no row, no log line, `updated_at` stays);
 *  - a row is changed only if it is still the row the writer read, so two people who edit one row cannot silently overwrite each other: the
 *    second gets the current row back (409). The row's `revision` (migration 0074, roadmap H.8) is the token: a number from one counter for
 *    the whole trip that every write of a row's content moves on, so it only goes up, even for a row deleted and added again or a draft
 *    replaced whole. A writer may send the revision it read (`base_revision`), the `updated_at` it read (`base`, what clients sent before
 *    revisions), or both: each one sent must match. `updated_at` also only goes up for a row: a write in the same millisecond as the one
 *    before it is stamped one millisecond later, so a `base` stamp is never shared by two contents of a row either.
 *  - a change of order alone moves neither the revision nor the stamp: it is not a change of the row;
 *  - in an operation (roadmap H.6, docs/development/architecture.md §6), `putRow` and `deleteRow` add the request's receipt as the LAST statement of
 *    their one batch. Its answer is SQL built here beside the batch, from what that batch wrote, so it is the answer the route gives
 *    (`answerJson`), byte for byte, and no receipt is written when the batch changed nothing.
 */
import type { PlanSource } from "../../src/shared/plan/source";
import { metaStmt } from "../db";
import { type Coll, type Input, type IsMember, type Json, isTracked, pages, statusOf, type View, type WriteContext } from "./collections";
import { keepStopKeys, nextRevision, REVISION, writePlanSource } from "./store";

export interface Stored {
  view: View;
  updated_at: string;
  /** Goes up with every write of the row's content (0 for a row last written before revisions were kept). */
  revision: number;
}

/** What a row is, as the routes show it: the stored record with its time and revision. */
export const shown = (s: Stored | null) => (s ? { ...s.view, updated_at: s.updated_at, revision: s.revision } : null);

/** The stamp a write of a row stored at `previous` gets: `now`, or one millisecond after `previous` when `now` is not later (same millisecond, or a clock behind). */
export function nextStamp(previous: string | null, now: string): string {
  if (previous === null || now > previous) return now;
  const t = Date.parse(previous);
  return Number.isFinite(t) ? new Date(t + 1).toISOString() : now;
}

/** A JSON text that is the same for the same record whatever order its keys were written in. */
function canonical(v: unknown): string {
  const sort = (x: unknown): unknown =>
    Array.isArray(x) ? x.map(sort) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x as Json).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, y]) => [k, sort(y)])) : x;
  return JSON.stringify(sort(v));
}
/** Two rows hold the same plan when their content is the same: the day a page was last changed is a consequence of a change, not part of it. */
const sameContent = (a: View, b: View) => canonical({ ...a, updated: undefined }) === canonical({ ...b, updated: undefined });

const where = (coll: Coll) => coll.keys.map((k) => `${k}=?`).join(" AND ");

function viewOf(row: Record<string, unknown>): View {
  return {
    ...(typeof row.kind === "string" ? { kind: row.kind } : {}),
    ...(typeof row.data === "string" ? { data: JSON.parse(row.data) as Json } : {}),
    ...(typeof row.body === "string" ? { body: row.body } : {}),
    ...(typeof row.updated === "string" ? { updated: row.updated } : {}),
    ...(typeof row.name === "string" ? { name: row.name } : {}),
  };
}

export async function readRow(db: D1Database, coll: Coll, keys: string[]): Promise<Stored | null> {
  const row = await db.prepare(`SELECT * FROM ${coll.table} WHERE ${where(coll)}`).bind(...keys).first<Record<string, unknown>>();
  return row ? { view: viewOf(row), updated_at: String(row.updated_at), revision: Number(row.revision ?? 0) } : null;
}

const column = (name: Coll["columns"][number], view: View): string | null =>
  name === "kind" ? (view.kind ?? null) : name === "status" ? statusOf(view.data) : name === "body" ? (view.body ?? "") : name === "updated" ? (view.updated ?? null) : (view.name ?? null);

/** The change log's line. `WHERE changes() > 0`: it is written only when the statement before it changed a row. */
function logStatement(db: D1Database, coll: Coll, rowId: string | null, action: "add" | "change" | "remove", before: View | null, after: View | null, by: string, now: string, run: string | null, quickAdd = false) {
  return db
    .prepare(
      `INSERT INTO plan_changes (at, by_id, tbl, row_id, action, before, after, version, triage_run, quick_add) SELECT ?, ?, ?, ${rowId === null ? "CAST(last_insert_rowid() AS TEXT)" : "?"}, ?, ?, ?, NULL, ?, ? WHERE changes() > 0`,
    )
    .bind(now, by, coll.table, ...(rowId === null ? [] : [rowId]), action, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, run, Number(quickAdd));
}

/**
 * The statements that add one checked row: take the next revision, insert the row with it, and write its line in the change log (only
 * if the row was written). `putRow` runs them as its batch; a caller that adds several rows with facts of its own (worker/discovery.ts)
 * puts them in ONE batch, so the rows and those facts are stored together or not at all. `view` is what `coll.check` returned.
 */
export function addStatements(db: D1Database, coll: Coll, keys: string[] | null, view: View, by: string, stamp: string, now: string, run: string | null, quickAdd = false): D1PreparedStatement[] {
  const cols = coll.columns;
  const hasData = view.data !== undefined;
  const names = [...(keys ? coll.keys : []), ...cols, ...(hasData ? ["data"] : []), "updated_at", "updated_by_id"];
  const values: string[] = names.map(() => "?");
  const binds: unknown[] = [...(keys ?? []), ...cols.map((c) => column(c, view)), ...(hasData ? [JSON.stringify(view.data)] : []), stamp, by];
  names.push("revision");
  values.push(REVISION);
  if (coll.ordered) {
    const scope = coll.ordered.scope === "kind";
    names.push("position");
    values.push(`(SELECT COALESCE(MAX(position) + 1, 0) FROM ${coll.table}${scope ? " WHERE kind=?" : ""})`);
    if (scope) binds.push(view.kind);
  }
  return [
    nextRevision(db),
    db.prepare(`INSERT INTO ${coll.table} (${names.join(", ")}) VALUES (${values.join(", ")})`).bind(...binds),
    logStatement(db, coll, keys ? keys.join("/") : null, "add", null, view, by, now, run, quickAdd),
  ];
}

/** The statements that change one stored row to `view`: the next revision, the row fenced by the revision and stamp it was read at, and its log line. */
function updateStatements(db: D1Database, coll: Coll, keys: string[], existing: Stored, view: View, by: string, stamp: string, now: string, run: string | null): D1PreparedStatement[] {
  const set = coll.columns.filter((c) => !coll.fixed?.includes(c));
  const hasData = view.data !== undefined;
  return [
    nextRevision(db),
    db
      .prepare(
        `UPDATE ${coll.table} SET ${[...set.map((c) => `${c}=?`), ...(hasData ? ["data=?"] : []), "updated_at=?", "updated_by_id=?", `revision=${REVISION}`].join(", ")} WHERE ${where(coll)} AND revision=? AND updated_at=?`,
      )
      .bind(...set.map((c) => column(c, view)), ...(hasData ? [JSON.stringify(view.data)] : []), stamp, by, ...keys, existing.revision, existing.updated_at),
    logStatement(db, coll, keys.join("/"), "change", existing.view, view, by, now, run),
  ];
}

/**
 * The statements that change one stored row (`existing`, as `readRow` read it) to `input`, checked as `putRow` checks it, for a caller
 * that changes several rows and facts of its own in ONE batch (the Worker's timer, worker/timer-plan.ts). No statements when the content
 * is the same. A row changed since it was read is left as it is (its UPDATE matches nothing), so a caller that needs all or nothing fences
 * the whole batch on the draft's generation (`fenced`, `DRAFT_GENERATION`: store.ts).
 */
export function changeStatements(
  db: D1Database,
  coll: Coll,
  keys: string[],
  existing: Stored,
  input: Input,
  by: string,
  now: string,
  isMember?: IsMember,
  { run = null, photoRule }: { run?: string | null; photoRule?: WriteContext["photoRule"] } = {},
): { ok: true; statements: D1PreparedStatement[] } | { ok: false; problems: string[] } {
  const checked = coll.check(keys, input, existing.view, isMember, photoRule ? { by, photoRule } : undefined);
  if (!checked.ok) return { ok: false, problems: checked.problems };
  const view = checked.view;
  if (sameContent(existing.view, view)) return { ok: true, statements: [] };
  if (coll === pages && !view.updated) view.updated = now.slice(0, 10);
  return { ok: true, statements: updateStatements(db, coll, keys, existing, view, by, nextStamp(existing.updated_at, now), now, run) };
}

export type PutResult =
  | { status: 200 | 201; changed: boolean; updated_at: string; revision: number; id?: string }
  | { status: 400; problems: string[] }
  | { status: 409; error: string; current: ReturnType<typeof shown> };

/** SQL that yields a receipt's `status` and `body`: one row when the statement before it changed a row, none when it did not. */
export interface ReceiptAnswer {
  sql: string;
  binds: unknown[];
}
/** Makes the receipt's INSERT for an answer (`receiptFor` in worker/idempotency.ts); omitted outside an operation. */
export type ReceiptStatement = (answer: ReceiptAnswer) => D1PreparedStatement;

/** The body a stored put answers with: the route sends exactly this (worker/plan/routes.ts), and a receipt stores the same in SQL. */
export const answerJson = (r: { id?: string; changed: boolean; updated_at: string; revision: number }) => ({ ...(r.id ? { id: r.id } : {}), changed: r.changed, updated_at: r.updated_at, revision: r.revision });
/** A delete's answer. */
export const REMOVED_ANSWER = { removed: true } as const;

const isUnique = (e: unknown) => /UNIQUE|PRIMARY KEY|constraint/i.test(e instanceof Error ? e.message : String(e));

/**
 * Adds or changes one row. `keys`: the row's key (null: a new budget row, whose key the database makes). `base`: the `updated_at` the
 * writer last saw; `baseRevision`: the revision it last saw (either omitted: no check beyond the one every write makes).
 */
export async function putRow(
  db: D1Database,
  coll: Coll,
  keys: string[] | null,
  input: Input,
  base: string | undefined,
  by: string,
  now: string,
  isMember?: IsMember,
  baseRevision?: number,
  receipt?: ReceiptStatement,
  { quickAdd = false, absent = false, run = null, photoRule }: { quickAdd?: boolean; absent?: boolean; run?: string | null; photoRule?: WriteContext["photoRule"] } = {},
): Promise<PutResult> {
  const existing = keys ? await readRow(db, coll, keys) : null;
  if (quickAdd && existing) return { status: 409, error: "This item id is already in use", current: shown(existing) };
  if (absent && existing) return { status: 409, error: "This row was added since you read the draft", current: shown(existing) };
  if (base !== undefined && (existing?.updated_at ?? null) !== base) return { status: 409, error: "This row changed since you read it", current: shown(existing) };
  if (baseRevision !== undefined && (existing?.revision ?? null) !== baseRevision) return { status: 409, error: "This row changed since you read it", current: shown(existing) };

  const checked = coll.check(keys ?? [], input, existing?.view ?? null, isMember, photoRule ? { by, photoRule } : undefined);
  if (!checked.ok) return { status: 400, problems: checked.problems };
  const view = checked.view;
  if (existing && sameContent(existing.view, view)) return { status: 200, changed: false, updated_at: existing.updated_at, revision: existing.revision };
  const stamp = nextStamp(existing?.updated_at ?? null, now);
  // A page records the day it changed, unless the writer says which day.
  if (coll === pages && !view.updated) view.updated = now.slice(0, 10);

  // The batch: take the next revision, write the row with it (fenced by the revision AND the stamp it was read at: a Worker from before
  // revisions moves only the stamp), its log line (written only if the row was), and read the revision back.
  const statements = existing && keys ? updateStatements(db, coll, keys, existing, view, by, stamp, now, run) : addStatements(db, coll, keys, view, by, stamp, now, run, quickAdd);
  statements.push(db.prepare(`SELECT ${REVISION} AS revision`));
  // The receipt: after the log line, whose insert changed a row only if the row's write did (a SELECT leaves changes() as it was). A new
  // budget row's id is the database's: the log line just inserted holds it. Keys in `answerJson`'s order.
  if (receipt)
    statements.push(
      receipt({
        sql: `SELECT ${existing ? 200 : 201} AS status, json_object(${keys ? "" : "'id', (SELECT row_id FROM plan_changes WHERE id = last_insert_rowid()), "}'changed', json('true'), 'updated_at', ?, 'revision', ${REVISION}) AS body WHERE changes() > 0`,
        binds: [stamp],
      }),
    );
  // Quick Add is create-only, so a collision rolls back the row, its receipt and the triage wake together.
  if (quickAdd) statements.push(metaStmt(db, "triage_dirty_at", now));

  let results: D1Result[];
  try {
    results = await db.batch(statements);
  } catch (e) {
    // Two writers added the same id at once: the batch is all or nothing, so nothing of this one was stored.
    if (!existing && keys && isUnique(e)) return { status: 409, error: "This row was added by someone else a moment ago", current: shown(await readRow(db, coll, keys)) };
    throw e;
  }
  const written = results[1];
  if (existing && keys && (written.meta.changes ?? 0) === 0) return { status: 409, error: "This row changed while you were saving it", current: shown(await readRow(db, coll, keys)) };
  const id = keys ? undefined : String(written.meta.last_row_id);
  const revision = Number((results[3].results?.[0] as { revision: number } | undefined)?.revision);
  return { status: existing ? 200 : 201, changed: true, updated_at: stamp, revision, ...(id ? { id } : {}) };
}

export type DeleteResult = { status: 200; removed: true } | { status: 404 } | { status: 405 | 409; error: string };

/** Deletes a row that has no status. Never a decided-against option: the route refuses those before it gets here. */
export async function deleteRow(db: D1Database, coll: Coll, keys: string[], by: string, now: string, receipt?: ReceiptStatement, run: string | null = null): Promise<DeleteResult> {
  const existing = await readRow(db, coll, keys);
  if (!existing) return { status: 404 };
  if (isTracked(coll, existing.view)) return { status: 405, error: "A decided-against option is never deleted: write it with status rejected and a reason" };
  const statements = [db.prepare(`DELETE FROM ${coll.table} WHERE ${where(coll)} AND revision=? AND updated_at=?`).bind(...keys, existing.revision, existing.updated_at), logStatement(db, coll, keys.join("/"), "remove", existing.view, null, by, now, run)];
  // The receipt, only when the log line (so the delete) was written.
  if (receipt) statements.push(receipt({ sql: "SELECT 200 AS status, ? AS body WHERE changes() > 0", binds: [JSON.stringify(REMOVED_ANSWER)] }));
  const results = await db.batch(statements);
  if ((results[0].meta.changes ?? 0) === 0) return { status: 409, error: "This row changed while you were deleting it" };
  return { status: 200, removed: true };
}

export type OrderResult = { status: 200; changed: boolean } | { status: 400; problems: string[] };

/** Sets the order of a whole collection (or of one item kind): `ids` must be exactly the ids it holds now, in the new order. */
export async function setOrder(db: D1Database, coll: Coll, kind: string | null, ids: string[], by: string, now: string, run: string | null = null): Promise<OrderResult> {
  const scoped = kind !== null;
  // A row's id here is its key as the routes write it: one column, or an alias's item and alias joined by "/". `parts` keeps each id's own column values for the update.
  const columns = coll.keys.join(", ");
  const rows = (await db.prepare(`SELECT ${columns} FROM ${coll.table}${scoped ? " WHERE kind=?" : ""} ORDER BY position, ${columns}`).bind(...(scoped ? [kind] : [])).all<Record<string, string | number>>()).results ?? [];
  const parts = new Map(rows.map((r) => [coll.keys.map((k) => String(r[k])).join("/"), coll.keys.map((k) => r[k])]));
  const current = [...parts.keys()];
  const have = new Set(current);
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) problems.push(`${id}: listed twice`);
    seen.add(id);
    if (!have.has(id)) problems.push(`${id}: not in ${coll.name}${scoped ? ` (${kind})` : ""}`);
  }
  for (const id of current) if (!seen.has(id)) problems.push(`${id}: missing from the list (send every id, in the order you want)`);
  if (problems.length) return { status: 400, problems };
  if (canonical(ids) === canonical(current)) return { status: 200, changed: false };
  const update = db.prepare(`UPDATE ${coll.table} SET position=? WHERE ${where(coll)}${scoped ? " AND kind=?" : ""}`);
  await db.batch([
    ...ids.map((id, i) => update.bind(i, ...(parts.get(id) as (string | number)[]), ...(scoped ? [kind] : []))),
    db
      .prepare("INSERT INTO plan_changes (at, by_id, tbl, row_id, action, before, after, version, triage_run) VALUES (?, ?, ?, ?, 'change', ?, ?, NULL, ?)")
      .bind(now, by, coll.table, `order${scoped ? `:${kind}` : ""}`, JSON.stringify(current), JSON.stringify(ids), run),
  ]);
  return { status: 200, changed: true };
}

/** How many rows each part of a plan holds: the draft's change log keeps this for a whole replacement, not the rows. */
export function planCounts(source: PlanSource): Record<string, number> {
  return {
    items: Object.values(source.items).reduce((n, t) => n + t.rows.length, 0),
    prepTasks: source.prepTasks.rows.length,
    prepTips: source.prepTips.rows.length,
    images: source.images.rows.length,
    budget: source.budget.rows.length,
    aliases: source.aliases.rows.length,
    retiredFacts: source.retiredFacts.rows.length,
    days: source.days.length,
    changesets: source.changesets.length,
    pages: source.pages.length,
    notes: source.notes.length,
  };
}

const COUNTED = ["plan_items", "plan_prep_tasks", "plan_prep_tips", "plan_images", "plan_budget_rows", "plan_aliases", "plan_retired_facts", "plan_days", "plan_changesets", "plan_pages", "plan_notes"] as const;
const COUNT_NAMES = ["items", "prepTasks", "prepTips", "images", "budget", "aliases", "retiredFacts", "days", "changesets", "pages", "notes"] as const;

/** The same counts, from the tables. */
async function storedCounts(db: D1Database): Promise<Record<string, number>> {
  const results = await db.batch(COUNTED.map((t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`)));
  return Object.fromEntries(COUNT_NAMES.map((name, i) => [name, Number((results[i].results?.[0] as { n: number } | undefined)?.n ?? 0)]));
}

/**
 * Replaces the whole draft (the importer, the local seed, the tests). ONE line in the change log: the counts of each part before and after, not
 * every row (a whole replacement has no per-row story; the published versions keep the files). Throws `PlanStoreError` for a plan the tables cannot hold,
 * and `DraftChanged` when `generation` (the draft's, as the caller read it) is given and the draft has moved on since.
 */
export async function replaceDraft(db: D1Database, source: PlanSource, by: string, now: string, generation?: string, run: string | null = null): Promise<{ before: Record<string, number>; after: Record<string, number> }> {
  const before = await storedCounts(db);
  const after = planCounts(source);
  const log = db
    .prepare("INSERT INTO plan_changes (at, by_id, tbl, row_id, action, before, after, version, triage_run) VALUES (?, ?, 'plan', '*', 'change', ?, ?, NULL, ?)")
    .bind(now, by, JSON.stringify(before), JSON.stringify(after), run);
  // Stops keep their keys; read together with the draft's generation, so nothing lands between the two.
  const kept = await keepStopKeys(db, source);
  await writePlanSource(db, kept.source, by, now, [log], generation ?? (kept.changed ? kept.generation : undefined));
  return { before, after };
}

