/**
 * The recovery rehearsal (roadmap 1.7): the drill that proves a trip can be brought back from what the operator tools make.
 * It replaces the single-trip drill that exported a D1 database with wrangler; a trip's data now lives in its own Durable
 * Object, so the rehearsal is the real procedure of docs/hosting/trip-database.md, run against the real Worker in the Node
 * harness (each trip's database is the stand-in over node:sqlite; worker/trip-db/admin.test.ts runs the same tools in workerd):
 *
 *   1. seed a trip with a row in every table that holds people's work, its files in R2 under trips/<id>/;
 *   2. export it with the command line, and take a daily backup;
 *   3. restore the export into a NEW trip id, copy the files across, and check row counts per table and what a person sees;
 *   4. destroy the original (as only a test may), restore it from the R2 backup into its own id, and check the same again.
 *
 * Which tables are seeded is classified here against worker/table-homes.ts (the one list of where each table lives): every
 * table of a trip database is either seeded (KEPT: people's work, or whose loss changes behaviour) or listed REBUILT
 * with a reason; a migration that adds a table fails the classification test until it is placed.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { run } from "../scripts/trip-db";
import { fixtureSettings } from "../src/test/trip-settings";
import worker from "./index";
import { TABLE_HOMES } from "./table-homes";
import { tripAdmin } from "./trip-db/remote-d1";
import { ADMIN_EMAIL as SEEDED_ADMIN, ADMIN_TOKEN, createHarness, FIXTURE_TRIP, type Harness, USERS } from "./test-harness";

const people = Object.entries(USERS).map(([email, v]) => ({ email, family: typeof v !== "string" }));
const ADMIN_EMAIL = () => SEEDED_ADMIN;
const TRAVELER = people.find((p) => !p.family)!.email;
const FAMILY = people.find((p) => p.family)!.email;
const OUTSIDER = "outsider@example.com";
const t = "2026-11-03T00:00:00Z";

/** One or more rows per table. A row that points at another (a refund at its booking) uses the ids below. */
const KEPT: Record<string, string[]> = {
  booking_reports: [`INSERT INTO booking_reports (id,target_id,user_id,provider,confirmation_ref,cost,currency,created_at) VALUES ('br-1','tw-rehearsal','seed-alex','Test Air','REHEARSAL-REF',1234.5,'XXX','${t}')`],
  booking_events: [`INSERT INTO booking_events (booking_id,action,by_user_id,before,at) VALUES ('br-1','edited','seed-alex','{}','${t}')`],
  booking_refunds: [`INSERT INTO booking_refunds (id,booking_id,status,amount,currency,amount_local,user_id,created_at) VALUES ('rf-1','br-1','pending',100,'XXX',100,'seed-alex','${t}')`],
  attachments: [`INSERT INTO attachments (id,target_id,user_id,filename,content_type,size,r2_key,created_at) VALUES ('at-1','tw-rehearsal','seed-alex','ticket.pdf','application/pdf',0,'attachments/at-1','${t}')`],
  // The links and files given to the trip for planning (roadmap 5.6): the file is one of the objects copied by hand below.
  resources: [
    `INSERT INTO resources (id,kind,url,title,note,added_by_id,created_at) VALUES ('rs-link','link','https://video.example.test/playlist',NULL,'Two playlists','seed-alex','${t}')`,
    `INSERT INTO resources (id,kind,title,file_key,content_type,size,added_by_id,created_at) VALUES ('rs-file','file','budget.csv','resources/rs-file-budget.csv','text/csv',0,'seed-alex','${t}')`,
  ],
  // The documents prepared for the travelers (roadmap F.1): a title per language, a file in one; the file is copied by hand below.
  documents: [`INSERT INTO documents (id,audience,audience_ids,topic,position,added_by_id,created_at,updated_at) VALUES ('doc-1','named','["seed-blair"]','packing',0,'seed-alex','${t}','${t}')`],
  document_files: [
    `INSERT INTO document_files (document_id,lang,title,file_key,content_type,size,version,updated_at,updated_by_id) VALUES ('doc-1','en','Packing guide','documents/doc-1/en-v2-a-1.pdf','application/pdf',0,2,'${t}','seed-alex')`,
    `INSERT INTO document_files (document_id,lang,title,version,updated_at,updated_by_id) VALUES ('doc-1','es-MX','Guía de equipaje',0,'${t}','seed-alex')`,
  ],
  journal_posts: [
    `INSERT INTO journal_posts (id,author,author_id,trip_date,body,travelers_only,created_at) VALUES ('j-open','Alex','seed-alex','2027-02-10','Open post',0,'${t}')`,
    `INSERT INTO journal_posts (id,author,author_id,trip_date,body,travelers_only,created_at) VALUES ('j-private','Alex','seed-alex','2027-02-10','Travelers only post',1,'${t}')`,
  ],
  journal_photos: [
    `INSERT INTO journal_photos (id,post_id,r2_key,content_type,size,created_at) VALUES ('ph-open','j-open','journal/j-open/ph-open','image/webp',0,'${t}')`,
    `INSERT INTO journal_photos (id,post_id,r2_key,content_type,size,created_at) VALUES ('ph-private','j-private','journal/j-private/ph-private','image/webp',0,'${t}')`,
  ],
  journal_post_items: [`INSERT INTO journal_post_items (post_id,item_id,item_kind,item_name) VALUES ('j-open','tw-rehearsal','experience','Rehearsal sight')`],
  journal_reactions: [`INSERT INTO journal_reactions (post_id,user_id,name,reaction,created_at) VALUES ('j-open','seed-mum','','heart','${t}')`],
  journal_replies: [`INSERT INTO journal_replies (id,post_id,author,author_id,role,body,created_at) VALUES ('jr-1','j-open','','seed-mum','family','Looks great','${t}')`],
  journal_seen: [`INSERT INTO journal_seen (user_id,feed_at,updated_at) VALUES ('seed-alex','${t}','${t}')`],
  expenses: [`INSERT INTO expenses (id,paid_by_id,amount,currency,description,category,date,split_ids,shares_by_id,created_by_id,created_at) VALUES ('ex-1','seed-alex',50,'XXX','Lunch','food','2027-02-10','["seed-alex","seed-blair"]','{"seed-alex":30,"seed-blair":20}','seed-alex','${t}')`],
  expense_receipts: [`INSERT INTO expense_receipts (user_id,revision,expense_id,method,payload_hash,created_at) VALUES ('seed-alex','rev-1','ex-1','PUT','hash','${t}')`],
  expense_tombstones: [`INSERT INTO expense_tombstones (id,version,deleted_by_id,deleted_at) VALUES ('ex-gone',2,'seed-alex','${t}')`],
  spend_prompt_dismissals: [`INSERT INTO spend_prompt_dismissals (user_id,item_id,reason,created_at) VALUES ('seed-alex','tw-rehearsal','covered','${t}')`],
  price_quotes: [`INSERT INTO price_quotes (id,target_id,user_id,amount,currency,basis,created_at) VALUES ('pq-1','tw-rehearsal','seed-alex',900,'XXX','per night','${t}')`],
  fx_rates: [`INSERT INTO fx_rates (date,rate_date,aud,usd,cad,source,fetched_at) VALUES ('2027-02-10','2027-02-10',4.66,6.7,4.7,'ecb','${t}')`],
  fx_days: [`INSERT INTO fx_days (date,rate_date,rates,source,fetched_at) VALUES ('2027-02-10','2027-02-10','{"AUD":4.66,"USD":6.7}','ecb','${t}')`],
  backlog: [`INSERT INTO backlog (id,type,title,created_by_id,created_at,status,updated_at) VALUES ('bl-1','idea','Rehearsal idea','seed-alex','${t}','new','${t}')`],
  votes: [`INSERT INTO votes (target_id,user_id,value,updated_at) VALUES ('tw-rehearsal','seed-alex',1,'${t}')`],
  comments: [`INSERT INTO comments (id,target_id,user_id,body,created_at) VALUES ('cm-1','tw-rehearsal','seed-alex','A comment','${t}')`],
  approvals: [`INSERT INTO approvals (changeset_id,user_id,decision,created_at) VALUES ('2026-11-02-01','seed-alex','approve','${t}')`],
  proposal_outcomes: [`INSERT INTO proposal_outcomes (changeset_id,first_seen_at,outcome,closed_at,recorded_at) VALUES ('2026-11-02-01','${t}','passed-by-all','${t}','${t}')`],
  checklist: [`INSERT INTO checklist (item_id,user_id,done,updated_at) VALUES ('prep-1','seed-alex',1,'${t}')`],
  prep_custom: [`INSERT INTO prep_custom (id,topic,title,who,created_by_id,created_at) VALUES ('pc-1','packing','Pack the adapter','me','seed-alex','${t}')`],
  prep_overrides: [`INSERT INTO prep_overrides (task_id,scope,user_id,state,set_by_id,set_at) VALUES ('prep-1','me','seed-alex','skip','seed-alex','${t}')`],
  item_owners: [`INSERT INTO item_owners (item_id,owner_id,set_by_id,set_at) VALUES ('tw-rehearsal','ghost:Blake','seed-alex','${t}')`],
  booking_parties: [`INSERT INTO booking_parties (item_id,traveler_ids,set_by_id,set_at) VALUES ('tw-rehearsal','["seed-alex"]','seed-alex','${t}')`],
  stop_orders: [`INSERT INTO stop_orders (date,stop_keys,set_by_id,set_at) VALUES ('2027-02-10','["a","b"]','seed-alex','${t}')`],
  stop_edits: [`INSERT INTO stop_edits (id,date,action,stop_key,note,set_by_id,set_at) VALUES ('se-1','2027-02-10','note','2027-02-10~a','Go early','seed-alex','${t}')`],
  stop_outcomes: [`INSERT INTO stop_outcomes (stop_key,outcome,set_by_id,set_at) VALUES ('2027-02-10~a','done','seed-alex','${t}')`],
  checkins: [`INSERT INTO checkins (id,at,user_id,date,stop_key,traveler_ids) VALUES ('ci-1','${t}','seed-alex','2027-02-10','2027-02-10~a','[]')`],
  availability: [`INSERT INTO availability (id,user_id,date,start_time,end_time,reason,created_at,updated_at) VALUES ('av-1','seed-alex','2027-02-10','09:00','12:00','Work','${t}','${t}')`],
  photo_requests: [`INSERT INTO photo_requests (id,item_id,status,file,reason,requested_by_id,created_at) VALUES ('pr-1','tw-rehearsal','open','0123456789ab','Wrong place','seed-alex','${t}')`],
  wrap_up_days: [`INSERT INTO wrap_up_days (user_id,date,state,at) VALUES ('seed-alex','2027-02-10','done','${t}')`],
  family_members: [`INSERT INTO family_members (id,invitee_email,invitee_name,status,added_by_id,created_at,updated_at) VALUES ('fm-1','dana@example.test','Dana','active','seed-alex','${t}','${t}')`],
  family_events: [`INSERT INTO family_events (id,member_id,invitee_email,invitee_name,action,by_user_id,at) VALUES ('fe-1','fm-1','dana@example.test','Dana','added','seed-alex','${t}')`],
  access_revocations: [`INSERT INTO access_revocations (email,requested_at) VALUES ('gone@example.test','${t}')`],
  user_prefs: [`INSERT INTO user_prefs (user_id,lang,updated_at) VALUES ('seed-alex','en','${t}')`],
  // The routine's memory of the trip's sites to search: losing it re-reads every page and forgets which options were found.
  discovery_runs: [`INSERT INTO discovery_runs (id,at,looked,added) VALUES ('run-1','${t}',4,1)`],
  discovery_items: [`INSERT INTO discovery_items (item_id,run_id,kind,source_url,page_url,found_at) VALUES ('found-cafe','run-1','restaurant','https://guide.example.org','https://guide.example.org/eat/cafe','${t}')`],
  discovery_pages: [`INSERT INTO discovery_pages (url,source_url,first_at,looked_at) VALUES ('https://guide.example.org/eat/cafe','https://guide.example.org','${t}','${t}')`],
  user_seen: [`INSERT INTO user_seen (user_id,what,seen_at) VALUES ('seed-alex','approvals','${t}')`],
  notify_prefs: [`INSERT INTO notify_prefs (user_id,kind,enabled,channel,updated_at) VALUES ('seed-alex','all',1,'auto','${t}')`],
  notify_zone: [`INSERT INTO notify_zone (user_id,tz,updated_at) VALUES ('seed-alex','Etc/UTC','${t}')`],
  push_subscriptions: [`INSERT INTO push_subscriptions (endpoint,user_id,p256dh,auth,created_at) VALUES ('https://push.example.test/rehearsal','seed-alex','key','auth','${t}')`],
  // The record of what was already sent: restored empty, every reminder would go out a second time.
  notify_log: [`INSERT INTO notify_log (dedupe,user_id,kind,title,status,created_at,sent_at) VALUES ('approval:open:2026-11-02-01','seed-alex','approval','New proposal','sent','${t}','${t}')`],
  notify_marks: [`INSERT INTO notify_marks (mark,at) VALUES ('prep:prep-1:${TRAVELER}','${t}')`],
  inbound_emails: [`INSERT INTO inbound_emails (id,user_id,subject,received_at) VALUES ('em-1','seed-alex','Your booking','${t}')`],
  pending_r2_deletions: [`INSERT INTO pending_r2_deletions (r2_key,attachment_id,created_at,not_before) VALUES ('attachments/at-old','at-old','${t}','2099-01-01T00:00:00Z')`],
  change_events: [`INSERT INTO change_events (at,user_id,entity,entity_id,action,before) VALUES ('${t}','seed-alex','comment','cm-0','delete','{}')`],
  usage_events: [`INSERT INTO usage_events (at,user_id,role,kind,name) VALUES ('${t}','seed-alex','traveler','view','home')`],
  meta: [`INSERT INTO meta (key,value,updated_at) VALUES ('rehearsal','1','${t}')`],
  video_credits: [`INSERT INTO video_credits (at,service,credits,run_id,backlog_id) VALUES ('${t}','scrapecreators',1,'run_rehearsal','bl-1')`],
  run_writes: [`INSERT INTO run_writes (run_id,at,method,route,status) VALUES ('run_rehearsal','${t}','PUT','/api/triage/plan/items/tw-rehearsal',200)`],
  // The plan (roadmap 3.1): the source records of the trip's CSV and markdown files, as JSON.
  plan_items: [`INSERT INTO plan_items (id,kind,status,position,data,updated_at,updated_by_id) VALUES ('tw-rehearsal','experience','chosen',0,'{"id":"tw-rehearsal"}','${t}','import')`],
  plan_prep_tasks: [`INSERT INTO plan_prep_tasks (id,status,position,data,updated_at,updated_by_id) VALUES ('prep-1','active',0,'{"id":"prep-1"}','${t}','import')`],
  plan_prep_tips: [`INSERT INTO plan_prep_tips (id,status,position,data,updated_at,updated_by_id) VALUES ('tip-1','active',0,'{"id":"tip-1"}','${t}','import')`],
  plan_days: [`INSERT INTO plan_days (date,data,body,updated_at,updated_by_id) VALUES ('2027-02-10','{"date":"2027-02-10"}','# A day','${t}','import')`],
  plan_pages: [`INSERT INTO plan_pages (path,data,body,updated,updated_at,updated_by_id) VALUES ('trip/overview.md','{}','# Overview','2026-11-03','${t}','import')`],
  plan_changesets: [`INSERT INTO plan_changesets (id,name,data,body,updated_at,updated_by_id) VALUES ('2026-11-02-01','2026-11-02-01.md','{"id":"2026-11-02-01"}','Body','${t}','import')`],
  plan_budget_rows: [`INSERT INTO plan_budget_rows (position,data,updated_at,updated_by_id) VALUES (0,'{"item":"Lunch"}','${t}','import')`],
  plan_images: [`INSERT INTO plan_images (item_id,position,data,updated_at,updated_by_id) VALUES ('tw-rehearsal',0,'{"id":"tw-rehearsal"}','${t}','import')`],
  plan_aliases: [`INSERT INTO plan_aliases (item_id,alias,position,data,updated_at,updated_by_id) VALUES ('tw-rehearsal','The sight',0,'{"id":"tw-rehearsal","alias":"The sight"}','${t}','import')`],
  plan_retired_facts: [`INSERT INTO plan_retired_facts (pattern,position,data,updated_at,updated_by_id) VALUES ('OLD1',0,'{"pattern":"OLD1"}','${t}','import')`],
  plan_notes: [`INSERT INTO plan_notes (path,body,updated_at,updated_by_id) VALUES ('i18n/glossary.es-MX.md','Glossary','${t}','import')`],
  plan_versions: [`INSERT INTO plan_versions (version,published_at,published_by_id,summary,counts,files) VALUES (1,'${t}','seed-alex','First','{}','{}')`],
  plan_changes: [`INSERT INTO plan_changes (at,by_id,tbl,row_id,action,before,after,version) VALUES ('${t}','seed-alex','plan_items','tw-rehearsal','add',NULL,'{}',1)`],
  // The counter every plan row's revision comes from (roadmap H.8): lost, revisions could be handed out twice.
  plan_revision: ["INSERT INTO plan_revision (id,n) VALUES (1,7)"],
};

/** Tables that may come back empty, and why. */
const REBUILT: Record<string, string> = {
  write_receipts: "short-lived record of repeated requests",
  translations: "cache: translated again on demand",
  content_translations: "cache: translated again on demand",
  journal_translations: "cache: the cron translates posts again",
  weather_forecasts: "cache: the cron fetches it again",
  request_days: "the usage dashboard's count of requests a day (roadmap U.5d): an approximate operator figure, not the trip's data",
  notify_pending: "queue of notifications held for quiet hours",
  notify_journal_pending: "queue of journal posts waiting to be announced",
  inbound_email_ingests: "in-flight email uploads",
  plan_fence: "empty between batches: a condition one batch checks",
};

const TRIP_TABLES = Object.entries(TABLE_HOMES).filter(([, home]) => home === "trip").map(([name]) => name).sort();
const OBJECTS = [
  { key: "attachments/at-1", type: "application/pdf" },
  { key: "resources/rs-file-budget.csv", type: "text/csv" },
  { key: "documents/doc-1/en-v2-a-1.pdf", type: "application/pdf" },
  { key: "journal/j-open/ph-open", type: "image/webp" },
  { key: "journal/j-private/ph-private", type: "image/webp" },
];
const bytesOf = (key: string) => new TextEncoder().encode(`rehearsal object ${key}\n`.repeat(40));

let h: Harness;
const SRC = FIXTURE_TRIP.id;
const NEW = { id: "restored", host: "restored.test" };
beforeAll(async () => {
  h = await createHarness();
  await h.addTrip(NEW.id, NEW.host, fixtureSettings());
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
  const keys = (await h.files.list({ prefix: "trips/" })).objects.map((o) => o.key);
  if (keys.length) await h.files.delete(keys);
});

const worldFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  return worker.fetch(new Request(`http://${FIXTURE_TRIP.hostname}${url.pathname}${url.search}`, init as RequestInit), h.env, { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext);
}) as typeof fetch;
const cli = async (argv: string[]) => {
  const lines: string[] = [];
  const code = await run(["--url", "http://localhost", ...argv], { env: { TRIP_ADMIN_TOKEN: ADMIN_TOKEN }, fetch: worldFetch, out: (l) => lines.push(l), now: () => new Date() });
  return { code, lines };
};

async function seedSource() {
  for (const [table, rows] of Object.entries(KEPT)) for (const sql of rows) await h.tripDbFor(SRC).prepare(sql).run();
  for (const o of OBJECTS) await h.files.put(`trips/${SRC}/${o.key}`, bytesOf(o.key), { httpMetadata: { contentType: o.type } });
}
const counts = async (id: string) => (await tripAdmin(h.env, id).stats()).tables;
/** Copy a trip's files: the step the operator does by hand (docs/hosting/trip-database.md), because files are not in the export. */
async function copyFiles(from: string, to: string) {
  for (const o of (await h.files.list({ prefix: `trips/${from}/` })).objects) {
    const got = await h.files.get(o.key);
    await h.files.put(o.key.replace(`trips/${from}/`, `trips/${to}/`), await got!.arrayBuffer(), { httpMetadata: got!.httpMetadata });
  }
}
const one = async (id: string, sql: string) => (await h.tripDbFor(id).prepare(sql).all()).results.length;

describe("what the rehearsal covers", () => {
  it("classifies every table of a trip database exactly once: seeded or restorable empty", () => {
    const classified = [...Object.keys(KEPT), ...Object.keys(REBUILT)].sort();
    expect(new Set(classified).size, "a table is in both lists").toBe(classified.length);
    // A new table lands here: add a seed row to KEPT, or a reason to REBUILT. (Where it lives at all is worker/table-homes.ts.)
    expect(TRIP_TABLES).toEqual(classified);
  });
  it("seeds each kept table with a row of its own", () => {
    for (const [table, rows] of Object.entries(KEPT)) {
      expect(rows.length, table).toBeGreaterThan(0);
      for (const row of rows) expect(row, table).toMatch(new RegExp(`^INSERT INTO ${table} \\(`));
    }
  });
});

/** What a person at the trip's address sees: the checks of the old drill, against the restored trip. */
async function expectPeopleSeeTheirTrip(id: string, host: string, before: Record<string, number>) {
  const after = await counts(id);
  const lost = Object.keys(before).filter((n) => after[n] !== before[n]).map((n) => `${n} ${before[n]}->${after[n] ?? "missing"}`);
  expect(lost, "tables that did not come back with the rows they had").toEqual([]);
  for (const table of Object.keys(KEPT)) expect(after[table], `${table} came back empty`).toBeGreaterThan(0);
  const q = (sql: string) => one(id, sql);
  expect(await q("SELECT 1 FROM expenses WHERE id='ex-1' AND shares_by_id='{\"seed-alex\":30,\"seed-blair\":20}'"), "the split of an expense").toBe(1);
  expect(await q("SELECT 1 FROM notify_log WHERE status='sent'"), "what was already notified, so reminders do not go out twice").toBe(1);
  expect(await q("SELECT 1 FROM stop_edits e JOIN checkins c ON c.stop_key=e.stop_key JOIN wrap_up_days w ON w.date=e.date WHERE e.id='se-1'"), "a day edit, its check-in and its wrap-up").toBe(1);
  expect(await q("SELECT 1 FROM booking_reports WHERE id='br-1' AND confirmation_ref='REHEARSAL-REF' AND cost=1234.5 AND typeof(cost)='real'"), "a booking kept its reference and its cost as a REAL").toBe(1);
  expect(await q("SELECT 1 FROM booking_events e JOIN booking_refunds r ON r.booking_id=e.booking_id JOIN booking_reports b ON b.id=e.booking_id WHERE b.id='br-1'"), "booking event and refund still point at the booking").toBe(1);
  expect(await q("SELECT 1 FROM attachments a JOIN booking_reports b ON b.target_id=a.target_id WHERE a.id='at-1'"), "the attachment still belongs to the booked item").toBe(1);
  expect(await q("SELECT 1 FROM journal_photos p JOIN journal_posts j ON j.id=p.post_id"), "journal photos still join their posts").toBe(2);
  expect(await q("SELECT 1 FROM journal_posts WHERE id='j-private' AND travelers_only=1"), "the journal privacy flag").toBe(1);
  expect(await q("PRAGMA foreign_key_check"), "foreign keys hold").toBe(0);

  // And what people can do at the trip's own address.
  const as = (email: string) => ({ as: email, host });
  const state = await h.call("GET", "/api/state", undefined, as(TRAVELER));
  expect(state.status).toBe(200);
  expect(state.text, "a traveler's state has the booking").toContain("REHEARSAL-REF");
  expect((await h.call("GET", "/api/state", undefined, as(FAMILY))).status, "family get no /api/state").toBe(403);
  expect((await h.call("GET", "/api/state", undefined, as(OUTSIDER))).status, "an outsider gets nothing").toBe(403);
  const famJournal = (await h.call("GET", "/api/journal", undefined, as(FAMILY))).text;
  expect(famJournal.includes("j-open") && !famJournal.includes("j-private"), "family see the open post, not the private one").toBe(true);
  const att = await h.call("GET", "/api/attachments/at-1", undefined, as(TRAVELER));
  expect(att.status).toBe(200);
  expect(att.text, "the ticket's bytes").toBe(new TextDecoder().decode(bytesOf("attachments/at-1")));
  expect((await h.call("GET", "/api/attachments/at-1", undefined, as(FAMILY))).status, "family can't open the ticket").toBe(403);
  const doc = await h.call("GET", "/api/trip/documents/doc-1/files/en/v/2", undefined, as(TRAVELER));
  expect(doc.status, "a document's current version").toBe(200);
  expect(doc.text, "the document's bytes").toBe(new TextDecoder().decode(bytesOf("documents/doc-1/en-v2-a-1.pdf")));
  expect((await h.call("GET", "/api/trip/documents/doc-1/files/en/v/2", undefined, as(FAMILY))).status, "family can't open a document").toBe(403);
  expect((await h.call("GET", "/api/journal/photos/ph-open", undefined, as(FAMILY))).status, "family open a shared photo").toBe(200);
  expect((await h.call("GET", "/api/journal/photos/ph-private", undefined, as(FAMILY))).status, "family can't open a travelers-only photo").toBe(404);
}

describe("the rehearsal", () => {
  it("restores a trip from an export into a new id, then the original from its R2 backup", async () => {
    await seedSource();
    await h.call("POST", "/api/backlog", { type: "idea", title: "An idea written through the app" }, { as: TRAVELER }); // and one write the app itself made
    const before = await counts(SRC);
    for (const table of Object.keys(KEPT)) expect(before[table], `${table} was not seeded`).toBeGreaterThan(0);

    // 2. the operator's export, with the command line
    const dir = mkdtempSync(join(tmpdir(), "recovery-rehearsal-"));
    try {
      const ex = await cli(["export", SRC, "--out", dir]);
      expect(ex.code).toBe(0);
      const file = join(dir, readdirSync(dir)[0]);
      expect(readFileSync(file, "utf8"), "the export names the people its ids are").toMatch(/^-- roster: \{"id":"seed-alex","name":"Alex"/m);
      h.env.BACKUPS = undefined;
      expect((await cli(["backup-now", SRC])).code).toBe(0);
      h.env.BACKUPS = "off";

      // 3. a new trip id: import, copy the files, check
      const imp = await cli(["import", NEW.id, "--file", file]);
      expect(imp.lines.join("\n")).toMatch(/Imported \d+ rows/);
      await copyFiles(SRC, NEW.id);
      expect((await h.files.list({ prefix: `trips/${NEW.id}/` })).objects.length).toBe(OBJECTS.length);
      await expectPeopleSeeTheirTrip(NEW.id, NEW.host, before);

      // 4. lose the original (a test may; production has no such route), restore it from yesterday's-style backup in R2
      expect(await tripAdmin(h.env, SRC).destroy(SRC)).toEqual({ destroyed: true });
      expect(Object.values(await counts(SRC)).reduce((a, b) => a + b, 0)).toBeLessThan(5);
      const today = new Date().toISOString().slice(0, 10);
      const got = await cli(["backup-get", SRC, "--date", today, "--out", dir]);
      expect(got.code).toBe(0);
      const sqlFile = join(dir, "restored-from-backup.sql");
      (await import("node:fs")).writeFileSync(sqlFile, gunzipSync(readFileSync(join(dir, `${SRC}-${today}.sql.gz`))));
      const again = await cli(["import", SRC, "--file", sqlFile]);
      expect(again.lines.join("\n")).toMatch(/Imported \d+ rows/);
      await expectPeopleSeeTheirTrip(SRC, FIXTURE_TRIP.hostname, before);
      expect(await one(SRC, "SELECT 1 FROM backlog WHERE title='An idea written through the app'")).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
