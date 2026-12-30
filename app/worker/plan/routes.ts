/**
 * The plan's write routes (roadmap 3.2), under /api/plan and, with the triage token, the same handlers under /api/triage/plan: a person in the
 * app, a script and Claude Code use one path, and every write passes the shared schemas first (worker/plan/collections.ts).
 *
 *   GET    /plan/draft                      the whole draft, the published version, how many changes it is ahead, why the last publish failed (`last_publish_failure`, or null),
 *                                           and the deployment's photo rule (`photo_rule`: open or credited, src/shared/photo-rule.ts)
 *                                           The triage token also gets `day_edits`: what people changed on the days themselves and is not in the plan yet
 *   GET    /triage/plan/draft/triage-status  generation, the Quick Add ids still to fill in (`quickAdds`) with each one's Quick Add line (`quickAddChanges`), how many Quick Adds are unpublished, and the count of
 *                                           unpublished changes that are not the asking run's (`otherUnpublished`), each named in `others`
 *   POST   /triage/plan/quick-adds/filled   { items: [{ id, change, revision }] }: the routine has filled these hand-added options in, each named by its Quick Add line and the
 *                                           row's revision as the routine left it, so their "details coming" mark clears (worker/plan/explore-added.ts); 409 for a row changed since, 404 for a line that is not that option's
 *   PUT    /plan/source                     replace the whole draft (owner, or triage): the importer, the local seed, the tests; with `generation`, only if the draft has not moved
 *   PUT    /plan/items/:id                  { kind, data, base?, base_revision?, quick_add? }: `quick_add` creates only and schedules triage
 *   DELETE /plan/items/:id                  a place only: an item with a status is rejected by a write, never deleted
 *   PUT    /plan/prep-tasks/:id, /plan/prep-tips/:id         { data, base? }: no delete (they have a status)
 *   PUT|DELETE /plan/images/:id, /plan/aliases/:id/:alias, /plan/retired-facts/:pattern
 *   POST   /plan/budget                     { data }: a new budget row;  PUT|DELETE /plan/budget/:rowId
 *   PUT|DELETE /plan/days/:date, /plan/changesets/:id        { data: front matter, body: markdown, base? }
 *   PUT|DELETE /plan/pages/:path, /plan/notes/:path          pages: { data, body, updated? }; notes: { body }
 *   PUT    /plan/order/:collection          { ids }: the whole collection's order (items by kind: hotels, restaurants ...; prep-tasks, prep-tips, budget, images, aliases, retired-facts; an alias is "item/alias")
 *   POST   /plan/check                      build the draft with every check, save nothing
 *   POST   /plan/publish                    { summary?, triage_since? }: check, then store the next numbered version
 *   GET    /plan/versions                   the published versions, and `last_publish_failure`
 *
 * Who: owners and travelers (a follower never gets this far: worker/auth.ts answers 403 for every path they may not reach), and the
 * triage token. The writer is recorded as the account id, or the word `triage`.
 *
 * A row's PUT, a new budget row and a delete are operations when the app's write queue sends them with an idempotency key
 * (worker/idempotency.ts): `putRow` or `deleteRow` writes the receipt in its own batch, its answer made in SQL
 * from what that batch wrote (`answerJson`: the same body this file answers with, revision included). So a PUT whose first attempt was
 * stored but whose answer was lost is answered from its receipt when it is sent again, not refused for the `base` it already moved
 * (roadmap H.9, audit A7); the same key with other content is refused (409), and a stale `base` with no receipt still conflicts.
 */
import { z } from "zod";
import { CSV_FILES, ITEM_COLLECTIONS, ITEM_KIND, emptyTable, type PlanSource } from "../../src/shared/plan/source";
import { isAdmin } from "../auth";
import { markDirty, now as nowIso } from "../db";
import type { App, Ctx } from "../env";
import { BodyTooLarge, err, parse, readAtMost } from "../http";
import { operation, receiptFor } from "../idempotency";
import { log } from "../log";
import { stopEditState } from "../stop-edits";
import { noteWaitingWork, tripData } from "../trip-context";
import { currentLock } from "../triage";
import { planPeopleProblems } from "../../src/shared/plan/people-check";
import { rosterNow } from "../accounts";
import { aliases, budget, changesets, type Coll, days, images, type IsMember, items, notes, pages, prepTasks, prepTips, retiredFacts } from "./collections";
import { markFilled } from "./explore-added";
import { versionView } from "./history";
import { checkDraft, publishPlan, readDraft, readTriageDraftStatus } from "./publish";
import { readFailure } from "./publish-state";
import { forgetPublishedVersion } from "./published";
import { readStamps } from "./stamps";
import { type PhotoRule, photoRuleOf } from "../../src/shared/photo-rule";
import { DRAFT_CHANGED, DraftChanged, PlanStoreError, TRIAGE } from "./store";
import { answerJson, deleteRow, putRow, REMOVED_ANSWER, replaceDraft, setOrder } from "./write";

const writerOf = (c: Ctx): string => (c.req.path.startsWith("/api/triage/") ? TRIAGE : c.get("userId"));
/** A claimed routine identifies itself with its token. A local triage session must name the lock it acquired. */
async function runOf(c: Ctx, by: string): Promise<string | null> {
  if (by !== TRIAGE) return null;
  const claimed = c.get("agentRun");
  if (claimed) return claimed;
  const named = c.req.header("x-triage-run");
  return named && (await currentLock())?.run === named ? named : null;
}
const noStore = { "cache-control": "no-store" };

/** Both ways in: the signed-in member's `/plan/...` and the triage token's `/triage/plan/...`, to one handler. `keyed`: an operation. */
const both = (app: App, method: "GET" | "PUT" | "POST" | "DELETE", path: string, handler: (c: Ctx) => Response | Promise<Response>, keyed = false) =>
  keyed ? app.on(method, [`/plan${path}`, `/triage/plan${path}`], operation(), handler) : app.on(method, [`/plan${path}`, `/triage/plan${path}`], handler);

const PutBody = z
  .object({
    kind: z.string().optional(),
    data: z.record(z.string(), z.unknown()).optional(),
    body: z.string().optional(),
    updated: z.string().optional(),
    /** The `updated_at` the writer last saw of this row: a different one is a 409 with the current row. */
    base: z.string().optional(),
    /** The `revision` the writer last saw of this row (roadmap H.8): checked like `base`, and the safer of the two (two writes in one millisecond share a stamp, never a revision). */
    base_revision: z.number().int().nonnegative().optional(),
    /** The writer saw no such row: one that is there by now is a 409, never overwritten. */
    absent: z.literal(true).optional(),
    quick_add: z.literal(true).optional(),
  })
  .strict();

/** A table's rows, by the name in the address, and the address's key parts. */
const ROUTES: { coll: Coll; key: string; params: string[]; del: boolean }[] = [
  { coll: items, key: "items/:id", params: ["id"], del: true },
  { coll: prepTasks, key: "prep-tasks/:id", params: ["id"], del: false },
  { coll: prepTips, key: "prep-tips/:id", params: ["id"], del: false },
  { coll: images, key: "images/:id", params: ["id"], del: true },
  { coll: budget, key: "budget/:id", params: ["id"], del: true },
  { coll: aliases, key: "aliases/:id/:alias", params: ["id", "alias"], del: true },
  { coll: retiredFacts, key: "retired-facts/:pattern{.+}", params: ["pattern"], del: true },
  { coll: days, key: "days/:date", params: ["date"], del: true },
  { coll: changesets, key: "changesets/:id", params: ["id"], del: true },
  { coll: pages, key: "pages/:path{.+}", params: ["path"], del: true },
  { coll: notes, key: "notes/:path{.+}", params: ["path"], del: true },
];

/** Whether an id is someone on THIS trip's roster, a member or a person who left (roadmap 3.11): what a person field of the plan may name. Another trip's ids are not in it. */
const isMember = (): IsMember => {
  const people = rosterNow().people;
  return (id) => people.has(id);
};

const badKey = (c: Ctx, coll: Coll) => err(c, 400, `The address does not name a row of ${coll.name}`);
const problems = (c: Ctx, list: string[]) => c.json({ error: list.join("; "), problems: list }, 400);

async function put(c: Ctx, coll: Coll, params: string[], addition: boolean): Promise<Response> {
  const [body, bad] = await parse(c, PutBody);
  if (bad) return bad;
  const keys = addition ? null : coll.keyParts(params.map((p) => c.req.param(p) ?? ""));
  if (!addition && !keys) return badKey(c, coll);
  const by = writerOf(c);
  if (body.quick_add && (coll !== items || by === TRIAGE || !QUICK_ADD_KINDS.has(body.kind ?? "") || body.data?.status !== "suggested" || body.base !== undefined || body.base_revision !== undefined)) {
    return err(c, 400, "Quick Add creates a suggested restaurant, hotel, experience or shop");
  }
  const at = nowIso();
  const run = await runOf(c, by);
  // In an operation (a key was sent), the receipt goes in putRow's own batch.
  const op = receiptFor(c);
  let r: Awaited<ReturnType<typeof putRow>>;
  try {
    r = await putRow(tripData(), coll, keys, { kind: body.kind, data: body.data, body: body.body, updated: body.updated }, body.base, by, at, isMember(), body.base_revision, op.statement, { quickAdd: body.quick_add, absent: body.absent, run, photoRule: photoRuleOf(c.env.PHOTO_RULE) });
  } catch (e) {
    // A simultaneous request with this key stored the row first: answer as it did.
    const replay = await op.replay();
    if (replay) return replay;
    log.error("plan.write_failed", e, { part: "row" });
    throw e;
  }
  if (r.status === 400) return problems(c, r.problems);
  if (r.status === 409) {
    // A refusal stores no receipt, so the conditional loser of two simultaneous requests with one key has none of its own: the winner's,
    // if it stored one, is the answer (Q.13, audit R6). Another request under the key is refused as such; no receipt is a genuine conflict.
    const replay = await op.replay();
    if (replay) return replay;
    return c.json({ error: r.error, current: r.current }, 409);
  }
  // Quick Add wakes triage for publication even for hotels. Ordinary photo-bearing additions still wake it for photos.
  if (body.quick_add) noteWaitingWork();
  else if (r.status === 201 && coll === items && by !== TRIAGE && WANTS_PHOTO_KINDS.has(body.kind ?? "")) await markDirty(tripData());
  // A photo a person uploaded waits in the draft (shown to the group at once, worker/plan/photo-uploads.ts): the routine publishes it.
  else if (coll === images && by !== TRIAGE && r.changed !== false && body.data?.permission === "uploaded") await markDirty(tripData());
  // The receipt putRow stored holds this same body (answerJson): a replay answers exactly this.
  return c.json(answerJson(r), r.status);
}

/** The item kinds whose cards show a photo (src/shared/photos.ts: hotels do not). */
const WANTS_PHOTO_KINDS = new Set(["restaurant", "experience", "shop"]);
const QUICK_ADD_KINDS = new Set([...WANTS_PHOTO_KINDS, "hotel"]);

async function remove(c: Ctx, coll: Coll, params: string[]): Promise<Response> {
  const keys = coll.keyParts(params.map((p) => c.req.param(p) ?? ""));
  if (!keys) return badKey(c, coll);
  const by = writerOf(c);
  const at = nowIso();
  const op = receiptFor(c);
  let r: Awaited<ReturnType<typeof deleteRow>>;
  try {
    r = await deleteRow(tripData(), coll, keys, by, at, op.statement, await runOf(c, by));
  } catch (e) {
    const replay = await op.replay();
    if (replay) return replay;
    log.error("plan.write_failed", e, { part: "row" });
    throw e;
  }
  if (r.status === 404) {
    // The row is gone. A simultaneous request with this key may be the one that removed it (this loser read the row after the winner's
    // batch): its receipt is the answer, so the queue sees "done" and not a refusal (Q.17 review of Q.13). No receipt: a genuine 404.
    const replay = await op.replay();
    if (replay) return replay;
    return err(c, 404, "No such row");
  }
  if (r.status === 405) return err(c, 405, r.error);
  if (r.status === 409) {
    // As in `put`: the winner of a simultaneous delete with this key stored the receipt this loser has none of.
    const replay = await op.replay();
    if (replay) return replay;
    return err(c, 409, r.error);
  }
  return c.json(REMOVED_ANSWER);
}

// ---------- the whole plan as a body ----------

const Cells = z.record(z.string(), z.string());
/** A table as `PlanSource` has it (the header is optional, `file` and `present` are ignored: the tables know their own names), or just its rows. */
const Table = z
  .object({ file: z.string().optional(), present: z.boolean().optional(), columns: z.array(z.string()).optional(), rows: z.array(Cells), parseErrors: z.array(z.object({ row: z.number(), message: z.string() })).optional() })
  .strict();
const Doc = z.object({ name: z.string().min(1), data: z.record(z.string(), z.unknown()), body: z.string() }).strict();
const SourceBody = z
  .object({
    items: z.object(Object.fromEntries(ITEM_COLLECTIONS.map((k) => [k, Table.optional()])) as Record<(typeof ITEM_COLLECTIONS)[number], z.ZodOptional<typeof Table>>).strict().optional(),
    prepTasks: Table.optional(),
    prepTips: Table.optional(),
    images: Table.optional(),
    budget: Table.optional(),
    aliases: Table.optional(),
    retiredFacts: Table.optional(),
    days: z.array(Doc).optional(),
    changesets: z.array(Doc).optional(),
    pages: z.array(z.object({ path: z.string().min(1), data: z.record(z.string(), z.unknown()), body: z.string(), updated: z.string().optional() }).strict()).optional(),
    notes: z.array(z.object({ path: z.string().min(1), body: z.string() }).strict()).optional(),
    /** The draft's `generation` (GET /plan/draft) the plan was read at: when sent, the replacement is refused (409 draft_changed) if the draft moved on since. */
    generation: z.string().max(64).optional(),
  })
  .strict();

/** What a whole plan may weigh: a real plan is a few hundred kilobytes of text. */
const MAX_SOURCE_BYTES = 8 * 1024 * 1024;

/** A body's tables as a `PlanSource`: a table left out is empty, and a table with rows is present. */
function sourceOf(b: z.infer<typeof SourceBody>): PlanSource {
  const base = (file: string, t: z.infer<typeof Table> | undefined) => {
    const rows = t?.rows ?? [];
    const columns = t?.columns ?? [...new Set(rows.flatMap((r) => Object.keys(r)))];
    return { ...emptyTable(file, rows.length > 0), columns, rows, parseErrors: t?.parseErrors ?? [] };
  };
  return {
    items: Object.fromEntries(ITEM_COLLECTIONS.map((k) => [k, base(CSV_FILES[k], b.items?.[k])])) as PlanSource["items"],
    prepTasks: base(CSV_FILES.prepTasks, b.prepTasks),
    prepTips: base(CSV_FILES.prepTips, b.prepTips),
    images: base(CSV_FILES.images, b.images),
    budget: base(CSV_FILES.budget, b.budget),
    aliases: base(CSV_FILES.aliases, b.aliases),
    retiredFacts: base(CSV_FILES.retiredFacts, b.retiredFacts),
    days: b.days ?? [],
    changesets: b.changesets ?? [],
    pages: b.pages ?? [],
    notes: b.notes ?? [],
  };
}

/** A record's non-empty cells: a blank cell and a missing one are the same fact. */
const cellsOf = (r: Record<string, string>) => JSON.stringify(Object.entries(r).filter(([, v]) => v !== "").sort(([a], [b]) => a.localeCompare(b)));

/**
 * What the door of a single photo record (`images.check`) says about each photo of an incoming whole plan that is new or differs from the
 * stored draft's. A record the draft already holds as it is passes unchecked, so a plan with an older photo still replaces.
 */
async function newPhotoProblems(source: PlanSource, by: string, photoRule: PhotoRule): Promise<string[]> {
  const stored = new Map((await readDraft(tripData())).source.images.rows.map((r) => [r.id, r]));
  const out: string[] = [];
  for (const row of source.images.rows) {
    const before = stored.get(row.id);
    if (before && cellsOf(before) === cellsOf(row)) continue;
    const checked = images.check([row.id], { data: row }, before ? { data: before } : null, isMember(), { by, photoRule });
    if (!checked.ok) out.push(...checked.problems.map((p) => `images ${row.id}: ${p}`));
  }
  return out;
}

export function registerPlanRoutes(app: App) {
  both(app, "GET", "/draft", async (c) => {
    const db = tripData();
    const { source, version, unpublished, generation } = await readDraft(db);
    // `photo_rule`: which new photos this deployment stores (src/shared/photo-rule.ts), so scripts/images.ts refuses one before uploading it.
    // The assistant writes days: it reads them with the live changes that lie over them (roadmap E.7). The app has those already.
    const live = c.req.path.startsWith("/api/triage/") ? { day_edits: (await stopEditState(db)).stop_edits.filter((e) => !e.applied_at) } : {};
    return c.json({ source, version, unpublished, generation, ...live, last_publish_failure: await readFailure(db), photo_rule: photoRuleOf(c.env.PHOTO_RULE), ...(await readStamps(db)) }, 200, noStore);
  });
  // What this run wrote is its own, not "other" work (the publish makes the same distinction, from the run's starting generation).
  app.get("/triage/plan/draft/triage-status", async (c) => c.json(await readTriageDraftStatus(tripData(), { change: 0, run: await runOf(c, TRIAGE) }), 200, noStore));
  app.post("/triage/plan/quick-adds/filled", async (c) => {
    const item = z.object({ id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/).max(200), change: z.number().int().positive(), revision: z.number().int().nonnegative() }).strict();
    const [body, bad] = await parse(c, z.object({ items: z.array(item).min(1).max(200) }).strict());
    if (bad) return bad;
    const r = await markFilled(tripData(), body.items, nowIso());
    if (r.unknown.length) return c.json({ error: `Not hand-added options, or not the ones this run read: ${r.unknown.join(", ")}`, ...r }, 404);
    if (r.stale.length) return c.json({ error: `Changed since the routine read them, so not marked: ${r.stale.join(", ")}. Read each again and fill in what is still empty`, ...r }, 409);
    return c.json(r);
  });

  both(app, "PUT", "/source", async (c) => {
    if (!c.req.path.startsWith("/api/triage/") && !isAdmin(c)) return err(c, 403, "Only the trip owner can replace the whole plan");
    const declared = Number(c.req.header("content-length") ?? 0);
    if (Number.isFinite(declared) && declared > MAX_SOURCE_BYTES) return err(c, 413, "The plan is too large");
    let json: unknown;
    try {
      json = JSON.parse(new TextDecoder().decode(await readAtMost(c.req.raw.body, MAX_SOURCE_BYTES)));
    } catch (e) {
      return e instanceof BodyTooLarge ? err(c, 413, "The plan is too large") : err(c, 400, "Invalid JSON body");
    }
    const parsed = SourceBody.safeParse(json);
    if (!parsed.success) return problems(c, parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`));
    const source = sourceOf(parsed.data);
    // A person is an account id of THIS trip (or a placeholder): a plan that still names people by display name is refused here, with the field.
    const people = planPeopleProblems(source, isMember());
    if (people.length) return problems(c, people);
    const by = writerOf(c);
    // The photo rule and the uploader checks of `PUT /plan/images/:id` apply to a replacement too: a photo it adds or changes, not one already stored.
    const photos = await newPhotoProblems(source, by, photoRuleOf(c.env.PHOTO_RULE));
    if (photos.length) return problems(c, photos);
    try {
      const { after } = await replaceDraft(tripData(), source, by, nowIso(), parsed.data.generation, await runOf(c, by));
      return c.json({ stored: after });
    } catch (e) {
      if (e instanceof PlanStoreError) return problems(c, e.problems);
      if (e instanceof DraftChanged) {
        log.warn("plan.replace_refused", { reason: "draft_changed", event: "replace" });
        return c.json(DRAFT_CHANGED, 409);
      }
      log.error("plan.write_failed", e, { part: "source" });
      throw e;
    }
  });

  for (const r of ROUTES) {
    both(app, "PUT", `/${r.key}`, (c) => put(c, r.coll, r.params, false), true);
    if (r.del) both(app, "DELETE", `/${r.key}`, (c) => remove(c, r.coll, r.params), true);
  }
  both(app, "POST", "/budget", (c) => put(c, budget, [], true), true);

  both(app, "PUT", "/order/:collection", async (c) => {
    const name = c.req.param("collection") ?? "";
    const itemCollection = (ITEM_COLLECTIONS as readonly string[]).includes(name) ? (name as (typeof ITEM_COLLECTIONS)[number]) : null;
    const others: Record<string, Coll> = { "prep-tasks": prepTasks, "prep-tips": prepTips, budget, images, aliases, "retired-facts": retiredFacts };
    const coll = itemCollection ? items : Object.hasOwn(others, name) ? others[name] : undefined;
    if (!coll) return err(c, 404, `The order of ${name} is not kept: it can be set for ${[...ITEM_COLLECTIONS, ...Object.keys(others)].join(", ")}`);
    const [body, bad] = await parse(c, z.object({ ids: z.array(z.string()).max(5000) }).strict());
    if (bad) return bad;
    try {
      const by = writerOf(c);
      const r = await setOrder(tripData(), coll, itemCollection ? ITEM_KIND[itemCollection] : null, body.ids, by, nowIso(), await runOf(c, by));
      return r.status === 400 ? problems(c, r.problems) : c.json({ changed: r.changed });
    } catch (e) {
      log.error("plan.write_failed", e, { part: "order" });
      throw e;
    }
  });

  both(app, "POST", "/check", async (c) => {
    const { source } = await readDraft(tripData());
    const { ok, errors, warnings, counts } = await checkDraft(c.env, source, nowIso());
    return c.json({ ok, errors, warnings, counts }, 200, noStore);
  });

  both(app, "POST", "/publish", async (c) => {
    let summary: string | null = null;
    let triageSince: string | undefined;
    if ((c.req.header("content-type") ?? "").includes("json")) {
      const [body, bad] = await parse(c, z.object({ summary: z.string().trim().max(500).optional(), triage_since: z.string().regex(/^(0|[1-9]\d{0,14})\.(0|[1-9]\d{0,14})$/).optional() }).strict());
      if (bad) return bad;
      summary = body.summary || null;
      triageSince = body.triage_since;
    }
    const by = writerOf(c);
    if (triageSince !== undefined && by !== TRIAGE) return err(c, 403, "Only triage can publish from a triage starting generation");
    const triage = triageSince === undefined ? undefined : { generation: triageSince, run: await runOf(c, by) };
    const r = await publishPlan(c.env, tripData(), by, summary, nowIso(), undefined, triage);
    forgetPublishedVersion();
    if (r.status === 200) {
      // A person published: the routine translates the new version (roadmap 5.4). A run that publishes translates in the same run.
      if (by !== TRIAGE) await markDirty(tripData());
      return c.json({ version: r.version, counts: r.counts, warnings: r.warnings, changes: r.changes });
    }
    if (r.status === 422) return c.json({ error: "The plan did not pass its checks, so nothing was published", errors: r.errors, warnings: r.warnings, counts: r.counts }, 422);
    if (r.status === 409) return err(c, 409, r.error);
    return err(c, 503, r.error);
  });

  both(app, "GET", "/versions", async (c) => {
    const db = tripData();
    const rows = (await db.prepare("SELECT version, published_at, published_by_id, summary, counts, files FROM plan_versions ORDER BY version DESC").all<Parameters<typeof versionView>[0]>()).results ?? [];
    return c.json({ versions: rows.map(versionView), last_publish_failure: await readFailure(db) }, 200, noStore);
  });
}
