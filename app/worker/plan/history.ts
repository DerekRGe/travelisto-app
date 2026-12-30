/**
 * Version history, roll back and the change log (roadmap 3.4), under /api/plan (and /api/triage/plan for what a read may show).
 *
 *   GET  /plan/versions/:n                 the version's row and the first page of the changes it carried       (owners, travelers)
 *   GET  /plan/versions/:n/files/:name     one of its built files, or its `source`, as stored; never cached     (owners)
 *   GET  /plan/changes?version=<n|draft|0>&tbl=&row=&before=<id>&limit=   the change log, newest first, with a field diff   (owners, travelers)
 *   POST /plan/versions/:n/restore         { discard?, generation? }: the draft becomes version n's source and is published as a NEW version (owners)
 *   POST /plan/draft/reset                 { generation? }: the draft becomes the published version's source again; no new version (owners)
 *
 * Both replace the whole draft, and both refuse (409 `draft_changed`) rather than erase an edit made meanwhile: the replacement's batch is
 * fenced by the draft's generation as it was read (roadmap H.8), and a `generation` the owner sends (from GET /plan/draft) is checked too.
 *
 * History is never rewritten. A restore adds version N+1 whose `counts.restoredFrom` says which version it restores (a number, not a
 * sentence: the screen words it); versions 1..N and their files stay. Changes that were thrown away to make room are NOT deleted from
 * `plan_changes`: they are stamped `version = 0`, which no version can be, so the log shows them as discarded and the draft no longer
 * counts them. The throw-away is itself a line: `tbl = 'plan'`, `row_id = 'reset'` (stamped 0 at once) or `'restore:<n>'` (stamped by the
 * publish that follows, like any other).
 *
 * A restore is two steps, and a failure between them leaves a state a retry finishes:
 *  1. ONE batch: stamp the pending changes 0, replace the draft with the version's source, add the log line. All or nothing.
 *  2. the ordinary publish (worker/plan/publish.ts), which checks, writes the files and records the version.
 * If step 2 fails, the draft already equals version n's source; a retry sees that, skips step 1 (nothing is left to discard: the content is
 * the same) and publishes. If step 2 failed after writing its files, the retry overwrites those leftovers at once (the publish lease,
 * publish.ts), and why the first try failed is kept for the History page. The source is checked (the same build, every check) BEFORE step 1, so a
 * restore that could not publish never touches the draft.
 */
import { z } from "zod";
import { isAdmin } from "../auth";
import { now as nowIso } from "../db";
import type { App, Ctx } from "../env";
import { err, parse } from "../http";
import { hasFiles, tripFiles } from "../files";
import { log } from "../log";
import { rosterNow } from "../accounts";
import { nameOfOrSentinel, planLookup, UNKNOWN_PERSON } from "../people";
import { tripData } from "../trip-context";
import { canonicalJson, diffChange, type ChangeDiff } from "../../src/shared/plan/diff";
import { convertDraftPeople } from "../../src/shared/plan/people-convert";
import type { PlanSource } from "../../src/shared/plan/source";
import { checkDraft, type Draft, publishPlan, readDraft } from "./publish";
import { forgetPublishedVersion, PLAN_FILE_NAMES, PLAN_SOURCE, versionFileKey } from "./published";
import { DRAFT_CHANGED, DraftChanged, keepStopKeys, PlanStoreError, writePlanSource } from "./store";
import { planCounts } from "./write";

const noStore = { "cache-control": "no-store" };
const isTriage = (c: Ctx) => c.req.path.startsWith("/api/triage/");
const both = (app: App, method: "GET" | "POST", path: string, handler: (c: Ctx) => Response | Promise<Response>) => app.on(method, [`/plan${path}`, `/triage/plan${path}`], handler);
/** Owners only: not a traveler, and not the triage token (Claude Code reads history, it does not roll the plan back). */
const ownerOnly = (c: Ctx) => !isTriage(c) && isAdmin(c);

interface VersionRow {
  version: number;
  published_at: string;
  published_by_id: string;
  summary: string | null;
  counts: string | null;
  files: string;
}
const VERSION_COLUMNS = "version, published_at, published_by_id, summary, counts, files";

const filesOf = (r: VersionRow): Record<string, unknown> => {
  try {
    return JSON.parse(r.files) as Record<string, unknown>;
  } catch {
    return {};
  }
};

/** A version as the screens get it: the writer named from the roster (the id beside it), `restored_from` pulled out of the counts, and whether its source was kept. */
export function versionView(r: VersionRow) {
  const stored = r.counts ? (JSON.parse(r.counts) as Record<string, number>) : null;
  const { restoredFrom, money: _money, ...counts } = stored ?? {};
  return {
    version: r.version,
    published_at: r.published_at,
    by: nameOfOrSentinel(r.published_by_id),
    by_id: r.published_by_id,
    summary: r.summary,
    counts: stored ? counts : null,
    restored_from: typeof restoredFrom === "number" ? restoredFrom : null,
    restorable: PLAN_SOURCE in filesOf(r),
  };
}

const versionNumber = (c: Ctx): number | null => (/^[1-9]\d{0,8}$/.test(c.req.param("n") ?? "") ? Number(c.req.param("n")) : null);
const versionRow = (n: number) => tripData().prepare(`SELECT ${VERSION_COLUMNS} FROM plan_versions WHERE version=?`).bind(n).first<VersionRow>();

// ---------- the change log ----------

interface ChangeRow {
  id: number;
  at: string;
  by_id: string;
  tbl: string;
  row_id: string;
  action: "add" | "change" | "remove";
  before: string | null;
  after: string | null;
  version: number | null;
}

/** What a whole-plan line is, from its row id: an import or a replacement, a reset of the draft, or a restore of a version. */
function eventOf(r: ChangeRow): { event: "replace" | "reset" | "restore"; of?: number } | null {
  if (r.tbl !== "plan") return null;
  if (r.row_id === "reset") return { event: "reset" };
  const restore = /^restore:(\d+)$/.exec(r.row_id);
  return restore ? { event: "restore", of: Number(restore[1]) } : { event: "replace" };
}

export interface ChangeFilter {
  /** A version number, `draft` (not yet published), or 0 (discarded). */
  version?: number | "draft";
  tbl?: string;
  row?: string;
}

/** One page of the log, newest first, each line with its diff computed here (a page's text never leaves the Worker). */
export async function changePage(filter: ChangeFilter, before: number | undefined, limit: number) {
  const db = tripData();
  const where: string[] = [];
  const binds: unknown[] = [];
  if (filter.version === "draft") where.push("version IS NULL");
  else if (filter.version !== undefined) {
    where.push("version=?");
    binds.push(filter.version);
  }
  if (filter.tbl !== undefined) {
    where.push("tbl=?");
    binds.push(filter.tbl);
  }
  if (filter.row !== undefined) {
    where.push("row_id=?");
    binds.push(filter.row);
  }
  const clause = where.length ? ` WHERE ${where.join(" AND ")}` : "";
  const paged = before === undefined ? clause : `${clause || " WHERE 1=1"} AND id<?`;
  const [page, total] = await db.batch([
    db.prepare(`SELECT id, at, by_id, tbl, row_id, action, before, after, version FROM plan_changes${paged} ORDER BY id DESC LIMIT ?`).bind(...binds, ...(before === undefined ? [] : [before]), limit + 1),
    db.prepare(`SELECT COUNT(*) AS n FROM plan_changes${clause}`).bind(...binds),
  ]);
  const rows = (page.results ?? []) as unknown as ChangeRow[];
  const shown = rows.slice(0, limit);
  return {
    changes: shown.map((r) => {
      let diff: ChangeDiff | null = null;
      try {
        // The people a change names are shown by their names now (a rename shows at once), never their ids.
        diff = diffChange(r.tbl, r.row_id, r.action, r.before, r.after, { lookup: planLookup(), someone: UNKNOWN_PERSON.en });
      } catch (e) {
        log.error("plan.read_failed", e, { file: "changes" });
      }
      return {
        id: r.id,
        at: r.at,
        by: nameOfOrSentinel(r.by_id),
        by_id: r.by_id,
        tbl: r.tbl,
        row: r.row_id,
        action: r.action,
        version: r.version,
        discarded: r.version === 0,
        ...(eventOf(r) ?? {}),
        diff,
      };
    }),
    total: Number((total.results?.[0] as { n: number } | undefined)?.n ?? 0),
    next: rows.length > limit ? shown[shown.length - 1].id : null,
  };
}

const intParam = (v: string | undefined, min: number, max: number): number | null | undefined => {
  if (v === undefined || v === "") return undefined;
  return /^\d{1,9}$/.test(v) && Number(v) >= min && Number(v) <= max ? Number(v) : null;
};

// ---------- a version's source ----------

/** The draft a version was built from, or null when it was published before versions kept one (or the file is not a plan). The key is the one its row recorded. */
async function readVersionSource(env: Parameters<typeof tripFiles>[0], n: number, row: VersionRow): Promise<PlanSource | null> {
  const object = await tripFiles(env).get(versionFileKey(n, row.files, PLAN_SOURCE));
  if (!object) return null;
  const parsed = JSON.parse(await object.text()) as Partial<PlanSource>;
  return parsed && typeof parsed === "object" && parsed.items && Array.isArray(parsed.days) ? (parsed as PlanSource) : null;
}

const NO_SOURCE = (n: number) => `Version ${n} was published before versions kept their source, so it cannot be restored. Its files can still be read`;

/**
 * Replaces the draft with `source` in ONE batch, and throws away what was pending: those changes are stamped version 0 (kept, shown as
 * discarded), then one line says what happened. A reset's line is stamped 0 too; a restore's waits for the publish that follows.
 * The batch is fenced by the draft's generation as `draft` read it (roadmap H.8, audit A8): an edit or a publish that landed since (while
 * the version's source was read from R2, say) refuses the whole batch with `DraftChanged`, so nothing is erased or wrongly marked discarded.
 */
async function replaceDraftWith(db: D1Database, source: PlanSource, draft: Draft, rowId: string, stampLine: boolean, by: string, now: string) {
  const stamp = db.prepare("UPDATE plan_changes SET version=0 WHERE version IS NULL AND id<=?").bind(draft.lastChange);
  const line = db
    .prepare("INSERT INTO plan_changes (at, by_id, tbl, row_id, action, before, after, version) VALUES (?, ?, 'plan', ?, 'change', ?, ?, ?)")
    .bind(now, by, rowId, JSON.stringify(planCounts(draft.source)), JSON.stringify(planCounts(source)), stampLine ? 0 : null);
  // A reset goes back to the published keys, which are what the marks name. A restored version takes the keys the stops have now.
  await writePlanSource(db, stampLine ? source : (await keepStopKeys(db, source)).source, by, now, [stamp, line], draft.generation);
}

/** The optional `{ generation }` a reset or restore may send: the draft's generation the owner saw. Another one is a 409 before anything is read. */
const stale = (draft: Draft, sent: string | undefined) => sent !== undefined && sent !== draft.generation;

const problems = (c: Ctx, list: string[]) => c.json({ error: list.join("; "), problems: list }, 400);

export function registerHistoryRoutes(app: App) {
  both(app, "GET", "/changes", async (c) => {
    const q = c.req.query();
    let version: ChangeFilter["version"];
    if (q.version === "draft") version = "draft";
    else if (q.version !== undefined) {
      const n = intParam(q.version, 0, 999_999_999);
      if (n === null || n === undefined) return err(c, 400, "version is a number, 0 (discarded) or draft");
      version = n;
    }
    const before = intParam(q.before, 1, Number.MAX_SAFE_INTEGER);
    const limit = intParam(q.limit, 1, 200);
    if (before === null || limit === null) return err(c, 400, "before and limit are numbers (limit at most 200)");
    const page = await changePage({ version, tbl: q.tbl || undefined, row: q.row || undefined }, before, limit ?? 50);
    return c.json(page, 200, noStore);
  });

  both(app, "GET", "/versions/:n", async (c) => {
    const n = versionNumber(c);
    const row = n === null ? null : await versionRow(n);
    if (n === null || !row) return err(c, 404, "No such version");
    return c.json({ ...versionView(row), ...(await changePage({ version: n }, undefined, 50)) }, 200, noStore);
  });

  both(app, "GET", "/versions/:n/files/:name", async (c) => {
    if (!ownerOnly(c)) return err(c, 403, "Only the trip owner can read a version's files");
    const n = versionNumber(c);
    const name = c.req.param("name") ?? "";
    if (n === null || !([...PLAN_FILE_NAMES, PLAN_SOURCE] as string[]).includes(name)) return err(c, 404, "No such file");
    const row = await versionRow(n);
    if (!row) return err(c, 404, "No such file");
    if (!hasFiles(c.env)) return err(c, 503, "File storage isn't set up yet");
    let object: R2ObjectBody | null;
    try {
      object = await tripFiles(c.env).get(versionFileKey(n, row.files, name as (typeof PLAN_FILE_NAMES)[number]));
    } catch (e) {
      log.error("plan.read_failed", e, { file: name === PLAN_SOURCE ? "source" : (name as (typeof PLAN_FILE_NAMES)[number]) });
      return err(c, 503, "The file could not be read");
    }
    if (!object) return err(c, 404, "No such file");
    return new Response(object.body, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
  });

  both(app, "POST", "/draft/reset", async (c) => {
    if (!ownerOnly(c)) return err(c, 403, "Only the trip owner can discard the draft's changes");
    let sent: string | undefined;
    if ((c.req.header("content-type") ?? "").includes("json")) {
      const [body, bad] = await parse(c, z.object({ generation: z.string().max(64).optional() }).strict());
      if (bad) return bad;
      sent = body.generation;
    }
    if (!hasFiles(c.env)) return err(c, 503, "File storage isn't set up yet");
    const db = tripData();
    const draft = await readDraft(db);
    if (stale(draft, sent)) return c.json(DRAFT_CHANGED, 409);
    if (draft.version === null) return err(c, 409, "Nothing has been published yet, so there is no version to go back to");
    if (draft.unpublished === 0) return c.json({ reset: false, unpublished: 0, version: draft.version });
    const row = await versionRow(draft.version);
    const source = row ? await readVersionSource(c.env, draft.version, row) : null;
    if (!source) return err(c, 409, NO_SOURCE(draft.version));
    try {
      await replaceDraftWith(db, source, draft, "reset", true, c.get("userId"), nowIso());
    } catch (e) {
      if (e instanceof PlanStoreError) return problems(c, e.problems);
      if (e instanceof DraftChanged) {
        log.warn("plan.replace_refused", { reason: "draft_changed", event: "reset" });
        return c.json(DRAFT_CHANGED, 409);
      }
      log.error("plan.write_failed", e, { part: "source" });
      throw e;
    }
    log.info("plan.draft_reset", { version: draft.version, discarded: draft.unpublished });
    const after = await readDraft(db);
    return c.json({ reset: true, version: draft.version, discarded: draft.unpublished, unpublished: after.unpublished });
  });

  /**
   * A draft that still names people by display name (roadmap 3.16; one stored before 3.11, or a version's source restored into it) is converted
   * by the trip's roster. `{ apply: false }` (the default) only reports. Nothing is guessed: a name two people share (ambiguous) or nobody has
   * (unmatched) is left as written and listed, and a list holding one is not rewritten at all. Idempotent: a converted draft reports nothing.
   * The pending changes stay pending: a conversion is one more change, published like any other. Names are in the answer, never in a log.
   */
  both(app, "POST", "/draft/people", async (c) => {
    if (!ownerOnly(c)) return err(c, 403, "Only the trip owner can convert the draft's people");
    const [body, bad] = await parse(c, z.object({ apply: z.boolean().optional(), generation: z.string().max(64).optional() }).strict());
    if (bad) return bad;
    const db = tripData();
    const draft = await readDraft(db);
    if (stale(draft, body.generation)) return c.json(DRAFT_CHANGED, 409);
    const people = [...rosterNow().people].map(([id, p]) => ({ id, name: p.name }));
    const { source, report } = convertDraftPeople(draft.source, people);
    const converted = Object.values(report.converted).reduce((a, n) => a + (n ?? 0), 0);
    const answer = { applied: false, converted, by_field: report.converted, ambiguous: report.ambiguous, unmatched: report.unmatched };
    if (body.apply !== true || converted === 0) return c.json(answer, 200, noStore);
    const at = nowIso();
    const line = db
      .prepare("INSERT INTO plan_changes (at, by_id, tbl, row_id, action, before, after, version) VALUES (?, ?, 'plan', 'people', 'change', ?, ?, NULL)")
      .bind(at, c.get("userId"), JSON.stringify(planCounts(draft.source)), JSON.stringify(planCounts(source)));
    try {
      await writePlanSource(db, source, c.get("userId"), at, [line], draft.generation);
    } catch (e) {
      if (e instanceof PlanStoreError) return problems(c, e.problems);
      if (e instanceof DraftChanged) return c.json(DRAFT_CHANGED, 409);
      log.error("plan.write_failed", e, { part: "source" });
      throw e;
    }
    log.info("plan.draft_people_converted", { count: converted, ambiguous: report.ambiguous.length, unmatched: report.unmatched.length });
    return c.json({ ...answer, applied: true }, 200, noStore);
  });

  both(app, "POST", "/versions/:n/restore", async (c) => {
    if (!ownerOnly(c)) return err(c, 403, "Only the trip owner can roll the plan back");
    let discard = false;
    let sent: string | undefined;
    if ((c.req.header("content-type") ?? "").includes("json")) {
      const [body, bad] = await parse(c, z.object({ discard: z.boolean().optional(), generation: z.string().max(64).optional() }).strict());
      if (bad) return bad;
      discard = body.discard === true;
      sent = body.generation;
    }
    const n = versionNumber(c);
    const row = n === null ? null : await versionRow(n);
    if (n === null || !row) return err(c, 404, "No such version");
    if (!hasFiles(c.env)) return err(c, 503, "File storage isn't set up yet");
    if (!versionView(row).restorable) return c.json({ error: NO_SOURCE(n), reason: "no_source", code: "no_source" }, 422);
    let source: PlanSource | null;
    try {
      source = await readVersionSource(c.env, n, row);
    } catch (e) {
      log.error("plan.read_failed", e, { file: "source" });
      return err(c, 503, "The version's source could not be read");
    }
    if (!source) return c.json({ error: NO_SOURCE(n), reason: "no_source", code: "no_source" }, 422);

    const now = nowIso();
    // The version must still build, and pass every check, as the plan is checked today: found out before the draft is touched.
    const built = await checkDraft(c.env, source, now, "restore-check");
    if (!built.files) return c.json({ error: "That version no longer passes the plan's checks, so it cannot be restored", errors: built.errors, warnings: built.warnings }, 422);

    const db = tripData();
    const draft = await readDraft(db);
    if (stale(draft, sent)) return c.json(DRAFT_CHANGED, 409);
    const same = canonicalJson(draft.source) === canonicalJson(source);
    if (same && draft.unpublished === 0) return c.json({ error: `The plan already is version ${n}: nothing to restore`, reason: "already_current", code: "already_current" }, 409);
    let discarded = 0;
    if (!same) {
      if (draft.unpublished > 0 && !discard) return c.json({ error: "The draft has changes that are not published. Restoring would discard them", reason: "unpublished_changes", code: "unpublished_changes", unpublished: draft.unpublished }, 409);
      discarded = draft.unpublished;
      try {
        await replaceDraftWith(db, source, draft, `restore:${n}`, false, c.get("userId"), now);
      } catch (e) {
        if (e instanceof PlanStoreError) return problems(c, e.problems);
        if (e instanceof DraftChanged) {
          log.warn("plan.replace_refused", { reason: "draft_changed", event: "restore" });
          return c.json(DRAFT_CHANGED, 409);
        }
        log.error("plan.write_failed", e, { part: "source" });
        throw e;
      }
    }
    const r = await publishPlan(c.env, db, c.get("userId"), null, now, n);
    forgetPublishedVersion();
    if (r.status === 200) {
      log.info("plan.restored", { version: r.version, from: n, discarded });
      return c.json({ version: r.version, restored_from: n, counts: r.counts, warnings: r.warnings, discarded });
    }
    if (r.status === 409) return c.json({ error: r.error, reason: r.reason, retry: true }, 409);
    if (r.status === 422) return c.json({ error: "The plan did not pass its checks, so nothing was published", errors: r.errors, warnings: r.warnings, counts: r.counts }, 422);
    return err(c, 503, r.error);
  });
}
