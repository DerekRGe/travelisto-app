/**
 * Discovery (decided 2026-12-10, src/shared/discovery.ts): the routine looks through the trip's own sites to search (the profile's
 * `sources`) and adds a few places and events as suggested options. The Worker holds no model and reads no site: the routine does the
 * reading, and this file keeps the rules a run cannot be trusted to keep by itself, and the facts the app shows afterwards.
 *
 *   GET  /api/triage/discover         -> DiscoverBrief: is it time, the sites, which list that is, the trip's days, the limits, the pages already read
 *   POST /api/triage/discover/check   { candidates } -> { verdicts }: would each be accepted? Asked before the research, so none is wasted.
 *   POST /api/triage/discover         { revision, looked, added } -> { run, looked, added, ids }: the pages read and the options found on them
 *
 * A found option reaches the draft ONLY through the report, and only when the whole report passes. The report carries each option's
 * row; the Worker checks it with the plan's own schema (worker/plan/collections.ts) and against the rules here, and then writes the
 * rows, their lines in the change log, where each was found, the pages read and the run in ONE batch (one transaction in the trip's
 * database). So there is no moment when an option the rules refuse is in the draft, whatever happens to the run. A report is refused
 * whole when any option breaks a rule: one already in the plan under the same name and place (in any state, a rejected one too), an
 * event dated outside the trip, a page that is not part of one of the trip's sites, a list the site was not given for, more options or
 * more pages than the limits, or a row the plan's schema refuses.
 *
 * That batch is fenced (worker/plan/store.ts `fenced`): it is stored only if the trip's profile, the draft and the discovery tables are
 * still as they were read for the checks. A site an owner removed, a row another writer added or another report recorded in between
 * refuses the batch, and the report is checked again from the start. The limits therefore hold for reports that arrive together.
 *
 * What is recorded (migration 0101): the run, each found option with its source and page, and the pages read, which is the routine's
 * memory. Nothing a page says is kept, and nothing here is logged but counts.
 *
 * When it is time: the trip has sites, is not over, and they were last looked through (or tried) a day ago or more, or the list is one
 * no run has looked through (an owner changed it). A report names the list it looked through (`revision`), so a run that was already
 * reading when an owner changed the list does not mark the new list as done. `waitingWork` (worker/triage.ts) counts it as `discover`,
 * so the trip appears in the routine's queue.
 */
import { tripToday } from "../src/shared/deadline";
import {
  DISCOVER_EVERY_MS,
  DISCOVER_MEMORY_MAX,
  DISCOVER_PAGES_PER_SOURCE,
  DISCOVER_QUIET_MS,
  DISCOVER_RUN_CAP,
  DISCOVER_SOURCE_CAP,
  DiscoverCheckBody,
  DiscoverReportBody,
  type NamedOption,
  sameOption,
  pageOnSource,
  sourcesRevision,
  type DiscoverBrief,
  type DiscoverCandidate,
  type DiscoverReason,
  type DiscoverVerdict,
} from "../src/shared/discovery";
import { PROFILE_KEY, readProfile } from "../src/shared/trip-profile";
import { DISCOVER_ITEM_KINDS, normaliseSourceUrl, sourceKindOfItem, type DiscoverItemKind, type TripSource } from "../src/shared/trip-sources";
import { tripSettings } from "../src/shared/trip-settings";
import type { z } from "zod";
import { rosterNow } from "./accounts";
import { all, getMeta, metaStmt, newId, now } from "./db";
import type { App, Ctx } from "./env";
import { parse } from "./http";
import { log } from "./log";
import { items, type View } from "./plan/collections";
import { DRAFT_GENERATION, fenced, isFenceRefusal, TRIAGE } from "./plan/store";
import { addStatements } from "./plan/write";
import { tripData } from "./trip-context";

const noStore = { "cache-control": "no-store" } as const;
const DONE = "discover_done_at";
const TRIED = "discover_tried_at";
/** Set when an owner saves a different list of sites to search (worker/trip-profile.ts). */
export const DISCOVER_DIRTY = "discover_dirty_at";
/** Which list of sites (`sourcesRevision`) the last report looked through, and which one the last run that let go without a report had. */
const DONE_REV = "discover_done_rev";
const TRIED_REV = "discover_tried_rev";
/** Moves on with every recorded report: part of the fence, so two reports are never both judged against the same tables. */
const SEQ = "discover_seq";
const STATE_KEYS = [PROFILE_KEY, DONE, TRIED, DISCOVER_DIRTY, DONE_REV, TRIED_REV, SEQ] as const;
const STATE_SQL = `SELECT key, value FROM meta WHERE key IN (${STATE_KEYS.map(() => "?").join(",")})`;
/** How many times a report is checked again when the tables moved under it, before the run is asked to send it again. */
const ATTEMPTS = 4;

// ---------- when it is time ----------
interface State {
  due: boolean;
  reason: DiscoverReason;
  sources: TripSource[];
  doneAt: string | null;
  /** Which list `sources` is. */
  revision: string;
  /** When an owner last saved a different list, or null. */
  dirtyAt: string | null;
  /** The stored profile and the report counter, exactly as read: what a report's batch is fenced by. */
  profileJson: string | null;
  seq: string;
}

function stateOf(rows: readonly { key: string; value: string }[], t: number): State {
  const meta = new Map(rows.map((r) => [r.key, r.value]));
  const get = (k: (typeof STATE_KEYS)[number]) => meta.get(k) ?? null;
  const profileJson = get(PROFILE_KEY);
  const sources = readProfile(profileJson)?.sources ?? [];
  const revision = sourcesRevision(sources);
  const done = get(DONE);
  const dirty = get(DISCOVER_DIRTY);
  const answer = (due: boolean, reason: DiscoverReason): State => ({ due, reason, sources, doneAt: done, revision, dirtyAt: dirty, profileJson, seq: get(SEQ) ?? "0" });
  if (!sources.length) return answer(false, "no_sources");
  if (tripToday() > tripSettings().dates.windowEnd) return answer(false, "trip_over");
  const last = [done, get(TRIED)].filter((x): x is string => !!x).sort().at(-1);
  if (!last) return answer(true, "first");
  // A list no run has looked through, or let go of: an owner changed it. It is picked up once it has been left alone for a moment.
  const unseen = revision !== get(DONE_REV) && revision !== get(TRIED_REV);
  if (unseen && (!dirty || t - Date.parse(dirty) >= DISCOVER_QUIET_MS)) return answer(true, "sources_changed");
  if (t - Date.parse(last) >= DISCOVER_EVERY_MS) return answer(true, "daily");
  return answer(false, "not_due");
}

/** When a run last recorded a look through this trip's sites (a report, not a run that let go), or null: shown beside the owner's list (roadmap O.10g). */
export const discoverLookedAt = (db: D1Database): Promise<string | null> => getMeta(db, DONE);

/** Is it time to look through this trip's sites, and why (or why not)? */
export async function discoverState(db: D1Database, t = Date.now()): Promise<State> {
  return stateOf(await all<{ key: string; value: string }>(db, STATE_SQL, ...STATE_KEYS), t);
}

/**
 * A run let go of the trip while its sites were due: whether or not it looked, they are not due again for a day (or until an owner
 * changes the list). Without this a run that cannot finish the search would be started again every few minutes. `lockAt`: when the run
 * took the trip. A list an owner saved after that is one the run may never have read, so it stays due for the next run.
 */
export async function noteDiscoverTried(db: D1Database, lockAt: string): Promise<void> {
  try {
    const state = await discoverState(db);
    if (!state.due || (state.dirtyAt && state.dirtyAt > lockAt)) return;
    await db.batch([metaStmt(db, TRIED, now()), metaStmt(db, TRIED_REV, state.revision)]);
  } catch (e) {
    log.error("db.write_failed", e, { part: "discover_tried" });
  }
}

// ---------- the rules ----------
interface PlanRow {
  id: string;
  kind: string;
  status: string | null;
  data: string;
}
const dataOf = (r: PlanRow): Record<string, unknown> => {
  try {
    return JSON.parse(r.data) as Record<string, unknown>;
  } catch {
    return {};
  }
};
const text = (v: unknown) => (typeof v === "string" ? v : "");
const marks = (n: number) => (n ? Array.from({ length: n }, () => "?").join(",") : "NULL");

/**
 * What the rules are judged against, read in ONE batch so every part is of the same moment: the trip's sites, every option the plan
 * holds, what recent runs already added and read, and where the draft and the discovery tables stand (the fence). `ask`: the ids and
 * pages a report names, looked up among all rows, not only recent ones.
 */
async function rulebook(db: D1Database, t: number, ask: { ids: string[]; pages: string[] } = { ids: [], pages: [] }) {
  const since = new Date(t - DISCOVER_EVERY_MS + 4 * 3_600_000).toISOString(); // "this run": the last 20 hours
  const r = await db.batch([
    db.prepare(STATE_SQL).bind(...STATE_KEYS),
    // Oldest first: of two rows with one name and place, the one written first is the option and the later one the duplicate.
    db.prepare(`SELECT id, kind, status, data FROM plan_items WHERE kind IN (${marks(DISCOVER_ITEM_KINDS.length)}) ORDER BY rowid`).bind(...DISCOVER_ITEM_KINDS),
    db.prepare("SELECT item_id, source_url FROM discovery_items WHERE found_at >= ?").bind(since),
    db.prepare("SELECT url, source_url FROM discovery_pages WHERE looked_at >= ?").bind(since),
    db.prepare(`SELECT ${DRAFT_GENERATION} AS generation`),
    db.prepare(`SELECT id FROM plan_items WHERE id IN (${marks(ask.ids.length)})`).bind(...ask.ids),
    db.prepare(`SELECT item_id, page_url FROM discovery_items WHERE item_id IN (${marks(ask.ids.length)})`).bind(...ask.ids),
    db.prepare(`SELECT url, source_url FROM discovery_pages WHERE url IN (${marks(ask.pages.length)})`).bind(...ask.pages),
  ]);
  const rowsOf = <T>(i: number) => (r[i].results ?? []) as T[];
  const state = stateOf(rowsOf<{ key: string; value: string }>(0), t);
  const options = rowsOf<PlanRow>(1).map((row) => {
    const d = dataOf(row);
    return { id: row.id, kind: row.kind, name: text(d.name_en), city: text(d.city) };
  });
  return {
    state,
    sources: state.sources,
    options,
    recent: rowsOf<{ item_id: string; source_url: string }>(2),
    recentPages: rowsOf<{ url: string; source_url: string }>(3),
    generation: String(rowsOf<{ generation: string }>(4)[0]?.generation ?? "0.0"),
    planIds: new Set(rowsOf<{ id: string }>(5).map((x) => x.id)),
    foundOn: new Map(rowsOf<{ item_id: string; page_url: string }>(6).map((x) => [x.item_id, x.page_url])),
    remembered: new Map(rowsOf<{ url: string; source_url: string }>(7).map((x) => [x.url, x.source_url])),
  };
}
type Rulebook = Awaited<ReturnType<typeof rulebook>>;

/** Judge candidates in order, each against the plan, what recent runs added, and the candidates before it. `id`: the row's id, in a report. */
function judge(book: Rulebook, candidates: readonly (DiscoverCandidate & { id?: string })[]): DiscoverVerdict[] {
  const { windowStart, windowEnd } = tripSettings().dates;
  const perSource = new Map<string, number>();
  for (const r of book.recent) perSource.set(r.source_url, (perSource.get(r.source_url) ?? 0) + 1);
  let total = book.recent.length;
  const taken: (NamedOption & { id: string })[] = [...book.options];
  return candidates.map((c): DiscoverVerdict => {
    const source = book.sources.find((s) => s.url === c.source);
    if (!source) return { ok: false, why: "unknown_source", detail: `${c.source} is not one of the trip's sites to search` };
    if (!pageOnSource(c.page, source.url)) return { ok: false, why: "wrong_site", detail: `${c.page} is not a page of ${source.url}` };
    const list = sourceKindOfItem(c.kind);
    if (!list || !source.kinds.includes(list)) return { ok: false, why: "kind_not_wanted", detail: `the owner did not give ${source.url} for ${c.kind} options` };
    const same = taken.find((o) => sameOption(o, c));
    if (same) return { ok: false, why: "duplicate", detail: `the plan already has it as ${same.id}` };
    if (c.date && (c.date < windowStart || c.date > windowEnd)) return { ok: false, why: "outside_dates", detail: `${c.date} is outside the trip (${windowStart} to ${windowEnd})` };
    if ((perSource.get(source.url) ?? 0) >= DISCOVER_SOURCE_CAP) return { ok: false, why: "source_cap", detail: `a run adds at most ${DISCOVER_SOURCE_CAP} from one site` };
    if (total >= DISCOVER_RUN_CAP) return { ok: false, why: "run_cap", detail: `a run adds at most ${DISCOVER_RUN_CAP}` };
    perSource.set(source.url, (perSource.get(source.url) ?? 0) + 1);
    total++;
    taken.push({ id: c.id ?? "another candidate in this list", kind: c.kind, name: c.name, city: c.city });
    return { ok: true };
  });
}

// ---------- the report ----------
type Refusal = Exclude<DiscoverVerdict, { ok: true }>["why"] | "not_an_option" | "invalid_row" | "page_cap";
const refusal = (c: Ctx, why: Refusal, problems: string[]) => {
  log.info("discover.refused", { reason: why }, { outcome: "rejected" });
  return c.json({ error: `Nothing was recorded and no option was added. ${problems.join("; ")}. Correct the file (take out what is refused) and send it again.`, code: why, problems }, 400, noStore);
};

type Report = z.infer<typeof DiscoverReportBody>;
const ID = /^[a-z0-9][a-z0-9-]{0,99}$/;

/**
 * Check one report against the tables as they are now and store it. "again": the tables moved between the read and the write (the fence
 * refused the batch), so nothing was stored and the report is to be checked again. `planRun`: the run its rows are logged under in the
 * draft's change log (null for the operator's token), so the run's own publish counts them as its work.
 */
async function record(c: Ctx, db: D1Database, body: Report, run: string, planRun: string | null): Promise<Response | "again"> {
  const t = Date.now();
  const at = new Date(t).toISOString();
  const ids = body.added.map((a) => text(a.data.id));
  const book = await rulebook(db, t, { ids: ids.filter((id) => ID.test(id)), pages: body.added.map((a) => a.page) });

  // Every page read is part of one of the trip's sites, and a run reads only so many on one site.
  const sourceOfPage = new Map<string, string>();
  for (const p of body.looked) {
    const source = book.sources.find((s) => s.url === p.source);
    if (!source) return refusal(c, "unknown_source", [`${p.source} is not one of the trip's sites to search`]);
    if (!pageOnSource(p.url, source.url)) return refusal(c, "wrong_site", [`${p.url} is not a page of ${source.url}`]);
    sourceOfPage.set(p.url, source.url);
  }
  const pagesRead = new Map<string, Set<string>>();
  for (const p of [...book.recentPages.map((x) => [x.url, x.source_url] as const), ...sourceOfPage]) pagesRead.set(p[1], (pagesRead.get(p[1]) ?? new Set()).add(p[0]));
  const overPages = [...new Set(sourceOfPage.values())].filter((s) => (pagesRead.get(s)?.size ?? 0) > DISCOVER_PAGES_PER_SOURCE);
  if (overPages.length) return refusal(c, "page_cap", overPages.map((s) => `${s}: ${pagesRead.get(s)?.size} pages read, and a run reads at most ${DISCOVER_PAGES_PER_SOURCE} on one site`));

  // Each found option is a new row for the draft, found on a page that was read on one of the trip's sites.
  const isMember = (id: string) => rosterNow().people.has(id);
  const fresh: (DiscoverCandidate & { id: string; view: View })[] = [];
  const notOptions: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const [i, a] of body.added.entries()) {
    const id = ids[i];
    const given = (k: string) => a.data[k] !== undefined && a.data[k] !== "";
    const source = sourceOfPage.get(a.page) ?? book.remembered.get(a.page);
    const page = given("source_url") ? normaliseSourceUrl(text(a.data.source_url)) : null;
    if (!ID.test(id)) notOptions.push(`added[${i}]: data.id is the new row's id, in kebab-case`);
    else if (seen.has(id)) notOptions.push(`${id}: listed twice`);
    // Sent again after it was recorded (the answer was lost): it is there, and is not added or counted twice.
    else if (book.foundOn.get(id) === a.page) continue;
    else if (book.planIds.has(id)) notOptions.push(`${id}: the draft already has a row with this id; a found option is a new row`);
    else if ((given("status") && a.data.status !== "suggested") || (given("suggested_by") && a.data.suggested_by !== TRIAGE)) notOptions.push(`${id}: a found option is status=suggested and suggested_by=${TRIAGE} (leave both out)`);
    else if (page && (!page.ok || page.url !== a.page)) notOptions.push(`${id}: its source_url is the page it was found on (${a.page}); leave it out`);
    else if (!source) notOptions.push(`${id}: ${a.page} is not among the pages read (looked)`);
    else {
      const checked = items.check([id], { kind: a.kind, data: { ...a.data, id, status: "suggested", suggested_by: TRIAGE, source_url: a.page } }, null, isMember);
      if (!checked.ok) invalid.push(...checked.problems.map((p) => `${id}: ${p}`));
      else {
        const d = checked.view.data ?? {};
        fresh.push({ id, view: checked.view, kind: a.kind, name: text(d.name_en), city: text(d.city), date: text(d.date) || undefined, page: a.page, source });
      }
    }
    seen.add(id);
  }
  if (notOptions.length) return refusal(c, "not_an_option", notOptions);
  if (invalid.length) return refusal(c, "invalid_row", invalid);
  const verdicts = judge(book, fresh);
  const refused = verdicts.flatMap((v, i) => (v.ok ? [] : [{ why: v.why, line: `${fresh[i].id}: ${v.detail}` }]));
  if (refused.length) return refusal(c, refused[0].why, refused.map((r) => r.line));

  // One batch: the rows and their log lines, where each was found, the pages, the run and the look, or none of it. Stored only if the
  // profile (the sites), the draft (no row added since) and the discovery tables (no other report since) are as they were read above.
  const held = `((SELECT value FROM meta WHERE key = ?) IS ?) AND (${DRAFT_GENERATION}) = ? AND COALESCE((SELECT value FROM meta WHERE key = ?), '0') = ?`;
  const statements = fenced(db, held, [PROFILE_KEY, book.state.profileJson, book.generation, SEQ, book.state.seq], [
    ...fresh.flatMap((x) => [
      ...addStatements(db, items, [x.id], x.view, TRIAGE, at, at, planRun),
      db.prepare("INSERT INTO discovery_items (item_id, run_id, kind, source_url, page_url, found_at) VALUES (?,?,?,?,?,?)").bind(x.id, run, x.kind, x.source, x.page, at),
    ]),
    ...[...sourceOfPage].map(([url, source]) =>
      db.prepare("INSERT INTO discovery_pages (url, source_url, first_at, looked_at) VALUES (?,?,?,?) ON CONFLICT(url) DO UPDATE SET looked_at=excluded.looked_at, source_url=excluded.source_url").bind(url, source, at, at),
    ),
    // The memory keeps its newest pages only.
    db.prepare("DELETE FROM discovery_pages WHERE url NOT IN (SELECT url FROM discovery_pages ORDER BY looked_at DESC LIMIT ?)").bind(DISCOVER_MEMORY_MAX),
    // After the rows above: the run's count of options is the rows this database holds for it, never a number a report claims.
    db
      .prepare(
        "INSERT INTO discovery_runs (id, at, looked, added) VALUES (?,?,?,(SELECT COUNT(*) FROM discovery_items WHERE run_id=?)) ON CONFLICT(id) DO UPDATE SET looked=looked+excluded.looked, added=excluded.added",
      )
      .bind(run, at, sourceOfPage.size, run),
    metaStmt(db, DONE, at),
    metaStmt(db, DONE_REV, body.revision),
    metaStmt(db, SEQ, String(Number(book.state.seq) + 1)),
  ]);
  try {
    await db.batch(statements);
  } catch (e) {
    if (isFenceRefusal(e)) return "again";
    throw e;
  }
  log.info("discover.reported", { looked: sourceOfPage.size, added: fresh.length });
  return c.json({ run, looked: sourceOfPage.size, added: fresh.length, ids: fresh.map((x) => x.id) }, 200, noStore);
}

// ---------- the routine's routes ----------
/** `lockRun`: the run that holds this trip's lock now, or null (worker/triage.ts `currentLock`), for a session that names its run. */
export function registerDiscoveryRoutes(app: App, lockRun: () => Promise<string | null>) {
  app.get("/triage/discover", async (c) => {
    const db = tripData();
    const state = await discoverState(db);
    const pages = state.sources.length ? await all<{ url: string; source_url: string }>(db, "SELECT url, source_url FROM discovery_pages ORDER BY looked_at DESC LIMIT ?", DISCOVER_MEMORY_MAX) : [];
    const looked: Record<string, string[]> = {};
    for (const p of pages) (looked[p.source_url] ??= []).push(p.url);
    const { windowStart, windowEnd } = tripSettings().dates;
    const brief: DiscoverBrief = {
      due: state.due,
      reason: state.reason,
      last_done_at: state.doneAt,
      sources: state.sources,
      revision: state.revision,
      dates: { start: windowStart, end: windowEnd },
      caps: { per_run: DISCOVER_RUN_CAP, per_source: DISCOVER_SOURCE_CAP, pages_per_source: DISCOVER_PAGES_PER_SOURCE },
      looked,
    };
    return c.json(brief, 200, noStore);
  });

  app.post("/triage/discover/check", async (c) => {
    const [body, bad] = await parse(c, DiscoverCheckBody);
    if (bad) return bad;
    const verdicts = judge(await rulebook(tripData(), Date.now()), body.candidates);
    return c.json({ verdicts: body.candidates.map((x, i) => ({ name: x.name, ...verdicts[i] })) }, 200, noStore);
  });

  app.post("/triage/discover", async (c) => {
    const [body, bad] = await parse(c, DiscoverReportBody);
    if (bad) return bad;
    // The run, as the plan's own routes name it (worker/plan/routes.ts): a claimed run's token says, a local session names the lock it holds.
    const named = c.req.header("x-triage-run");
    const planRun = (c.get("agentRun") as string | null) ?? (named && (await lockRun()) === named ? named : null);
    const run = planRun ?? newId("dr");
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const answer = await record(c, tripData(), body, run, planRun);
      if (answer !== "again") return answer;
    }
    log.info("discover.refused", { reason: "changed" }, { outcome: "rejected" });
    return c.json({ error: "The plan or the list of sites kept changing while the report was being recorded, so nothing was recorded. Send it again.", code: "changed" }, 409, noStore);
  });
}
