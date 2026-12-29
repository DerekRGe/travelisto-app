/**
 * Check and publish (roadmap 3.2). The plan tables are the DRAFT; a publish builds the four files from them with every check
 * (`buildPlan`: the schemas, the cross-checks between rows, the date checks), writes them to R2 as the next numbered version and
 * records the version. Nothing is written unless every check passes.
 *
 * The order of the steps is the safety of it:
 *  1. read the draft, build, check: any error answers 422 and stores nothing;
 *  2. take the publish LEASE (worker/plan/publish-state.ts): one row of `meta`, so only one publish runs at a time; another one running is a 409.
 *     Then write the four files, and the draft they were built from (`source.json`), to a folder of this ATTEMPT's own,
 *     `plan/v<N>/a-<lease id>/` (roadmap H.8), "create only": no key is ever overwritten, so an attempt whose lease ran out while it was
 *     stalled, and the attempt that took the lease over, cannot touch each other's files;
 *  3. only then ONE batch, fenced by the lease (`plan_fence`, worker/plan/store.ts): the `plan_versions` row, which lists the five keys
 *     (readers follow them: worker/plan/published.ts), the stamp of the changes it carries, and the release of the lease. It is stored only if
 *     this attempt still holds the lease, so a late publisher never records a version, and the row's primary key is the last guard.
 * A failure after step 2 leaves files no version row lists (removed when that is certain), never a row with no files, and marks the lease
 * failed so the retry may go at once. A version row lists the files of exactly one attempt. Once recorded, a copy of each file goes to the
 * fixed key a Worker from before H.8 reads (`plan/v<N>/<file>.json`), so rolling the Worker back still serves every version.
 * What the attempt that did not go through was is kept for the History page (`recordFailure`).
 */
import { buildPlan, type BuildResult, type PlanCounts } from "../../src/shared/plan/build";
import type { PlanSource } from "../../src/shared/plan/source";
import { ensureRoster } from "../accounts";
import type { Env } from "../env";
import { type FileStore, hasFiles, tripFiles } from "../files";
import { log } from "../log";
import { DRAFT_GENERATION, fenced, isFenceRefusal, readPlanSource, TRIAGE } from "./store";
import { QUICK_ADD_LINE } from "./explore-added";
import type { CatalogueData } from "../../src/shared/catalogue";
import { applyCatalogue } from "../../src/shared/plan/catalogue";
import { planHoldsMoney } from "./plan-money";
import { catalogueFor } from "./catalogue-data";
import { attemptFileKey, PLAN_FILE_NAMES, PLAN_SOURCE, planFileKey, versionFileKey } from "./published";
import { getMeta, setMeta } from "../db";
import { tripData } from "../trip-context";
import { invalidateWeatherForPublish } from "../weather";
import { acquireLease, errorsFailure, LEASE_HELD, leaseHeldBinds, markLeaseFailed, recordFailure, releaseLease, successStatements } from "./publish-state";

export interface CheckResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  counts: PlanCounts;
}

/** The draft built with every check, nothing saved. `files` only when there are no errors. */
export function checkPlan(source: PlanSource, generatedAt: string, commit?: string, catalogue?: CatalogueData, people?: ReadonlySet<string>): CheckResult & { files?: BuildResult["files"] } {
  // Rows linked to a catalogue place take its public facts and photo (src/shared/plan/catalogue.ts); a link to a place that is gone is an error.
  const linked = catalogue ? applyCatalogue(source, catalogue) : { source, problems: [] };
  // `people`: the trip's roster, so every person field is checked against who is on THIS trip (roadmap 3.11), with the sentence the write routes use.
  const r = buildPlan(linked.source, { generatedAt, commit, people });
  const errors = [...linked.problems, ...r.errors];
  return { ok: errors.length === 0, errors, warnings: r.warnings, counts: r.counts, files: errors.length === 0 ? r.files : undefined };
}

/** The draft checked as it will be published: with the shared catalogue's places it links to. */
export const checkDraft = async (env: Pick<Env, "DB">, source: PlanSource, generatedAt: string, commit?: string) =>
  checkPlan(source, generatedAt, commit, await catalogueFor(env, source), new Set((await ensureRoster(env)).people.keys()));

export interface Draft {
  source: PlanSource;
  /** The newest published version, or null. */
  version: number | null;
  /** Changes since it (rows of `plan_changes` with no version). */
  unpublished: number;
  /** The newest change's number when this was read: a publish stamps up to here and no further. */
  lastChange: number;
  /** The draft's generation when this was read (`DRAFT_GENERATION`): a whole-draft replacement checks it in its own batch (roadmap H.8). */
  generation: string;
}

/** The draft, and where it stands against the published plan. The counters are read first, so a change made while the tables are read is never stamped as published. */
export async function readDraft(db: D1Database): Promise<Draft> {
  const [versionRow, changeRows, generationRow] = await db.batch([
    db.prepare("SELECT MAX(version) AS version FROM plan_versions"),
    db.prepare("SELECT COUNT(*) AS unpublished, COALESCE(MAX(id), 0) AS last FROM plan_changes WHERE version IS NULL"),
    db.prepare(`SELECT ${DRAFT_GENERATION} AS generation`),
  ]);
  const version = (versionRow.results?.[0] as { version: number | null } | undefined)?.version ?? null;
  const c = (changeRows.results?.[0] as { unpublished: number; last: number } | undefined) ?? { unpublished: 0, last: 0 };
  const generation = String((generationRow.results?.[0] as { generation: string } | undefined)?.generation ?? "0.0");
  return { source: await readPlanSource(db), version, unpublished: c.unpublished, lastChange: c.last, generation };
}

/** The run id of the timer's map-search writes (worker/geo-fill.ts): coordinates and private places the app itself found, written through the plan's own write path. */
export const GEO_RUN = "timer-geo";
/** A condition on a `plan_changes` row: a place photo's record, as a traveler or owner uploaded it (`permission: uploaded`, worker/place-photos.ts); the write path checked it at the door. */
const UPLOAD_LINE = "(tbl = 'plan_images' AND action <> 'remove' AND json_extract(after, '$.data.permission') = 'uploaded')";

/** Unpublished work the routine's guarded publish may carry with its own, because the write path validated it and no judgment is in it: the timer's map-search writes, and a place photo's upload. Any other draft edit still holds a guarded publish. */
const validated = (c: { by_id: string; triage_run: string | null; upload: number }) => (c.by_id === TRIAGE && c.triage_run === GEO_RUN) || c.upload === 1;

/** How many of the changes that hold a guarded publish are named: enough to see whose they are. */
const OTHERS_SHOWN = 20;

/** The unpublished work, the hand-added options still to fill in, and the generation, from one read. Earlier triage work requires review, as any other pre-existing edit does. `since`: the run asking, and the change its own work starts after. */
export async function readTriageDraftStatus(db: D1Database, since?: { change: number; run: string | null }) {
  const [version, pending, unfilled] = await db.batch([
    db.prepare(`SELECT ${DRAFT_GENERATION} AS generation`),
    db.prepare(`SELECT id, tbl, row_id, by_id, triage_run, quick_add, ${UPLOAD_LINE} AS upload FROM plan_changes WHERE version IS NULL ORDER BY id`),
    // Hand-added options the routine has not filled in yet, published or not, each by the Quick Add line that speaks for it now
    // (`QUICK_ADD_LINE`: never a discarded line, or one whose id was used again). One turned down since is nobody's work.
    db.prepare(`SELECT c.id, c.row_id FROM plan_changes c JOIN plan_items i ON i.id = c.row_id WHERE ${QUICK_ADD_LINE} AND c.details_at IS NULL AND COALESCE(i.status, '') <> 'rejected' ORDER BY c.id`),
  ]);
  const waiting = unfilled.results as { id: number; row_id: string }[];
  const generation = (version.results[0] as { generation: string }).generation;
  const changes = pending.results as { id: number; tbl: string; row_id: string; by_id: string; triage_run: string | null; quick_add: number; upload: number }[];
  const fromRun = (c: (typeof changes)[number]) => since?.run && c.id > since.change && c.by_id === TRIAGE && c.triage_run === since.run;
  const others = changes.filter((c) => c.quick_add !== 1 && !fromRun(c) && !validated(c));
  return {
    generation,
    /** Hand-added Explore options waiting for their details: the routine fills each in, then says so (`markFilled`, worker/plan/explore-added.ts). */
    quickAdds: waiting.map((r) => r.row_id),
    /** Each of those options' Quick Add line: the routine sends it back with its word, so a late word never marks another option that took the id. */
    quickAddChanges: Object.fromEntries(waiting.map((r) => [r.row_id, r.id])) as Record<string, number>,
    /** How many hand-added options no publish holds yet: with nothing else unpublished, the routine may publish them. */
    unpublishedQuickAdds: changes.filter((c) => c.quick_add === 1).length,
    otherUnpublished: others.length,
    /** Which those are (the newest OTHERS_SHOWN): the change's number, its row, who made it, and the run it was made under (null: none). */
    others: others.slice(-OTHERS_SHOWN).map((c) => ({ change: c.id, row: `${c.tbl.replace(/^plan_/, "")}/${c.row_id}`, by: c.by_id, run: c.triage_run })),
  };
}

export type PublishResult =
  | { status: 200; version: number; counts: PlanCounts; warnings: string[]; changes: number }
  | { status: 409; error: string; reason: "nothing_to_publish" | "concurrent" | "triage_draft_changed" }
  | { status: 422; errors: string[]; warnings: string[]; counts: PlanCounts }
  | { status: 503; error: string };

const byteLength = (s: string) => new TextEncoder().encode(s).byteLength;
const CONCURRENT: PublishResult = { status: 409, error: "Another publish is running or took this version number a moment ago. Read the plan again and retry", reason: "concurrent" };
const triageHeld = (why = ""): PublishResult => {
  log.warn("plan.publish_refused", { reason: "triage_draft_changed" });
  return { status: 409, error: `The draft changed or contains work outside this triage run. It was left unpublished for review${why && `. ${why}`}`, reason: "triage_draft_changed" };
};

const JSON_FILE = { httpMetadata: { contentType: "application/json; charset=utf-8" } };

/** Best effort: removes files of an attempt that recorded no version. Each key is this attempt's own, so no other publish's file can be removed. */
async function discard(store: FileStore, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  try {
    for (const key of keys) await store.delete(key);
  } catch {
    log.warn("plan.publish_cleanup_failed", { step: "discard", files: keys.length });
  }
}

/** Whether a version row lists these keys (a batch that failed in a way that leaves its outcome unknown). Unknown counts as recorded: then nothing is removed. */
async function recorded(db: D1Database, version: number, keys: string[]): Promise<boolean> {
  try {
    const row = await db.prepare("SELECT files FROM plan_versions WHERE version=?").bind(version).first<{ files: string }>();
    return !!row && keys.some((k) => row.files.includes(k));
  } catch {
    return true;
  }
}

/**
 * After the version is recorded: a copy of each file at the fixed key a Worker from before roadmap H.8 reads (`planFileKey`), so rolling the
 * Worker back never leaves a version it cannot serve. Only the attempt that recorded the version writes them, after it did, so no late attempt
 * can. Readers of this Worker never read them. A copy that fails is logged; the publish has gone through all the same, and the tick copies
 * what is missing for the newest version (`backfillFixedCopies`).
 */
async function copyToFixedKeys(store: FileStore, version: number, source: PlanSource, files: NonNullable<ReturnType<typeof checkPlan>["files"]>): Promise<void> {
  try {
    for (const name of [...PLAN_FILE_NAMES, PLAN_SOURCE]) await store.put(planFileKey(version, name), name === PLAN_SOURCE ? JSON.stringify(source) : files[name], JSON_FILE);
  } catch {
    log.warn("plan.publish_cleanup_failed", { step: "fixed_copy", files: PLAN_FILE_NAMES.length + 1 });
  }
}

/** The newest version whose fixed copies are known to be complete (`backfillFixedCopies`), so the tick stops looking. */
const FIXED_COPIED = "plan:fixed_copied_version";

/**
 * The tick's second chance for `copyToFixedKeys`, which is best effort: the newest recorded version's files are copied to the fixed keys
 * where a copy is missing, from the keys its row lists, so a Worker rolled back to before roadmap H.8 can serve it. Once all five are
 * there the version is noted and later ticks only read that note. Only the newest version: an older one whose copy failed and was
 * superseded before a tick ran keeps no fixed copy (docs/development/architecture.md §10). Returns how many files it copied.
 */
export async function backfillFixedCopies(env: Env): Promise<number> {
  if (!hasFiles(env)) return 0;
  const db = tripData();
  const newest = await db.prepare("SELECT version, files FROM plan_versions ORDER BY version DESC LIMIT 1").first<{ version: number; files: string }>();
  if (!newest) return 0;
  const version = Number(newest.version);
  if ((await getMeta(db, FIXED_COPIED)) === String(version)) return 0;
  const store = tripFiles(env);
  let copied = 0;
  let complete = true;
  for (const name of [...PLAN_FILE_NAMES, PLAN_SOURCE]) {
    const fixed = planFileKey(version, name);
    if (await store.head(fixed)) continue;
    const from = versionFileKey(version, newest.files, name);
    const body = from === fixed ? null : await store.get(from);
    if (!body) {
      complete = false; // nothing to copy from: looked at again next tick
      continue;
    }
    await store.put(fixed, await body.text(), JSON_FILE);
    copied++;
  }
  if (complete) await setMeta(db, FIXED_COPIED, String(version));
  return copied;
}

/** Remembering why a publish did not go through must never hide the real failure: if the record cannot be written, that is logged and the original error goes on. */
async function remember(db: D1Database, f: Parameters<typeof recordFailure>[1], lease?: string): Promise<void> {
  try {
    if (lease) await markLeaseFailed(db, lease);
    await recordFailure(db, f);
  } catch (e) {
    log.error("plan.write_failed", e, { part: "publish_state" });
  }
}

/**
 * `by`: an account id or `triage`. `now`: the time of the publish, which is also the files' `generatedAt`. `restoredFrom`: the version this one
 * restores (worker/plan/history.ts), kept in the version's `counts` as `restoredFrom` so no sentence is stored. The draft the version was built
 * from goes beside its files as `source.json`: that is what a restore reads.
 */
export async function publishPlan(env: Env, db: D1Database, by: string, summary: string | null, now: string, restoredFrom?: number, triage?: { generation: string; run: string | null }): Promise<PublishResult> {
  if (!hasFiles(env)) {
    log.warn("plan.publish_refused", { reason: "no_storage" });
    return { status: 503, error: "File storage isn't set up yet, so a plan cannot be published" };
  }
  let checkedGeneration: string | undefined;
  if (triage) {
    const [sinceVersion, sinceChange] = triage.generation.split(".").map(Number);
    const status = await readTriageDraftStatus(db, { change: sinceChange, run: triage.run });
    const [version, change] = status.generation.split(".").map(Number);
    if (status.otherUnpublished > 0) {
      const named = status.others.map((o) => `change ${o.change} to ${o.row} by ${o.by}${o.run ? ` (${o.run})` : ""}`).join("; ");
      return triageHeld(`Not this run's (${triage.run ?? "no run named"}) since ${triage.generation}: ${named}${status.otherUnpublished > status.others.length ? `; and ${status.otherUnpublished - status.others.length} older` : ""}`);
    }
    if (sinceVersion !== version) return triageHeld(`Version ${version} was published after this run started at ${triage.generation}`);
    if (sinceChange > change) return triageHeld(`${triage.generation} is ahead of the draft (${status.generation}): use the generation \`plan status --triage\` gave at the start`);
    checkedGeneration = status.generation;
  }
  const draft = await readDraft(db);
  if (checkedGeneration !== undefined && draft.generation !== checkedGeneration) return triageHeld();
  if (draft.version !== null && draft.unpublished === 0) {
    log.warn("plan.publish_refused", { reason: "nothing_to_publish" });
    return { status: 409, error: "Nothing to publish: the plan has not changed since version " + draft.version, reason: "nothing_to_publish" };
  }
  const version = (draft.version ?? 0) + 1;

  let built: ReturnType<typeof checkPlan>;
  try {
    built = await checkDraft(env, draft.source, now, `v${version}`);
  } catch (e) {
    log.error("plan.publish_failed", e, { step: "build" });
    await remember(db, { at: now, by_id: by, kind: "failed", step: "build" });
    throw e;
  }
  if (!built.files) {
    log.warn("plan.publish_refused", { reason: "errors", errors: built.errors.length, warnings: built.warnings.length });
    await remember(db, errorsFailure(by, now, built.errors));
    return { status: 422, errors: built.errors, warnings: built.warnings, counts: built.counts };
  }

  // One publish at a time. Everything below runs under the lease; every way out of here either records the version (which releases it), releases it, or marks it failed.
  const lease = crypto.randomUUID();
  const taken = await acquireLease(db, lease, now);
  if (!taken) {
    log.warn("plan.publish_refused", { reason: "concurrent" });
    return CONCURRENT;
  }
  const store = tripFiles(env);
  const sizes: Record<string, { key: string; bytes: number }> = {};
  const written: string[] = [];
  let step: "files" | "record" = "files";
  try {
    // A publish that finished between the draft's read and the lease took this number: its files are not ours to write.
    const newest = (await db.prepare("SELECT MAX(version) AS version FROM plan_versions").first<{ version: number | null }>())?.version ?? null;
    if (newest !== draft.version) {
      await releaseLease(db, lease);
      log.warn("plan.publish_refused", { reason: "concurrent" });
      return CONCURRENT;
    }
    if (taken === "after_failure") log.info("plan.publish_retried", { version });

    // The files first, each at a key of this attempt's own (roadmap H.8), "create only": no other attempt, early or late, writes there.
    for (const name of [...PLAN_FILE_NAMES, PLAN_SOURCE]) {
      const text = name === PLAN_SOURCE ? JSON.stringify(draft.source) : built.files[name];
      const key = attemptFileKey(version, lease, name);
      if ((await store.put(key, text, { ...JSON_FILE, onlyIf: { etagDoesNotMatch: "*" } })) === null) throw new Error("A publish attempt's file key was already taken");
      written.push(key);
      sizes[name] = { key, bytes: byteLength(text) };
    }

    // Then the record, in one batch fenced by the lease: the version (its key is unique, and its row lists the keys above: readers follow
    // them), the changes it carries, the lease released and the last failure forgotten. A publisher whose lease ran out and was taken over
    // is refused here as a whole, so a late one never records a version over its successor's.
    step = "record";
    // A guarded publish must also record exactly the tested generation. Draft rows and counters are read separately.
    const held = checkedGeneration === undefined ? LEASE_HELD : `(${LEASE_HELD}) AND ${DRAFT_GENERATION} = ?`;
    const binds = checkedGeneration === undefined ? leaseHeldBinds(lease) : [...leaseHeldBinds(lease), checkedGeneration];
    const results = await db.batch(
      fenced(db, held, binds, [
        db
          .prepare("INSERT INTO plan_versions (version, published_at, published_by_id, summary, counts, files) VALUES (?, ?, ?, ?, ?, ?)")
          .bind(version, now, by, summary, JSON.stringify({ ...built.counts, money: planHoldsMoney(draft.source) ? 1 : 0, ...(restoredFrom === undefined ? {} : { restoredFrom }) }), JSON.stringify(sizes)),
        db.prepare("UPDATE plan_changes SET version=? WHERE version IS NULL AND id<=?").bind(version, draft.lastChange),
        ...successStatements(db, lease),
        ...invalidateWeatherForPublish(db, now),
      ]),
    );
    const changes = results[2].meta.changes ?? 0;
    const bytes = Object.values(sizes).reduce((n, f) => n + f.bytes, 0);
    log.info("plan.published", { version, pages: built.counts.pages, days: built.counts.days, changes, warnings: built.warnings.length, bytes });
    await copyToFixedKeys(store, version, draft.source, built.files);
    return { status: 200, version, counts: built.counts, warnings: built.warnings, changes };
  } catch (e) {
    if (step === "record" && isFenceRefusal(e)) {
      // Nothing was recorded. Only release this attempt's lease, even if another one has already taken over.
      if (checkedGeneration !== undefined) await releaseLease(db, lease).catch(() => undefined);
      await discard(store, written);
      if (checkedGeneration !== undefined) return triageHeld();
      log.warn("plan.publish_refused", { reason: "lease_lost" });
      return CONCURRENT;
    }
    // The number was taken between the check and the insert: the other publish's row stands; ours lists files no row points at.
    if (step === "record" && /UNIQUE|PRIMARY KEY|constraint/i.test(e instanceof Error ? e.message : String(e))) {
      await releaseLease(db, lease).catch(() => undefined);
      log.warn("plan.publish_refused", { reason: "concurrent" });
      await discard(store, written);
      return CONCURRENT;
    }
    log.error("plan.publish_failed", e, { step });
    await remember(db, { at: now, by_id: by, kind: "failed", step }, lease);
    // Files of an attempt that did not record its version are never served: removed when it is certain no row lists them.
    if (step === "files" || !(await recorded(db, version, written))) await discard(store, written);
    throw e;
  }
}
