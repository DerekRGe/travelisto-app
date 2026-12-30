/**
 * The trip's plan in its own database (migration 0062_plan.sql, roadmap 3.1): `writePlanSource` replaces the whole plan with
 * a `PlanSource` (src/shared/plan/source.ts), `readPlanSource` reads it back. Rows hold the source record as JSON, so nothing is
 * decided here about what a record may contain: `buildPlan` (src/shared/plan/build.ts) and the write routes validate with the
 * shared schemas. What this module does decide is what a primary key cannot hold: a record without an id, or a second one with the
 * same id, cannot be stored, so the writer refuses it and says which.
 *
 * One handle: `tripData()` (worker/trip-context.ts) in the Worker, `h.tripDb` in the tests. A write is ONE `db.batch` (one round
 * trip, all or nothing: SQL BEGIN is refused in these databases), a read is one batch of selects.
 *
 * What a table does not keep, and what a read says instead:
 *  - `columns` (a CSV's header): the keys the rows use, in the order they first appear, so a typo'd key is still reported as an unknown
 *    column. A header no row uses is not kept.
 *  - `present`: always true. The database always has every table, so a plan with no hotels yet (a new trip's first outline) is a
 *    plan with an empty hotels table, not one "missing" its hotels file. Only a plan folder can lack a file (scripts/plan-folder.ts).
 *  - `parseErrors`: a CSV that did not parse cleanly is refused (nothing is stored), so a stored plan has none.
 */
import { pinStops } from "../../src/shared/stops";
import { byText, CSV_FILES, emptyPlanSource, ITEM_COLLECTIONS, ITEM_KIND, type CsvTable, type DocFile, type ItemCollection, type PlanSource, type Row } from "../../src/shared/plan/source";

/**
 * `updated_by_id` (and `by_id`, `published_by_id`) of the plan tables is an account id, or one of two words that are not an account:
 * `import` for the loader that copied a plan folder in, and `triage` for a write made with the triage token (Claude Code).
 */
export const IMPORT = "import";
export const TRIAGE = "triage";

/** A plan the tables cannot hold. `problems` is one line per row, each saying where it is. */
export class PlanStoreError extends Error {
  constructor(readonly problems: string[]) {
    super(`The plan cannot be stored (${problems.length} problem${problems.length === 1 ? "" : "s"}):\n  ${problems.join("\n  ")}`);
    this.name = "PlanStoreError";
  }
}

const DAY_FILE = /^\d{4}-\d{2}-\d{2}\.md$/;
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** Everything in `source` that cannot be stored, as lines for a person. Empty when it can all go in. */
export function planStoreProblems(source: PlanSource): string[] {
  const problems: string[] = [];
  const tables: CsvTable[] = [...ITEM_COLLECTIONS.map((c) => source.items[c]), source.prepTasks, source.prepTips, source.images, source.budget, source.aliases, source.retiredFacts];
  for (const t of tables) for (const e of t.parseErrors) problems.push(`${t.file}:${e.row + 2}: CSV ${e.message}`);

  /** Rows keyed by a column: each needs a value, and no value may repeat. `seen` is shared by tables that share a key space. */
  const keyed = (t: CsvTable, keyOf: (r: Row) => string, label: string, seen = new Map<string, string>()) => {
    t.rows.forEach((r, i) => {
      const where = `${t.file}:${i + 2}`;
      const key = keyOf(r);
      if (!key) problems.push(`${where}: no ${label}, so the row cannot be stored`);
      else if (seen.has(key)) problems.push(`${where}: ${label} "${key}" is also at ${seen.get(key)}`);
      else seen.set(key, where);
    });
  };
  const ids = new Map<string, string>();
  for (const c of ITEM_COLLECTIONS) keyed(source.items[c], (r) => text(r.id), "id", ids);
  keyed(source.prepTasks, (r) => text(r.id), "id");
  keyed(source.prepTips, (r) => text(r.id), "id");
  keyed(source.images, (r) => text(r.id), "id");
  keyed(source.aliases, (r) => (text(r.id) && text(r.alias) ? `${text(r.id)} / ${text(r.alias)}` : ""), "id and alias");
  keyed(source.retiredFacts, (r) => text(r.pattern), "pattern");

  const names = (label: string, list: { name?: string; path?: string }[], key: (x: { name?: string; path?: string }) => string) => {
    const seen = new Set<string>();
    for (const x of list) {
      const k = key(x);
      if (seen.has(k)) problems.push(`${label} "${k}" appears twice`);
      seen.add(k);
    }
  };
  for (const d of source.days) if (!DAY_FILE.test(d.name)) problems.push(`itinerary/days/${d.name}: a day file is named YYYY-MM-DD.md`);
  names("day file", source.days, (d) => d.name ?? "");
  const csIds = new Set<string>();
  for (const c of source.changesets) {
    const id = text(c.data.id);
    if (!id) problems.push(`data/changesets/${c.name}: no id in the front matter, so the change set cannot be stored`);
    else if (csIds.has(id)) problems.push(`data/changesets/${c.name}: change set id "${id}" is used by another file`);
    csIds.add(id);
  }
  names("change set file", source.changesets, (c) => c.name ?? "");
  names("page", source.pages, (p) => p.path ?? "");
  names("note", source.notes, (n) => n.path ?? "");
  return problems;
}

/**
 * The draft's generation (roadmap H.8): the newest published version and the newest line of the change log, as one text ("2.41"). Every
 * write to the draft adds a line to the log (worker/plan/write.ts, the whole-draft replacements), and a publish adds a version, so the
 * generation moves on with every change of the draft or of what it is measured against, and never comes back.
 */
export const DRAFT_GENERATION = "(SELECT COALESCE(MAX(version), 0) FROM plan_versions) || '.' || (SELECT COALESCE(MAX(id), 0) FROM plan_changes)";

/** A whole-draft write refused because the draft moved since it was read: nothing of it was stored. */
export class DraftChanged extends Error {
  constructor() {
    super("The draft changed while this was being done");
    this.name = "DraftChanged";
  }
}

/** The answer to a whole-draft write refused by `DraftChanged`: a 409 the screens can tell apart. */
export const DRAFT_CHANGED = {
  error: "The draft changed while this was being done, so nothing was replaced or discarded. Read the plan again and retry",
  reason: "draft_changed",
  code: "draft_changed",
} as const;

/**
 * A batch that is stored only if `held` (an SQL condition) is true when it runs: the first statement writes a row to `plan_fence` whose
 * CHECK fails when the condition is false, which refuses the whole batch; the last deletes it again. D1 and the trip database run a batch
 * as one transaction, so the condition holds for every statement between.
 */
export function fenced(db: D1Database, held: string, binds: unknown[], statements: D1PreparedStatement[]): D1PreparedStatement[] {
  const id = crypto.randomUUID();
  return [db.prepare(`INSERT INTO plan_fence (id, held) VALUES (?, ${held})`).bind(id, ...binds), ...statements, db.prepare("DELETE FROM plan_fence WHERE id=?").bind(id)];
}

/** True for the error a fenced batch fails with when its condition was false. */
export const isFenceRefusal = (e: unknown) => /plan_fence/.test(e instanceof Error ? e.message : String(e));

/** The statement that takes the next revision (migration 0074): the counter row is made by the first write that needs it. */
export const nextRevision = (db: D1Database) => db.prepare("INSERT INTO plan_revision (id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1");
/** The revision `nextRevision` took, as an SQL value for the same batch. */
export const REVISION = "(SELECT n FROM plan_revision WHERE id = 1)";

const WIPED = ["plan_items", "plan_prep_tasks", "plan_prep_tips", "plan_days", "plan_pages", "plan_changesets", "plan_budget_rows", "plan_images", "plan_aliases", "plan_retired_facts", "plan_notes"] as const;

/**
 * Replaces the whole plan with `source`, in one batch. `by` is an account id, `IMPORT` or `TRIAGE`. Throws `PlanStoreError` (and writes nothing)
 * when the plan has a row a key cannot hold. `plan_versions` and `plan_changes` are not touched, but `alongside` (the change log's row, which the
 * caller prepares) goes in the same batch, after the plan's own statements. `generation`: the draft's generation (`DRAFT_GENERATION`) the caller
 * read; when given, the batch is stored only if the draft is still at it, else `DraftChanged` is thrown and nothing is written (roadmap H.8).
 * Every row written takes one new revision (all the same number, higher than any the trip had).
 */
export async function writePlanSource(
  db: D1Database,
  source: PlanSource,
  by: string,
  now: string = new Date().toISOString(),
  alongside: D1PreparedStatement[] = [],
  generation?: string,
): Promise<void> {
  const problems = planStoreProblems(source);
  if (problems.length) throw new PlanStoreError(problems);

  const stamp = [now, by] as const;
  const json = (v: unknown) => JSON.stringify(v);
  const statements: D1PreparedStatement[] = [nextRevision(db), ...WIPED.map((t) => db.prepare(`DELETE FROM ${t}`))];

  const insertItem = db.prepare(`INSERT INTO plan_items (id, kind, status, position, data, updated_at, updated_by_id, revision) VALUES (?, ?, ?, ?, ?, ?, ?, ${REVISION})`);
  for (const c of ITEM_COLLECTIONS)
    source.items[c].rows.forEach((r, i) => statements.push(insertItem.bind(text(r.id), ITEM_KIND[c], text(r.status) || null, i, json(r), ...stamp)));

  const byId = (sql: string, rows: Row[]) => {
    const insert = db.prepare(sql);
    rows.forEach((r, i) => statements.push(insert.bind(text(r.id), text(r.status) || null, i, json(r), ...stamp)));
  };
  byId(`INSERT INTO plan_prep_tasks (id, status, position, data, updated_at, updated_by_id, revision) VALUES (?, ?, ?, ?, ?, ?, ${REVISION})`, source.prepTasks.rows);
  byId(`INSERT INTO plan_prep_tips (id, status, position, data, updated_at, updated_by_id, revision) VALUES (?, ?, ?, ?, ?, ?, ${REVISION})`, source.prepTips.rows);

  const insertDay = db.prepare(`INSERT INTO plan_days (date, data, body, updated_at, updated_by_id, revision) VALUES (?, ?, ?, ?, ?, ${REVISION})`);
  for (const d of source.days) statements.push(insertDay.bind(d.name.slice(0, 10), json(d.data), d.body, ...stamp));

  const insertPage = db.prepare(`INSERT INTO plan_pages (path, data, body, updated, updated_at, updated_by_id, revision) VALUES (?, ?, ?, ?, ?, ?, ${REVISION})`);
  for (const p of source.pages) statements.push(insertPage.bind(p.path, json(p.data), p.body, p.updated ?? null, ...stamp));

  const insertChangeset = db.prepare(`INSERT INTO plan_changesets (id, name, data, body, updated_at, updated_by_id, revision) VALUES (?, ?, ?, ?, ?, ?, ${REVISION})`);
  for (const c of source.changesets) statements.push(insertChangeset.bind(text(c.data.id), c.name, json(c.data), c.body, ...stamp));

  const insertBudget = db.prepare(`INSERT INTO plan_budget_rows (position, data, updated_at, updated_by_id, revision) VALUES (?, ?, ?, ?, ${REVISION})`);
  source.budget.rows.forEach((r, i) => statements.push(insertBudget.bind(i, json(r), ...stamp)));

  const insertImage = db.prepare(`INSERT INTO plan_images (item_id, position, data, updated_at, updated_by_id, revision) VALUES (?, ?, ?, ?, ?, ${REVISION})`);
  source.images.rows.forEach((r, i) => statements.push(insertImage.bind(text(r.id), i, json(r), ...stamp)));

  const insertAlias = db.prepare(`INSERT INTO plan_aliases (item_id, alias, position, data, updated_at, updated_by_id, revision) VALUES (?, ?, ?, ?, ?, ?, ${REVISION})`);
  source.aliases.rows.forEach((r, i) => statements.push(insertAlias.bind(text(r.id), text(r.alias), i, json(r), ...stamp)));

  const insertFact = db.prepare(`INSERT INTO plan_retired_facts (pattern, position, data, updated_at, updated_by_id, revision) VALUES (?, ?, ?, ?, ?, ${REVISION})`);
  source.retiredFacts.rows.forEach((r, i) => statements.push(insertFact.bind(text(r.pattern), i, json(r), ...stamp)));

  const insertNote = db.prepare(`INSERT INTO plan_notes (path, body, updated_at, updated_by_id, revision) VALUES (?, ?, ?, ?, ${REVISION})`);
  for (const n of source.notes) statements.push(insertNote.bind(n.path, n.body, ...stamp));

  const all = [...statements, ...alongside];
  if (generation === undefined) {
    await db.batch(all);
    return;
  }
  try {
    await db.batch(fenced(db, `${DRAFT_GENERATION} = ?`, [generation], all));
  } catch (e) {
    if (isFenceRefusal(e)) throw new DraftChanged();
    throw e;
  }
}

interface DataRow {
  data: string;
}

const records = (v: unknown): v is Record<string, unknown>[] => Array.isArray(v) && v.every((x) => typeof x === "object" && x !== null && !Array.isArray(x));

/**
 * `source` with each day's stops keeping the keys they have in the draft it replaces (roadmap E.3; `pinStops`), so what people marked and
 * changed on a stop stays with it when a whole plan is written over the draft. `generation` is the draft's as its days were read.
 */
export async function keepStopKeys(db: D1Database, source: PlanSource): Promise<{ source: PlanSource; generation: string; changed: boolean }> {
  const [days, at] = await db.batch([db.prepare("SELECT date, data FROM plan_days"), db.prepare(`SELECT ${DRAFT_GENERATION} AS generation`)]);
  const before = new Map(((days.results ?? []) as { date: string; data: string }[]).map((r) => [r.date, (JSON.parse(r.data) as { stops?: unknown }).stops]));
  let changed = false;
  const next = source.days.map((d) => {
    const date = String(d.name).slice(0, 10);
    const had = before.get(date);
    const stops = (d.data as { stops?: unknown } | null)?.stops;
    if (!records(had) || !records(stops)) return d;
    const kept = pinStops(date, had, stops);
    if (kept.every((s, i) => s.id === stops[i].id)) return d;
    changed = true;
    return { ...d, data: { ...d.data, stops: kept } };
  });
  return { source: changed ? { ...source, days: next } : source, generation: String((at.results?.[0] as { generation: string }).generation), changed };
}

/** A CSV-shaped table from its rows: the header is the keys in the order they first appear. */
function tableOf(file: string, rows: DataRow[]): CsvTable {
  const parsed = rows.map((r) => JSON.parse(r.data) as Row);
  const columns: string[] = [];
  const seen = new Set<string>();
  for (const r of parsed)
    for (const k of Object.keys(r))
      if (!seen.has(k)) {
        seen.add(k);
        columns.push(k);
      }
  // The database always has the table: an empty one is a collection with nothing in it yet, not a missing file (roadmap 5.7a).
  return { file, present: true, columns, rows: parsed, parseErrors: [] };
}

/** The plan as it was written: one batch of selects, in the orders a plan folder keeps (file order, file names, paths). */
export async function readPlanSource(db: D1Database): Promise<PlanSource> {
  const results = await db.batch([
    db.prepare("SELECT kind, data FROM plan_items ORDER BY kind, position"),
    db.prepare("SELECT data FROM plan_prep_tasks ORDER BY position"),
    db.prepare("SELECT data FROM plan_prep_tips ORDER BY position"),
    db.prepare("SELECT date, data, body FROM plan_days ORDER BY date"),
    db.prepare("SELECT path, data, body, updated FROM plan_pages ORDER BY path"),
    db.prepare("SELECT name, data, body FROM plan_changesets ORDER BY name"),
    db.prepare("SELECT data FROM plan_budget_rows ORDER BY position"),
    db.prepare("SELECT data FROM plan_images ORDER BY position"),
    db.prepare("SELECT data FROM plan_aliases ORDER BY position"),
    db.prepare("SELECT data FROM plan_retired_facts ORDER BY position"),
    db.prepare("SELECT path, body FROM plan_notes ORDER BY path"),
  ]);
  const rows = <T>(i: number) => (results[i].results ?? []) as T[];

  const source = emptyPlanSource();
  const itemRows = rows<{ kind: string; data: string }>(0);
  for (const c of ITEM_COLLECTIONS as readonly ItemCollection[])
    source.items[c] = tableOf(CSV_FILES[c], itemRows.filter((r) => r.kind === ITEM_KIND[c]));
  source.prepTasks = tableOf(CSV_FILES.prepTasks, rows(1));
  source.prepTips = tableOf(CSV_FILES.prepTips, rows(2));
  source.days = rows<{ date: string; data: string; body: string }>(3).map((r): DocFile => ({ name: `${r.date}.md`, data: JSON.parse(r.data), body: r.body }));
  source.pages = rows<{ path: string; data: string; body: string; updated: string | null }>(4)
    .sort((a, b) => byText(a.path, b.path))
    .map((r) => ({ path: r.path, data: JSON.parse(r.data), body: r.body, ...(r.updated === null ? {} : { updated: r.updated }) }));
  source.changesets = rows<{ name: string; data: string; body: string }>(5)
    .sort((a, b) => byText(a.name, b.name))
    .map((r): DocFile => ({ name: r.name, data: JSON.parse(r.data), body: r.body }));
  source.budget = tableOf(CSV_FILES.budget, rows(6));
  source.images = tableOf(CSV_FILES.images, rows(7));
  source.aliases = tableOf(CSV_FILES.aliases, rows(8));
  source.retiredFacts = tableOf(CSV_FILES.retiredFacts, rows(9));
  source.notes = rows<{ path: string; body: string }>(10).sort((a, b) => byText(a.path, b.path));
  return source;
}
