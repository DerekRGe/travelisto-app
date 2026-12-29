/**
 * The people conversion (roadmap 2.2), in workerd against a real Durable Object: rows written with display names under the schema
 * BEFORE the person columns were renamed are converted to account ids by `peopleBackfill` with a roster, table by table; nothing is
 * lost, a name that matches no member is kept as a placeholder, a second run changes nothing, and a failure leaves everything as it was.
 * Then the real path: a trip database that holds names answers nothing until the Worker has handed it the roster.
 */
import { applyD1Migrations, evictDurableObject, runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import fixtureTrip from "../../../fixtures/trips/lisbon-porto/trip.json";
import { seedPeopleStatements } from "../../src/test/seed-people";
import { upsertTrip } from "../trips";
import { applyMigrations } from "./migrate";
import { MIGRATIONS } from "./migrations";
import { GHOST_PREFIX, PEOPLE_COLUMNS, PEOPLE_GROUPS, peopleBackfill, peopleIn, pendingGroups, reassignPerson, type RosterEntry, settleEmptyGroups } from "./people";
import { tripAdmin, tripDb } from "./remote-d1";
import type { StorageLike } from "./local-d1";

const ROSTER: RosterEntry[] = [
  { id: "u-alex", name: "Alex", email: "alex@example.com" },
  { id: "u-blair", name: "Blair", email: "blair@example.com" },
  { id: "u-casey", name: "Casey", email: "casey@example.com" },
];
const first = (g: string) => PEOPLE_GROUPS.find((x) => x.name === g)!.migration;
/** The last file before the person columns were renamed: what a trip database that predates 2.2 has applied. */
const PRE = MIGRATIONS.filter((m) => m.name < first(PEOPLE_GROUPS[0].name));

/** Rows as the app wrote them before: display names (and sign-in emails) in the person columns. One group per entry. */
const OLD_ROWS: Record<string, string[]> = {
  ideas: [
    "INSERT INTO backlog (id,type,title,created_by,created_at,status,updated_at) VALUES ('bl-1','idea','A','Alex','t','new','t'),('bl-2','idea','B','blair','t','new','t'),('bl-3','idea','C','Zed','t','new','t')",
    "INSERT INTO votes (target_id,user,value,updated_at) VALUES ('t1','Alex',1,'t'),('t1','Blair',-1,'t'),('t2','Zed',1,'t')",
    "INSERT INTO comments (id,target_id,user,body,created_at) VALUES ('c1','t1','Alex','hi','t'),('c2','t1','Casey','yo','t')",
    "INSERT INTO approvals (changeset_id,user,decision,created_at) VALUES ('cs-1','Alex','approve','t'),('cs-1','Blair','changes','t')",
    `INSERT INTO proposal_outcomes (changeset_id,first_seen_at,outcome,answers) VALUES ('cs-2','t','passed-by-all','[{"user":"Alex","decision":"approve"},{"user":"Zed","decision":"approve"}]')`,
  ],
  money: [
    `INSERT INTO expenses (id,kind,paid_by,amount,currency,description,category,date,split,created_by,created_at,shares) VALUES ('ex-1','expense','Alex',30,'XXX','Lunch','food','2026-12-25','["Alex","Blair","Zed"]','blair','t','{"Alex":10,"Blair":15,"Zed":5}'),('ex-2','payment','Casey',5,'XXX','Settle','food','2026-12-25','["Alex"]','Casey','t',NULL)`,
    "INSERT INTO expense_tombstones (id,version,deleted_by,deleted_at) VALUES ('ex-gone',2,'Alex','t')",
    "INSERT INTO expense_receipts (account_email,revision,expense_id,method,payload_hash,created_at,added_by) VALUES ('alex@example.com','r1','ex-1','PUT','h','t','Alex'),('zed@example.com','r2','ex-1','PUT','h','t',NULL)",
    "INSERT INTO price_quotes (id,target_id,user,amount,currency,basis,created_at) VALUES ('pq-1','t1','Casey',9,'XXX','total','t')",
    "INSERT INTO spend_prompt_dismissals (user,item_id,reason,created_at) VALUES ('Blair','t1','skip','t')",
  ],
  prep: [
    "INSERT INTO checklist (item_id,user,done,updated_at) VALUES ('i1','Alex',1,'t'),('i1','Zed',1,'t')",
    "INSERT INTO prep_overrides (task_id,scope,user,state,set_by,set_at) VALUES ('p1','me','Blair','skip','Blair','t'),('p1','group','','undated','Casey','t')",
    "INSERT INTO prep_custom (id,topic,title,who,created_by,created_at) VALUES ('pc1','x','y','me','Alex','t')",
    `INSERT INTO checkins (id,at,user,date,travelers) VALUES ('ci1','t','Blair','2027-02-10','["Blair","Alex"]')`,
    "INSERT INTO stop_edits (id,date,action,set_by,set_at,reverted_by) VALUES ('se1','2027-02-10','note','Alex','t','Casey'),('se2','2027-02-10','note','Blair','t',NULL)",
    "INSERT INTO stop_orders (date,stop_keys,set_by,set_at) VALUES ('2027-02-10','[]','Alex','t')",
    "INSERT INTO stop_outcomes (stop_key,outcome,set_by,set_at) VALUES ('k','done','Casey','t')",
    "INSERT INTO wrap_up_days (email,date,state,at) VALUES ('alex@example.com','2027-02-10','done','t')",
    "INSERT INTO user_seen (email,what,seen_at) VALUES ('blair@example.com','w','t')",
  ],
  notify: [
    "INSERT INTO push_subscriptions (endpoint,email,p256dh,auth,created_at) VALUES ('e1','casey@example.com','k','a','t'),('e2','gone@example.com','k','a','t')",
    "INSERT INTO notify_prefs (email,kind,enabled,updated_at) VALUES ('alex@example.com','all',1,'t')",
    "INSERT INTO notify_log (dedupe,email,kind,title,status,created_at) VALUES ('d1','blair@example.com','approval','t','sent','t')",
    "INSERT INTO notify_pending (email,kind,dedupe,title,body,url,created_at) VALUES ('casey@example.com','approval','d2','{}','{}','/','t')",
    "INSERT INTO notify_zone (email,tz,updated_at) VALUES ('alex@example.com','Etc/UTC','t')",
    "INSERT INTO user_prefs (email,lang,updated_at) VALUES ('alex@example.com','es-MX','t')",
    "INSERT INTO write_receipts (email,key,method,path,status,body,created_at) VALUES ('blair@example.com','k1','PUT','/x',200,'{}','t')",
    "INSERT INTO usage_events (at,user,role,kind,name) VALUES ('t','Blair','traveler','view','v')",
    "INSERT INTO change_events (at,user,entity,entity_id,action,before) VALUES ('t','Alex','vote','x','delete','{}'),('t','triage','proposal','y','change','{}')",
  ],
  journal: [
    "INSERT INTO journal_posts (id,author,author_email,trip_date,body,created_at) VALUES ('p1','Alex','alex@example.com','2027-02-10','a','t'),('p2','Dana D','dana@example.com','2027-02-10','b','t')",
    "INSERT INTO journal_photos (id,post_id,r2_key,content_type,size,created_at,added_by,added_by_email) VALUES ('ph1','p1','k1','image/webp',1,'t','Blair','blair@example.com'),('ph2','p1','k2','image/webp',1,'t',NULL,NULL)",
    "INSERT INTO journal_reactions (post_id,email,name,reaction,created_at) VALUES ('p1','casey@example.com','Casey','heart','t')",
    "INSERT INTO journal_replies (id,post_id,author,author_email,role,body,created_at) VALUES ('r1','p1','Mum','mum@example.com','family','x','t')",
    "INSERT INTO journal_seen (email,feed_at,updated_at) VALUES ('blair@example.com','t','t')",
    "INSERT INTO notify_journal_pending (post_id,author,trip_date,body,created_at) VALUES ('p1','Blair','2027-02-10','a','t')",
  ],
  bookings: [
    `INSERT INTO booking_reports (id,target_id,user,provider,created_at,updated_by,paid_by,travelers,client_key) VALUES
       ('br-1','h-1','Alex','Hotel','t','Alex','Blair','Blair, Casey','ck-0001'),
       ('br-2','h-1','zed','Hotel','t',NULL,NULL,'all','ck-0001'),
       ('br-3','h-2','blair','Hotel','t',NULL,'alex@example.com','Alex, Zed, All',NULL),
       ('br-4','h-2','Casey','Hotel','t',NULL,NULL,NULL,NULL),
       ('br-5','h-2','Casey','Hotel','t',NULL,NULL,'Casey',NULL)`,
    "INSERT INTO booking_events (id,booking_id,action,by_user,before,at) VALUES ('be-1','br-1','edited','Alex','{\"user\":\"Alex\"}','t'),('be-2','br-3','cancelled','triage','{}','t')",
    "INSERT INTO booking_refunds (id,booking_id,status,amount,currency,amount_local,user,created_at,updated_by) VALUES ('rf-1','br-1','pending',5,'XXX',5,'Casey','t','Blair')",
    "INSERT INTO item_owners (item_id,owner,set_by,set_at) VALUES ('r-1','Casey','Alex','t'),('r-2','Dana','Dana','t')",
    "INSERT INTO inbound_emails (id,user,subject,received_at) VALUES ('em-1','Blair','s','t')",
    "INSERT INTO inbound_email_ingests (dedupe_key,email_id,user,subject,status,started_at) VALUES ('k1','em-1','Blair','s','complete','t')",
    "INSERT INTO attachments (id,target_id,user,filename,content_type,size,r2_key,created_at) VALUES ('at-1','h-1','Alex','a.pdf','application/pdf',1,'k','t')",
    // reminders already sent were keyed by the person's address (the notify group keyed them by id afterwards)
    "INSERT INTO notify_marks (mark,at) VALUES ('prep:p1:casey@example.com','t'),('prep:p1:nobody@example.com','t'),('prep:p2:u-casey','t'),('prep:p2:casey@example.com','t')",
  ],
  family: [
    "INSERT INTO family_members (id,email,name,status,added_by,added_by_email,approved_by,approved_at,created_at,updated_at) VALUES ('fam-1','gran@example.com','Gran','active','Blair','blair@example.com','Casey','t','t','t'),('fam-2','tio@example.com','Tio','pending','Zed','zed@example.com',NULL,NULL,'t','t')",
    "INSERT INTO family_events (id,member_id,email,name,action,by_user,at) VALUES ('fe-1','fam-1','gran@example.com','Gran','added','Blair','t'),('fe-2','fam-2','tio@example.com','Tio','added','Zed','t')",
    // the language each chose before having an account was kept under their address
    "INSERT INTO user_prefs (email,lang,updated_at) VALUES ('gran@example.com','es-MX','t'),('tio@example.com','es-MX','t'),('stray@example.com','es-MX','t')",
  ],
};

const snapshot = (sql: StorageLike["sql"]) =>
  Object.fromEntries(
    [...new Set(PEOPLE_COLUMNS.map((c) => c.table))].map((t) => [t, sql.exec(`SELECT * FROM "${t}" ORDER BY rowid`).toArray()]),
  );

/** A Durable Object whose person columns hold names: old schema, rows inserted, then the renaming migrations applied. */
async function upgraded(id: string, groups = Object.keys(OLD_ROWS)) {
  const stub = env.SCRATCH.get(env.SCRATCH.idFromName(id));
  await runInDurableObject(stub, (_i, ctx) => {
    applyMigrations(ctx.storage, PRE);
    for (const g of groups) for (const sql of OLD_ROWS[g]) ctx.storage.sql.exec(sql);
    applyMigrations(ctx.storage, MIGRATIONS);
  });
  return stub;
}
const applied = () => new Set(MIGRATIONS.map((m) => m.name));

describe("the conversion, per table, in a real Durable Object", () => {
  it("makes every person column an account id, keeps every row, and keeps an unmatched name as a placeholder", async () => {
    const stub = await upgraded("ppl-convert", ["ideas"]);
    const out = await runInDurableObject(stub, (_i, ctx) => {
      const storage = ctx.storage as unknown as StorageLike;
      const before = Object.fromEntries(["backlog", "votes", "comments", "approvals", "proposal_outcomes"].map((t) => [t, Number(storage.sql.exec(`SELECT COUNT(*) AS n FROM ${t}`).one().n)]));
      const waiting = settleEmptyGroups(storage, applied());
      const report = peopleBackfill(storage, ROSTER, applied());
      const rows = (t: string, c: string) => (storage.sql.exec(`SELECT ${c} AS v FROM ${t} ORDER BY rowid`).toArray() as { v: string }[]).map((r) => r.v);
      return {
        waiting: waiting.map((g) => g.name),
        report,
        before,
        after: Object.fromEntries(Object.keys(before).map((t) => [t, Number(storage.sql.exec(`SELECT COUNT(*) AS n FROM ${t}`).one().n)])),
        backlog: rows("backlog", "created_by_id"),
        votes: rows("votes", "user_id"),
        comments: rows("comments", "user_id"),
        approvals: rows("approvals", "user_id"),
        answers: JSON.parse(rows("proposal_outcomes", "answers")[0]),
        done: rows("_trip_people", "name"),
        pending: pendingGroups(storage.sql, applied()).map((g) => g.name),
      };
    });
    expect(out.waiting).toEqual(["ideas"]); // rows exist, so the group waits for a roster
    expect(out.backlog).toEqual(["u-alex", "u-blair", `${GHOST_PREFIX}Zed`]); // "blair" matched case-insensitively
    expect(out.votes).toEqual(["u-alex", "u-blair", `${GHOST_PREFIX}Zed`]);
    expect(out.comments).toEqual(["u-alex", "u-casey"]);
    expect(out.approvals).toEqual(["u-alex", "u-blair"]);
    expect(out.answers).toEqual([
      { decision: "approve", user_id: "u-alex" },
      { decision: "approve", user_id: `${GHOST_PREFIX}Zed` },
    ]);
    expect(out.after).toEqual(out.before); // counts unchanged
    expect(out.report.placeholders).toEqual(["Zed"]);
    expect(out.report.merged).toEqual({});
    expect([...out.done].sort()).toEqual(["bookings", "family", "ideas", "journal", "money", "notify", "prep"]); // the others had no rows: settled at once, with no roster
    expect(out.pending).toEqual([]);
  });

  it("converts spend: the payer, the adder, the split list, the shares keys, tombstones, receipts (by email), quotes and dismissals", async () => {
    const stub = await upgraded("ppl-money", ["money"]);
    const out = await runInDurableObject(stub, (_i, ctx) => {
      const storage = ctx.storage as unknown as StorageLike;
      const counts = () => Object.fromEntries(["expenses", "expense_tombstones", "expense_receipts", "price_quotes", "spend_prompt_dismissals"].map((t) => [t, Number(storage.sql.exec(`SELECT COUNT(*) AS n FROM ${t}`).one().n)]));
      const before = counts();
      peopleBackfill(storage, ROSTER, applied());
      const one = (sql: string) => storage.sql.exec(sql).toArray();
      return {
        before,
        after: counts(),
        expenses: one("SELECT id, paid_by_id, created_by_id, split_ids, shares_by_id FROM expenses ORDER BY id"),
        tomb: one("SELECT deleted_by_id AS v FROM expense_tombstones"),
        receipts: one("SELECT user_id, added_by_id FROM expense_receipts ORDER BY revision"),
        quote: one("SELECT user_id AS v FROM price_quotes"),
        dismissal: one("SELECT user_id AS v FROM spend_prompt_dismissals"),
      };
    });
    const ghost = `${GHOST_PREFIX}Zed`;
    expect(out.expenses).toEqual([
      { id: "ex-1", paid_by_id: "u-alex", created_by_id: "u-blair", split_ids: JSON.stringify(["u-alex", "u-blair", ghost]), shares_by_id: JSON.stringify({ "u-alex": 10, "u-blair": 15, [ghost]: 5 }) },
      { id: "ex-2", paid_by_id: "u-casey", created_by_id: "u-casey", split_ids: JSON.stringify(["u-alex"]), shares_by_id: null },
    ]);
    expect(out.tomb).toEqual([{ v: "u-alex" }]);
    expect(out.receipts).toEqual([
      { user_id: "u-alex", added_by_id: "u-alex" },
      { user_id: `${GHOST_PREFIX}zed@example.com`, added_by_id: null }, // an address that matches no member keeps its place (a receipt is keyed by who sent it)
    ]);
    expect(out.quote).toEqual([{ v: "u-casey" }]);
    expect(out.dismissal).toEqual([{ v: "u-blair" }]);
    expect(out.after).toEqual(out.before);
  });

  it("converts prep, check-ins, stop edits and marks, wrap-up and seen markers; the group row of an override stays a group row", async () => {
    const stub = await upgraded("ppl-prep", ["prep"]);
    const out = await runInDurableObject(stub, (_i, ctx) => {
      const storage = ctx.storage as unknown as StorageLike;
      peopleBackfill(storage, ROSTER, applied());
      const one = (sql: string) => storage.sql.exec(sql).toArray();
      return {
        checklist: one("SELECT user_id AS v FROM checklist ORDER BY rowid"),
        overrides: one("SELECT scope, user_id, set_by_id FROM prep_overrides ORDER BY scope"),
        custom: one("SELECT created_by_id AS v FROM prep_custom"),
        checkins: one("SELECT user_id, traveler_ids FROM checkins"),
        edits: one("SELECT id, set_by_id, reverted_by_id FROM stop_edits ORDER BY id"),
        order: one("SELECT set_by_id AS v FROM stop_orders"),
        outcome: one("SELECT set_by_id AS v FROM stop_outcomes"),
        wrap: one("SELECT user_id AS v FROM wrap_up_days"),
        seen: one("SELECT user_id AS v FROM user_seen"),
      };
    });
    expect(out.checklist).toEqual([{ v: "u-alex" }, { v: `${GHOST_PREFIX}Zed` }]);
    expect(out.overrides).toEqual([
      { scope: "group", user_id: "", set_by_id: "u-casey" }, // '' is "the group's row", not a person
      { scope: "me", user_id: "u-blair", set_by_id: "u-blair" },
    ]);
    expect(out.custom).toEqual([{ v: "u-alex" }]);
    expect(out.checkins).toEqual([{ user_id: "u-blair", traveler_ids: JSON.stringify(["u-blair", "u-alex"]) }]);
    expect(out.edits).toEqual([
      { id: "se1", set_by_id: "u-alex", reverted_by_id: "u-casey" },
      { id: "se2", set_by_id: "u-blair", reverted_by_id: null },
    ]);
    expect(out.order).toEqual([{ v: "u-alex" }]);
    expect(out.outcome).toEqual([{ v: "u-casey" }]);
    expect(out.wrap).toEqual([{ v: "u-alex" }]); // keyed by address before: found by address
    expect(out.seen).toEqual([{ v: "u-blair" }]);
  });

  it("converts notification switches, devices, zones, the log and queue, language, write receipts and events: keyed by address before, by id now; the automation stays itself", async () => {
    const stub = await upgraded("ppl-notify", ["notify"]);
    const out = await runInDurableObject(stub, (_i, ctx) => {
      const storage = ctx.storage as unknown as StorageLike;
      peopleBackfill(storage, ROSTER, applied());
      const col = (sql: string) => (storage.sql.exec(sql).toArray() as { v: string }[]).map((r) => r.v);
      return {
        subs: col("SELECT user_id AS v FROM push_subscriptions ORDER BY endpoint"),
        prefs: col("SELECT user_id AS v FROM notify_prefs"),
        log: col("SELECT user_id AS v FROM notify_log"),
        pending: col("SELECT user_id AS v FROM notify_pending"),
        zone: col("SELECT user_id AS v FROM notify_zone"),
        lang: col("SELECT user_id AS v FROM user_prefs"),
        receipts: col("SELECT user_id AS v FROM write_receipts"),
        usage: col("SELECT user_id AS v FROM usage_events"),
        changes: col("SELECT user_id AS v FROM change_events ORDER BY rowid"),
      };
    });
    expect(out.subs).toEqual(["u-casey", `${GHOST_PREFIX}gone@example.com`]);
    expect(out).toMatchObject({ prefs: ["u-alex"], log: ["u-blair"], pending: ["u-casey"], zone: ["u-alex"], lang: ["u-alex"], receipts: ["u-blair"], usage: ["u-blair"] });
    expect(out.changes).toEqual(["u-alex", "triage"]);
  });

  it("converts the journal: the address finds the member; a person who matches nobody keeps the NAME they posted under; the old name columns are blanked", async () => {
    const stub = await upgraded("ppl-journal", ["journal"]);
    const out = await runInDurableObject(stub, (_i, ctx) => {
      const storage = ctx.storage as unknown as StorageLike;
      peopleBackfill(storage, ROSTER, applied());
      const one = (sql: string) => storage.sql.exec(sql).toArray();
      return {
        posts: one("SELECT id, author, author_id FROM journal_posts ORDER BY id"),
        photos: one("SELECT id, added_by, added_by_id FROM journal_photos ORDER BY id"),
        reactions: one("SELECT user_id, name FROM journal_reactions"),
        replies: one("SELECT author_id, author FROM journal_replies"),
        seen: one("SELECT user_id AS v FROM journal_seen"),
        queue: one("SELECT author_id AS v FROM notify_journal_pending"),
      };
    });
    expect(out.posts).toEqual([
      { id: "p1", author: "", author_id: "u-alex" },
      { id: "p2", author: "", author_id: `${GHOST_PREFIX}Dana D` }, // "dana@example.com" is nobody's: the post keeps "Dana D"
    ]);
    expect(out.photos).toEqual([
      { id: "ph1", added_by: null, added_by_id: "u-blair" },
      { id: "ph2", added_by: null, added_by_id: null },
    ]);
    expect(out.reactions).toEqual([{ user_id: "u-casey", name: "" }]);
    expect(out.replies).toEqual([{ author_id: `${GHOST_PREFIX}Mum`, author: "" }]);
    expect(out.seen).toEqual([{ v: "u-blair" }]);
    expect(out.queue).toEqual([{ v: "u-blair" }]); // the queue held a name: found by name
  });

  it("converts bookings: reporter, editor and payer by id; who it covers as a list of ids with `all` kept; a name nobody has keeps its place; audit rows, refunds, item owners, emails and files", async () => {
    const stub = await upgraded("ppl-bookings", ["bookings"]);
    const out = await runInDurableObject(stub, (_i, ctx) => {
      const storage = ctx.storage as unknown as StorageLike;
      const counts = () => Object.fromEntries(["booking_reports", "booking_events", "booking_refunds", "item_owners", "inbound_emails", "inbound_email_ingests", "attachments"].map((t) => [t, Number(storage.sql.exec(`SELECT COUNT(*) AS n FROM ${t}`).one().n)]));
      const before = counts();
      const waiting = settleEmptyGroups(storage, applied()).map((g) => g.name);
      const report = peopleBackfill(storage, ROSTER, applied());
      const one = (sql: string) => storage.sql.exec(sql).toArray();
      return {
        waiting,
        report,
        before,
        after: counts(),
        reports: one("SELECT id, user_id, updated_by_id, paid_by_id, traveler_ids FROM booking_reports ORDER BY id"),
        events: one("SELECT by_user_id AS v, before FROM booking_events ORDER BY id"),
        refund: one("SELECT user_id, updated_by_id FROM booking_refunds"),
        owners: one("SELECT item_id, owner_id, set_by_id FROM item_owners ORDER BY item_id"),
        email: one("SELECT user_id AS v FROM inbound_emails"),
        ingest: one("SELECT user_id AS v FROM inbound_email_ingests"),
        file: one("SELECT user_id AS v FROM attachments"),
      };
    });
    const zed = `${GHOST_PREFIX}zed`;
    expect(out.waiting).toEqual(["bookings"]); // rows exist, so the group waits for a roster
    expect(out.reports).toEqual([
      { id: "br-1", user_id: "u-alex", updated_by_id: "u-alex", paid_by_id: "u-blair", traveler_ids: JSON.stringify(["u-blair", "u-casey"]) },
      // "zed" matches nobody: the placeholder keeps the spelling it had. `all` is the sentinel and stays, whatever its case.
      { id: "br-2", user_id: zed, updated_by_id: null, paid_by_id: null, traveler_ids: JSON.stringify(["all"]) },
      { id: "br-3", user_id: "u-blair", updated_by_id: null, paid_by_id: "u-alex", traveler_ids: JSON.stringify(["u-alex", `${GHOST_PREFIX}Zed`, "all"]) }, // the payer was written as an address: found by address
      { id: "br-4", user_id: "u-casey", updated_by_id: null, paid_by_id: null, traveler_ids: null }, // names nobody: still NULL
      { id: "br-5", user_id: "u-casey", updated_by_id: null, paid_by_id: null, traveler_ids: JSON.stringify(["u-casey"]) },
    ]);
    // The audit rows: who did it becomes an id (the automation stays itself); the snapshot of the row as it was is history and is not touched.
    expect(out.events).toEqual([{ v: "u-alex", before: '{"user":"Alex"}' }, { v: "triage", before: "{}" }]);
    expect(out.refund).toEqual([{ user_id: "u-casey", updated_by_id: "u-blair" }]);
    expect(out.owners).toEqual([
      { item_id: "r-1", owner_id: "u-casey", set_by_id: "u-alex" },
      { item_id: "r-2", owner_id: `${GHOST_PREFIX}Dana`, set_by_id: `${GHOST_PREFIX}Dana` },
    ]);
    expect(out.email).toEqual([{ v: "u-blair" }]);
    expect(out.ingest).toEqual([{ v: "u-blair" }]);
    expect(out.file).toEqual([{ v: "u-alex" }]);
    expect(out.after).toEqual(out.before); // counts unchanged
    expect([...out.report.placeholders].sort()).toEqual(["Dana", "Zed", "zed"]);
    expect(out.report.merged).toEqual({});
  });

  it("settles the follower records: a person who has joined is their account (their address, name and language are the roster's now); one who has not keeps the invitation data; who added and who did what are ids", async () => {
    const stub = await upgraded("ppl-family", ["family"]);
    const roster = [...ROSTER, { id: "u-gran", name: "Gran", email: "gran@example.com" }];
    const out = await runInDurableObject(stub, (_i, ctx) => {
      const storage = ctx.storage as unknown as StorageLike;
      const waiting = settleEmptyGroups(storage, applied()).map((g) => g.name);
      const report = peopleBackfill(storage, roster, applied());
      const one = (sql: string) => storage.sql.exec(sql).toArray();
      const again = peopleBackfill(storage, roster, applied(), { all: true });
      return {
        waiting,
        report,
        again,
        members: one("SELECT id, user_id, invitee_email, invitee_name, invitee_lang, status, added_by_id, added_by_name, approved_by_id FROM family_members ORDER BY id"),
        events: one("SELECT id, subject_id, invitee_email, invitee_name, by_user_id FROM family_events ORDER BY id"),
        prefs: one("SELECT user_id, lang FROM user_prefs ORDER BY user_id"),
      };
    });
    expect(out.waiting).toEqual(["notify", "family"]); // the saved languages are rows of the notify group; the family group has rows too
    expect(out.members).toEqual([
      { id: "fam-1", user_id: "u-gran", invitee_email: null, invitee_name: null, invitee_lang: null, status: "active", added_by_id: "u-blair", added_by_name: null, approved_by_id: "u-casey" },
      // not joined: the invitation data stays; an adder who matches nobody keeps the NAME they had, not their address
      { id: "fam-2", user_id: null, invitee_email: "tio@example.com", invitee_name: "Tio", invitee_lang: "es-MX", status: "pending", added_by_id: `${GHOST_PREFIX}Zed`, added_by_name: null, approved_by_id: null },
    ]);
    expect(out.events).toEqual([
      { id: "fe-1", subject_id: "u-gran", invitee_email: null, invitee_name: null, by_user_id: "u-blair" },
      { id: "fe-2", subject_id: null, invitee_email: "tio@example.com", invitee_name: "Tio", by_user_id: `${GHOST_PREFIX}Zed` },
    ]);
    // Gran's language is hers now; Tio's is on his record; nobody's `ghost:<address>` row is left (a stranger's with no record is dropped)
    expect(out.prefs).toEqual([{ user_id: "u-gran", lang: "es-MX" }]);
    expect(out.again.changed).toEqual({});
  });

  it("rewrites the reminders already sent from the person's address to their id, so nobody is reminded twice; a mark that is already there under the id wins", async () => {
    const stub = await upgraded("ppl-marks", ["bookings"]);
    const out = await runInDurableObject(stub, (_i, ctx) => {
      const storage = ctx.storage as unknown as StorageLike;
      const waiting = settleEmptyGroups(storage, applied()).map((g) => g.name);
      peopleBackfill(storage, ROSTER, applied());
      return { waiting, marks: (storage.sql.exec("SELECT mark FROM notify_marks ORDER BY mark").toArray() as { mark: string }[]).map((r) => r.mark) };
    });
    expect(out.waiting).toContain("bookings");
    expect(out.marks).toEqual(["prep:p1:nobody@example.com", "prep:p1:u-casey", "prep:p2:u-casey"]);
  });

  it("a trip with nothing to convert but old reminders still waits for the roster once, and a trip with nothing at all does not", async () => {
    const stub = env.SCRATCH.get(env.SCRATCH.idFromName("ppl-marks-only"));
    const out = await runInDurableObject(stub, (_i, ctx) => {
      const storage = ctx.storage as unknown as StorageLike;
      applyMigrations(storage, PRE);
      storage.sql.exec("INSERT INTO notify_marks (mark,at) VALUES ('prep:p1:casey@example.com','t')");
      applyMigrations(storage, MIGRATIONS);
      const withMarks = settleEmptyGroups(storage, applied()).map((g) => g.name);
      return { withMarks };
    });
    expect(out.withMarks).toEqual(["bookings"]);
    const empty = env.SCRATCH.get(env.SCRATCH.idFromName("ppl-nothing"));
    const none = await runInDurableObject(empty, (_i, ctx) => {
      const storage = ctx.storage as unknown as StorageLike;
      applyMigrations(storage, MIGRATIONS);
      return settleEmptyGroups(storage, applied()).length;
    });
    expect(none).toBe(0);
  });

  it("a list of people converts once: running the conversion again, or folding a placeholder into a member, finds the list it made", async () => {
    const stub = await upgraded("ppl-csv", ["bookings"]);
    const out = await runInDurableObject(stub, (_i, ctx) => {
      const storage = ctx.storage as unknown as StorageLike;
      peopleBackfill(storage, ROSTER, applied());
      const again = peopleBackfill(storage, ROSTER, applied(), { all: true });
      reassignPerson(storage, `${GHOST_PREFIX}Zed`, "u-dana");
      const folded = (storage.sql.exec("SELECT traveler_ids AS v FROM booking_reports WHERE id='br-3'").one() as { v: string }).v;
      return { again, folded, people: [...peopleIn(storage.sql)].sort() };
    });
    expect(out.again.changed).toEqual({});
    expect(JSON.parse(out.folded)).toEqual(["u-alex", "u-dana", "all"]);
    expect(out.people).not.toContain("all"); // the sentinel is not a person
    expect(out.people).toContain("u-dana");
  });

  it("is idempotent: running it again, or converting everything again, changes nothing", async () => {
    const stub = await upgraded("ppl-idem");
    const out = await runInDurableObject(stub, (_i, ctx) => {
      const storage = ctx.storage as unknown as StorageLike;
      peopleBackfill(storage, ROSTER, applied());
      const once = JSON.stringify(snapshot(storage.sql));
      const again = peopleBackfill(storage, ROSTER, applied());
      const all = peopleBackfill(storage, ROSTER, applied(), { all: true });
      return { same: JSON.stringify(snapshot(storage.sql)) === once, again, all };
    });
    expect(out.same).toBe(true);
    expect(out.again.changed).toEqual({});
    expect(out.all.changed).toEqual({});
  });

  it("converts everything again with `all`: the way in for the importer of a name-based trip", async () => {
    const stub = env.SCRATCH.get(env.SCRATCH.idFromName("ppl-import"));
    const out = await runInDurableObject(stub, (_i, ctx) => {
      const storage = ctx.storage as unknown as StorageLike;
      applyMigrations(storage, MIGRATIONS);
      settleEmptyGroups(storage, applied()); // empty: converted at once
      // names loaded into the new columns, as an importer does
      storage.sql.exec("INSERT INTO votes (target_id,user_id,value,updated_at) VALUES ('t1','Blair',1,'t'),('t1','casey@example.com',1,'t')");
      const report = peopleBackfill(storage, ROSTER, applied(), { all: true });
      return { report, users: (storage.sql.exec("SELECT user_id AS v FROM votes ORDER BY user_id").toArray() as { v: string }[]).map((r) => r.v) };
    });
    expect(out.users).toEqual(["u-blair", "u-casey"]); // a name and an email both find their member
    expect(out.report.changed["votes.user_id"]).toBe(2);
  });

  it("merges two spellings of one person instead of failing on the primary key", async () => {
    const stub = env.SCRATCH.get(env.SCRATCH.idFromName("ppl-merge"));
    const out = await runInDurableObject(stub, (_i, ctx) => {
      const storage = ctx.storage as unknown as StorageLike;
      applyMigrations(storage, PRE);
      storage.sql.exec("INSERT INTO votes (target_id,user,value,updated_at) VALUES ('t1','Alex',2,'t'),('t1','alex',1,'t')");
      applyMigrations(storage, MIGRATIONS);
      const report = peopleBackfill(storage, ROSTER, applied());
      return { report, rows: storage.sql.exec("SELECT user_id, value FROM votes").toArray() };
    });
    expect(out.rows).toEqual([{ user_id: "u-alex", value: 2 }]);
    expect(out.report.merged["votes.user_id"]).toBe(1);
  });

  it("is all or nothing: a failure part-way leaves every table as it was, and the next run succeeds", async () => {
    const stub = await upgraded("ppl-rollback");
    const out = await runInDurableObject(stub, (_i, ctx) => {
      const storage = ctx.storage as unknown as StorageLike;
      const before = JSON.stringify(snapshot(storage.sql));
      storage.sql.exec("CREATE TRIGGER boom BEFORE UPDATE ON comments BEGIN SELECT RAISE(ABORT, 'boom'); END"); // comments is converted after backlog and votes
      let error = "";
      try {
        peopleBackfill(storage, ROSTER, applied());
      } catch (e) {
        error = (e as Error).message;
      }
      const afterFailure = JSON.stringify(snapshot(storage.sql));
      const doneAfterFailure = storage.sql.exec("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='_trip_people'").one().n; // the table itself was rolled back with the rest
      storage.sql.exec("DROP TRIGGER boom");
      peopleBackfill(storage, ROSTER, applied());
      return { error, unchanged: afterFailure === before, doneAfterFailure, converted: JSON.stringify(snapshot(storage.sql)) !== before };
    });
    expect(out.error).toMatch(/boom/);
    expect(out.unchanged).toBe(true);
    expect(out.doneAfterFailure).toBe(0);
    expect(out.converted).toBe(true);
  });

  it("folds a placeholder into a real member everywhere", async () => {
    const stub = await upgraded("ppl-reassign");
    const out = await runInDurableObject(stub, (_i, ctx) => {
      const storage = ctx.storage as unknown as StorageLike;
      peopleBackfill(storage, ROSTER, applied());
      const before = [...peopleIn(storage.sql)].sort();
      reassignPerson(storage, `${GHOST_PREFIX}Zed`, "u-dana");
      return { before, after: [...peopleIn(storage.sql)].sort() };
    });
    expect(out.before).toContain(`${GHOST_PREFIX}Zed`);
    expect(out.after).toContain("u-dana");
    expect(out.after).not.toContain(`${GHOST_PREFIX}Zed`);
  });

  it("a group with no rows converts itself at open and needs no roster", async () => {
    const stub = env.SCRATCH.get(env.SCRATCH.idFromName("ppl-empty"));
    const out = await runInDurableObject(stub, (_i, ctx) => {
      const storage = ctx.storage as unknown as StorageLike;
      applyMigrations(storage, MIGRATIONS);
      const waiting = settleEmptyGroups(storage, applied());
      return { waiting: waiting.length, done: (storage.sql.exec("SELECT name FROM _trip_people").toArray() as { name: string }[]).map((r) => r.name) };
    });
    expect(out.waiting).toBe(0);
    expect([...out.done].sort()).toEqual(PEOPLE_GROUPS.map((g) => g.name).sort());
  });
});

// ---------- the real path: the first request after an upgrade ----------
describe("a trip database that still holds names", () => {
  const HOST = "ppl.test";
  const TRIP = "ppl-trip";
  const ALEX = { "x-dev-user": "alex@example.com" };

  beforeAll(async () => {
    await applyD1Migrations(env.DB, env.D1_MIGRATIONS);
    await upsertTrip(env, { id: TRIP, hostname: HOST, settings: { ...fixtureTrip, name: "People Trip", shortName: "People" } }, "2026-01-01T00:00:00.000Z");
    await env.DB.batch(seedPeopleStatements([TRIP]).map((sql) => env.DB.prepare(sql)));
  }, 60_000);

  it("answers nothing until the Worker converts it with the roster, then answers as usual; the people are the seeded accounts", async () => {
    // Make the object look like one that predates the rename: put the old columns and names back, forget the conversion, re-open.
    const stub = env.TRIP_DB.get(env.TRIP_DB.idFromName(TRIP));
    await tripAdmin(env, TRIP).schemaVersion();
    await runInDurableObject(stub, (_i, ctx) => {
      const s = ctx.storage.sql;
      s.exec("ALTER TABLE backlog RENAME COLUMN created_by_id TO created_by");
      s.exec("ALTER TABLE votes RENAME COLUMN user_id TO user");
      s.exec("ALTER TABLE comments RENAME COLUMN user_id TO user");
      s.exec("ALTER TABLE approvals RENAME COLUMN user_id TO user");
      s.exec("INSERT INTO votes (target_id,user,value,updated_at) VALUES ('h-1','Blair',1,'t')");
      s.exec("DELETE FROM _trip_migrations WHERE name=?", first("ideas"));
      s.exec("DELETE FROM _trip_people");
    });
    await evictDurableObject(stub);
    // The object re-applies the renaming file (the column is back to user_id), finds a row, and refuses to answer until converted.
    const direct = await stub.peopleStatus();
    expect(direct).toMatchObject({ ok: true, value: { pending: ["ideas"] } });
    await expect(stub.stmtAll({ sql: "SELECT * FROM votes", binds: [] })).resolves.toMatchObject({ ok: false, error: expect.stringContaining("people_backfill_pending") });
    // The Worker's handle converts with the roster and repeats the statement.
    const rows = (await tripDb(env, TRIP).prepare("SELECT user_id FROM votes").all<{ user_id: string }>()).results;
    expect(rows).toEqual([{ user_id: "seed-blair" }]);
    expect(await stub.peopleStatus()).toMatchObject({ ok: true, value: { pending: [] } });
    // And a request as a signed-in member works (the same gate sits in front of every statement).
    expect((await SELF.fetch(`http://${HOST}/api/state`, { headers: ALEX })).status).toBe(200);
  });
});
