/**
 * The people in a trip database (roadmap 2.2): which columns hold a person, and the one-time conversion from the display names
 * (and sign-in emails) the app was written around to account ids. This file has no Worker or Durable Object dependency: it runs
 * inside the trip's object (core.ts) and in the Node stand-in the tests use, over the same `SqlStorage`-shaped handle.
 *
 * Inside trip data a person is the account's id (`user.id`). A name that matches no member of the roster becomes the placeholder
 * `ghost:<name>`: the data is kept and shows under that name; an owner can fold it into a real member (`reassignPerson`).
 *
 * HOW THE CONVERSION RUNS (the roster lives in the shared database, a Durable Object cannot read it):
 *  1. A migration file of a GROUP renames the person columns (`user` -> `user_id`, ...). The values are still names.
 *  2. On open, a group whose tables are all empty is marked converted at once (a new trip never waits for anything).
 *  3. A group with rows is PENDING: until it is converted every statement fails with `PEOPLE_PENDING` (core.ts), so no request reads
 *     half-converted data. The Worker's handle (remote-d1.ts) answers by loading the roster and calling `peopleBackfill` once, then
 *     repeats the statement. One `transactionSync`: all pending groups, or none. Re-running it changes nothing.
 *  4. The same `peopleBackfill` is what the importer of an old name-based trip calls (roadmap phase 6): rows loaded with names in
 *     person columns are converted by name or email; unmatched names become placeholders. The conversion is idempotent, and an
 *     id passes through unchanged.
 *
 * `PEOPLE_COLUMNS` is the registry every other part reads: the conversion, folding a placeholder into a member, the export's
 * roster header, and the guard test that fails when a new column holds a name where an id belongs.
 */
import { GHOST_PREFIX } from "../../src/shared/plan/people";
import type { StorageLike } from "./local-d1";

/** The prefix of a placeholder id; the plan's person fields use the same one (src/shared/plan/people.ts). */
export { GHOST_PREFIX };
export const isGhost = (id: string) => id.startsWith(GHOST_PREFIX);
/** The message of the error every statement gets while a conversion is pending; the Worker's handle matches on it. */
export const PEOPLE_PENDING = "people_backfill_pending";
export const PEOPLE_TABLE = "_trip_people";

/** One account of the trip's roster as the conversion needs it: every member ever, including those who left. */
export interface RosterEntry {
  id: string;
  name: string;
  email: string;
}

/** How a column holds persons. */
export type Shape =
  /** The column is one person. */
  | "id"
  /** A JSON array of persons. */
  | "ids"
  /** A comma separated list of persons ("Blair, Casey"); becomes a JSON array of ids. Values that are not people (`all`) stay as they are. */
  | "csv"
  /** A JSON object whose KEYS are persons. */
  | "map-keys"
  /** A JSON array of objects, each with a person in `field`. */
  | "objects";

export interface PeopleColumn {
  /** The group (one migration file): converted together, in one transaction. */
  group: string;
  table: string;
  column: string;
  shape: Shape;
  /** For `objects`: the field of each object that holds the person (older rows call it `field`, rewritten rows `to`). */
  field?: string;
  /** For `objects`: the field a converted object carries instead (`user` -> `user_id`). */
  to?: string;
  /**
   * For `id`: a column beside this one that holds the person's NAME (a post has `author_email` and `author`). A person who matches no
   * member keeps that name as their placeholder (not the address), and the name column is blanked afterwards: it is read from the roster now.
   */
  nameColumn?: string;
  /** Values that are not a person and stay as they are (`''` for "the group row", `triage` for the automation). */
  keep?: readonly string[];
}

/** A group of columns and the migration file that renamed them. */
export interface PeopleGroup {
  name: string;
  migration: string;
  /** A step after the columns are converted, in the same transaction, for what is not a plain column (the follower records settle against the roster). */
  after?: (sql: Sql, roster: readonly RosterEntry[], report: ConvertReport) => void;
  /** Rows the `after` step still has to convert even when no registry column has a row (an empty group would otherwise settle without a roster). */
  needsRoster?: (sql: Sql) => boolean;
}

export const PEOPLE_GROUPS: PeopleGroup[] = [
  { name: "ideas", migration: "0055_people_ideas.sql" },
  { name: "money", migration: "0056_people_money.sql" },
  { name: "prep", migration: "0057_people_prep.sql" },
  { name: "notify", migration: "0058_people_notify.sql" },
  { name: "journal", migration: "0059_people_journal.sql" },
  // `after` of "bookings": the reminders already sent (notify_marks) were keyed by the person's ADDRESS before the notify group; they are keyed by id now.
  { name: "bookings", migration: "0060_people_bookings.sql", after: rewriteMarkKeys, needsRoster: (sql) => tableExists(sql, "notify_marks") && sql.exec("SELECT 1 FROM notify_marks WHERE mark LIKE 'prep:%@%' LIMIT 1").toArray().length > 0 },
  { name: "family", migration: "0061_people_family.sql", after: settleFollowerRecords, needsRoster: (sql) => tableExists(sql, "user_prefs") && sql.exec("SELECT 1 FROM user_prefs WHERE user_id LIKE 'ghost:%@%' LIMIT 1").toArray().length > 0 },
];

/** Values no roster maps: the automation and the system, written by the Worker itself. */
export const NOT_A_PERSON = ["", "triage", "system"] as const;

export const PEOPLE_COLUMNS: PeopleColumn[] = [
  // ideas, votes, comments, approvals
  { group: "ideas", table: "backlog", column: "created_by_id", shape: "id" },
  { group: "ideas", table: "votes", column: "user_id", shape: "id" },
  { group: "ideas", table: "comments", column: "user_id", shape: "id" },
  { group: "ideas", table: "approvals", column: "user_id", shape: "id" },
  { group: "ideas", table: "proposal_outcomes", column: "answers", shape: "objects", field: "user", to: "user_id" },
  // spend, price quotes, hidden spend prompts
  { group: "money", table: "expenses", column: "paid_by_id", shape: "id" },
  { group: "money", table: "expenses", column: "created_by_id", shape: "id" },
  { group: "money", table: "expenses", column: "split_ids", shape: "ids" },
  { group: "money", table: "expenses", column: "shares_by_id", shape: "map-keys" },
  { group: "money", table: "expense_tombstones", column: "deleted_by_id", shape: "id" },
  { group: "money", table: "expense_receipts", column: "user_id", shape: "id" },
  { group: "money", table: "expense_receipts", column: "added_by_id", shape: "id" },
  { group: "money", table: "price_quotes", column: "user_id", shape: "id" },
  { group: "money", table: "spend_prompt_dismissals", column: "user_id", shape: "id" },
  // checklist, prep, check-ins, stop edits and marks, wrap-up, seen markers
  { group: "prep", table: "checklist", column: "user_id", shape: "id" },
  { group: "prep", table: "prep_overrides", column: "user_id", shape: "id" },
  { group: "prep", table: "prep_overrides", column: "set_by_id", shape: "id" },
  { group: "prep", table: "prep_custom", column: "created_by_id", shape: "id" },
  { group: "prep", table: "checkins", column: "user_id", shape: "id" },
  { group: "prep", table: "checkins", column: "traveler_ids", shape: "ids" },
  { group: "prep", table: "stop_edits", column: "set_by_id", shape: "id" },
  { group: "prep", table: "stop_edits", column: "reverted_by_id", shape: "id" },
  { group: "prep", table: "stop_orders", column: "set_by_id", shape: "id" },
  { group: "prep", table: "stop_outcomes", column: "set_by_id", shape: "id" },
  { group: "prep", table: "wrap_up_days", column: "user_id", shape: "id" },
  { group: "prep", table: "user_seen", column: "user_id", shape: "id" },
  // notification switches, devices, zones, log and queue; saved language; write receipts; usage and change events
  { group: "notify", table: "push_subscriptions", column: "user_id", shape: "id" },
  { group: "notify", table: "notify_prefs", column: "user_id", shape: "id" },
  { group: "notify", table: "notify_log", column: "user_id", shape: "id" },
  { group: "notify", table: "notify_pending", column: "user_id", shape: "id" },
  { group: "notify", table: "notify_zone", column: "user_id", shape: "id" },
  { group: "notify", table: "user_prefs", column: "user_id", shape: "id" },
  { group: "notify", table: "write_receipts", column: "user_id", shape: "id" },
  { group: "notify", table: "usage_events", column: "user_id", shape: "id" },
  { group: "notify", table: "change_events", column: "user_id", shape: "id" },
  // journal: posts, photos, reactions, replies, last seen, the queue of posts to announce
  { group: "journal", table: "journal_posts", column: "author_id", shape: "id", nameColumn: "author" },
  { group: "journal", table: "journal_photos", column: "added_by_id", shape: "id", nameColumn: "added_by" },
  { group: "journal", table: "journal_reactions", column: "user_id", shape: "id", nameColumn: "name" },
  { group: "journal", table: "journal_replies", column: "author_id", shape: "id", nameColumn: "author" },
  { group: "journal", table: "journal_seen", column: "user_id", shape: "id" },
  { group: "journal", table: "notify_journal_pending", column: "author_id", shape: "id" },
  // bookings and their audit rows, refunds, who is booking each to-book item, forwarded emails and the files that came with them
  { group: "bookings", table: "booking_reports", column: "user_id", shape: "id" },
  { group: "bookings", table: "booking_reports", column: "updated_by_id", shape: "id" },
  { group: "bookings", table: "booking_reports", column: "paid_by_id", shape: "id" },
  { group: "bookings", table: "booking_reports", column: "traveler_ids", shape: "csv", keep: ["all"] },
  { group: "bookings", table: "booking_events", column: "by_user_id", shape: "id" },
  { group: "bookings", table: "booking_refunds", column: "user_id", shape: "id" },
  { group: "bookings", table: "booking_refunds", column: "updated_by_id", shape: "id" },
  { group: "bookings", table: "item_owners", column: "owner_id", shape: "id" },
  { group: "bookings", table: "item_owners", column: "set_by_id", shape: "id" },
  { group: "bookings", table: "inbound_emails", column: "user_id", shape: "id" },
  { group: "bookings", table: "inbound_email_ingests", column: "user_id", shape: "id" },
  { group: "bookings", table: "attachments", column: "user_id", shape: "id" },
  // the follower record: who was added (an account, once they have one), by whom, approved by whom, and the audit rows
  { group: "family", table: "family_members", column: "user_id", shape: "id" },
  { group: "family", table: "family_members", column: "added_by_id", shape: "id", nameColumn: "added_by_name" },
  { group: "family", table: "family_members", column: "approved_by_id", shape: "id" },
  { group: "family", table: "family_events", column: "subject_id", shape: "id" },
  { group: "family", table: "family_events", column: "by_user_id", shape: "id" },
];

export type Sql = StorageLike["sql"];

const q = (s: string) => `"${s.replaceAll('"', '""')}"`;
const tableExists = (sql: Sql, table: string) => sql.exec("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", table).toArray().length > 0;
const columnExists = (sql: Sql, table: string, column: string) => (sql.exec(`PRAGMA table_info(${q(table)})`).toArray() as { name: string }[]).some((c) => c.name === column);

/** A resolver from whatever a column held to a person id: an id passes, an email or a name finds its member, anything else becomes a placeholder. */
export function makeResolver(roster: readonly RosterEntry[]): (value: string) => string {
  const ids = new Set(roster.map((r) => r.id));
  const byEmail = new Map(roster.filter((r) => r.email).map((r) => [r.email.toLowerCase(), r.id]));
  const byName = new Map(roster.map((r) => [r.name.toLowerCase(), r.id]));
  return (value) => {
    if (ids.has(value) || isGhost(value)) return value;
    const v = value.trim();
    return byEmail.get(v.toLowerCase()) ?? byName.get(v.toLowerCase()) ?? `${GHOST_PREFIX}${v}`;
  };
}

export interface ConvertReport {
  /** Values rewritten, per `table.column`. */
  changed: Record<string, number>;
  /** Rows dropped because converting them made a duplicate of a row that was already there (two spellings of one person). */
  merged: Record<string, number>;
  /** Rows whose value now lives on another table's row, per table (a follower's language, kept on their record until they have an account). */
  moved: Record<string, number>;
  /** Placeholders made, by name. */
  placeholders: string[];
}

/** Rewrite one column with `map` (applied to each person it holds). Returns the number of rewritten values, and merged rows. */
function convertColumn(sql: Sql, c: PeopleColumn, map: (v: string) => string, report: ConvertReport) {
  const key = `${c.table}.${c.column}`;
  const keep = new Set<string>([...NOT_A_PERSON, ...(c.keep ?? [])]);
  // A sentinel such as `all` stays whatever its case; in a `csv` column it is written in the form the registry names.
  const keepLower = new Map([...keep].map((k) => [k.toLowerCase(), k]));
  const one = (v: string) => (keep.has(v) ? v : c.shape === "csv" && keepLower.has(v.trim().toLowerCase()) ? keepLower.get(v.trim().toLowerCase())! : map(v));
  const bump = (n = 1) => (report.changed[key] = (report.changed[key] ?? 0) + n);
  if (!tableExists(sql, c.table) || !columnExists(sql, c.table, c.column)) return;
  const col = q(c.column);
  const tbl = q(c.table);
  if (c.shape === "id" && c.nameColumn && columnExists(sql, c.table, c.nameColumn)) {
    const nm = q(c.nameColumn);
    const pairs = sql.exec(`SELECT DISTINCT ${col} AS v, ${nm} AS n FROM ${tbl} WHERE ${col} IS NOT NULL`).toArray() as { v: string; n: string | null }[];
    for (const { v, n } of pairs) {
      const value = String(v);
      let to = one(value);
      if (to !== value && isGhost(to) && n && String(n).trim()) to = `${GHOST_PREFIX}${String(n).trim()}`; // keep the NAME the person had, not their address
      if (to === value) continue;
      sql.exec(`UPDATE OR IGNORE ${tbl} SET ${col}=? WHERE ${col}=?`, to, value);
      const left = Number(sql.exec(`SELECT COUNT(*) AS n FROM ${tbl} WHERE ${col}=?`, value).one().n);
      if (left) {
        sql.exec(`DELETE FROM ${tbl} WHERE ${col}=?`, value);
        report.merged[key] = (report.merged[key] ?? 0) + left;
      }
      bump();
    }
    const info = (sql.exec(`PRAGMA table_info(${q(c.table)})`).toArray() as { name: string; notnull: number }[]).find((x) => x.name === c.nameColumn);
    sql.exec(`UPDATE ${tbl} SET ${nm}=${info?.notnull ? "''" : "NULL"} WHERE ${nm} IS NOT NULL AND ${nm}<>''`);
    return;
  }
  if (c.shape === "id") {
    const values = (sql.exec(`SELECT DISTINCT ${col} AS v FROM ${tbl} WHERE ${col} IS NOT NULL`).toArray() as { v: string }[]).map((r) => String(r.v));
    for (const v of values) {
      const to = one(v);
      if (to === v) continue;
      // OR IGNORE: a primary key (post, person) that already exists under the converted id keeps that row; the leftover is dropped below.
      sql.exec(`UPDATE OR IGNORE ${tbl} SET ${col}=? WHERE ${col}=?`, to, v);
      const left = Number(sql.exec(`SELECT COUNT(*) AS n FROM ${tbl} WHERE ${col}=?`, v).one().n);
      if (left) {
        sql.exec(`DELETE FROM ${tbl} WHERE ${col}=?`, v);
        report.merged[key] = (report.merged[key] ?? 0) + left;
      }
      bump();
    }
    return;
  }
  // The JSON shapes: row by row (these are the expense and booking rows, never a big table).
  const rows = sql.exec(`SELECT rowid AS r, ${col} AS v FROM ${tbl} WHERE ${col} IS NOT NULL AND ${col}<>''`).toArray() as { r: number; v: string }[];
  for (const row of rows) {
    let parsed: unknown;
    try {
      // A csv column is free text the first time ("Blair, Casey") and the JSON array it was converted to every time after (so a second run, or folding a placeholder, finds a list).
      parsed = c.shape === "csv" && !String(row.v).trim().startsWith("[") ? String(row.v).split(",").map((s) => s.trim()).filter(Boolean) : JSON.parse(row.v);
    } catch {
      continue; // not JSON: free text, left alone
    }
    let next: unknown = parsed;
    if ((c.shape === "ids" || c.shape === "csv") && Array.isArray(parsed)) next = parsed.map((x) => (typeof x === "string" ? one(x) : x));
    else if (c.shape === "map-keys" && parsed && typeof parsed === "object" && !Array.isArray(parsed)) next = Object.fromEntries(Object.entries(parsed as Record<string, unknown>).map(([k, v]) => [one(k), v]));
    else if (c.shape === "objects" && Array.isArray(parsed) && c.field) {
      const to = c.to ?? c.field;
      next = parsed.map((o) => {
        const rec = o as Record<string, unknown> | null;
        const f = rec && typeof rec[c.field!] === "string" ? c.field! : rec && typeof rec[to] === "string" ? to : null;
        if (!rec || !f) return o;
        const { [f]: v, ...rest } = rec;
        return { ...rest, [to]: one(String(v)) };
      });
    }
    const text = JSON.stringify(next);
    if (text === row.v) continue; // a csv value is always rewritten once, into the JSON form, so every row has one shape
    sql.exec(`UPDATE ${tbl} SET ${col}=? WHERE rowid=?`, text, row.r);
    bump();
  }
}

/**
 * The follower records meet the roster (the "family" group's `after`): a record whose address belongs to an account of the trip is that
 * account now. Its `user_id` is set, and the invitation data (address, name, language) is dropped: the roster owns them. The language a
 * follower chose before having an account (a `ghost:<address>` row in `user_prefs` before) moves to their preferences, or onto
 * the record for someone who has not joined yet. The audit rows about the person point at the account the same way.
 */
function settleFollowerRecords(sql: Sql, roster: readonly RosterEntry[], report: ConvertReport) {
  if (!tableExists(sql, "family_members") || !columnExists(sql, "family_members", "invitee_email")) return;
  const byEmail = new Map(roster.filter((r) => r.email).map((r) => [r.email.toLowerCase(), r.id]));
  const bump = (k: string) => (report.changed[k] = (report.changed[k] ?? 0) + 1);
  // 1. the language chosen before there was an account: ghost:<address> rows of user_prefs
  if (tableExists(sql, "user_prefs")) {
    const ghosts = sql.exec("SELECT user_id AS u, lang, updated_at AS at FROM user_prefs WHERE user_id LIKE 'ghost:%@%'").toArray() as { u: string; lang: string; at: string }[];
    for (const g of ghosts) {
      const email = g.u.slice(GHOST_PREFIX.length).toLowerCase();
      const id = byEmail.get(email);
      if (id) sql.exec("INSERT OR IGNORE INTO user_prefs (user_id,lang,updated_at) VALUES (?,?,?)", id, g.lang, g.at);
      else {
        // Their own choice, so it replaces the one they were invited with (as it does for someone with an account, step 2).
        // Only a record that is there can hold it: with none, the choice goes, and the importer's count check says so.
        if (sql.exec("SELECT 1 FROM family_members WHERE invitee_email=? LIMIT 1", email).toArray().length) report.moved.user_prefs = (report.moved.user_prefs ?? 0) + 1;
        sql.exec("UPDATE family_members SET invitee_lang=? WHERE invitee_email=?", g.lang, email);
      }
      sql.exec("DELETE FROM user_prefs WHERE user_id=?", g.u);
      bump("user_prefs.user_id");
    }
  }
  // 2. the records and their events
  const records = sql.exec("SELECT id, invitee_email AS email, invitee_lang AS lang FROM family_members WHERE user_id IS NULL AND invitee_email IS NOT NULL").toArray() as { id: string; email: string; lang: string | null }[];
  for (const r of records) {
    const id = byEmail.get(r.email.toLowerCase());
    if (!id) continue; // not joined yet: the invitation data stays until they do
    if (r.lang) sql.exec("INSERT OR IGNORE INTO user_prefs (user_id,lang,updated_at) VALUES (?,?,?)", id, r.lang, new Date().toISOString());
    sql.exec("UPDATE family_members SET user_id=?, invitee_email=NULL, invitee_name=NULL, invitee_lang=NULL WHERE id=?", id, r.id);
    bump("family_members.user_id");
  }
  for (const [email, id] of byEmail) {
    const n = Number(sql.exec("SELECT COUNT(*) AS n FROM family_events WHERE subject_id IS NULL AND lower(invitee_email)=?", email).one().n);
    if (!n) continue;
    sql.exec("UPDATE family_events SET subject_id=?, invitee_email=NULL, invitee_name=NULL WHERE subject_id IS NULL AND lower(invitee_email)=?", id, email);
    bump("family_events.subject_id");
  }
  // the legacy name columns the conversion read
  sql.exec("UPDATE family_members SET added_by_name=NULL WHERE added_by_name IS NOT NULL");
}

/** The "prep:<task>:<address>" reminder marks written before the people were ids: the address becomes the person's id (the key a reminder is looked up by now). */
function rewriteMarkKeys(sql: Sql, roster: readonly RosterEntry[], report: ConvertReport) {
  if (!tableExists(sql, "notify_marks")) return;
  const byEmail = new Map(roster.filter((r) => r.email).map((r) => [r.email.toLowerCase(), r.id]));
  const marks = sql.exec("SELECT mark FROM notify_marks WHERE mark LIKE 'prep:%@%'").toArray() as { mark: string }[];
  for (const { mark } of marks) {
    const cut = mark.lastIndexOf(":");
    const id = byEmail.get(mark.slice(cut + 1).toLowerCase());
    if (!id) continue; // an address nobody on the trip has: nobody gets a reminder under it
    sql.exec("UPDATE OR IGNORE notify_marks SET mark=? WHERE mark=?", `${mark.slice(0, cut + 1)}${id}`, mark);
    sql.exec("DELETE FROM notify_marks WHERE mark=?", mark); // already there under the id: the older one is dropped
    report.changed["notify_marks.mark"] = (report.changed["notify_marks.mark"] ?? 0) + 1;
  }
}

/** Is `value` something `makeResolver` would turn into a placeholder (rather than a member)? Used to list them. */
const placeholderOf = (before: string, after: string) => (isGhost(after) && !isGhost(before) ? after.slice(GHOST_PREFIX.length) : null);

/** Which groups are applied by migration and not yet converted. */
export function pendingGroups(sql: Sql, applied: ReadonlySet<string>, groups: readonly PeopleGroup[] = PEOPLE_GROUPS): PeopleGroup[] {
  ensureTable(sql);
  const done = new Set((sql.exec(`SELECT name FROM ${PEOPLE_TABLE}`).toArray() as { name: string }[]).map((r) => r.name));
  return groups.filter((g) => applied.has(g.migration) && !done.has(g.name));
}

function ensureTable(sql: Sql) {
  sql.exec(`CREATE TABLE IF NOT EXISTS ${PEOPLE_TABLE} (name TEXT PRIMARY KEY, done_at TEXT NOT NULL, report TEXT)`);
}

const groupColumns = (group: string, cols: readonly PeopleColumn[] = PEOPLE_COLUMNS) => cols.filter((c) => c.group === group);
const groupHasRows = (sql: Sql, group: string, cols: readonly PeopleColumn[], extra?: (sql: Sql) => boolean) =>
  extra?.(sql) === true ||
  groupColumns(group, cols).some((c) => tableExists(sql, c.table) && columnExists(sql, c.table, c.column) && Number(sql.exec(`SELECT COUNT(*) AS n FROM ${q(c.table)}`).one().n) > 0);

const markDone = (sql: Sql, group: string, report: unknown) => sql.exec(`INSERT OR REPLACE INTO ${PEOPLE_TABLE} (name, done_at, report) VALUES (?,?,?)`, group, new Date().toISOString(), JSON.stringify(report));

/** At open: every pending group with no rows needs no roster, and is converted (nothing to convert) now. Returns the groups still waiting. */
export function settleEmptyGroups(storage: StorageLike, applied: ReadonlySet<string>, opts: { groups?: readonly PeopleGroup[]; columns?: readonly PeopleColumn[] } = {}): PeopleGroup[] {
  const sql = storage.sql;
  const cols = opts.columns ?? PEOPLE_COLUMNS;
  const waiting: PeopleGroup[] = [];
  for (const g of pendingGroups(sql, applied, opts.groups)) {
    if (groupHasRows(sql, g.name, cols, g.needsRoster)) waiting.push(g);
    else markDone(sql, g.name, { empty: true });
  }
  return waiting;
}

/**
 * Convert every pending group (or, with `all`, every group: the importer of a name-based trip) with the roster, in ONE transaction.
 * Idempotent: ids pass through, a converted group is skipped.
 */
export function peopleBackfill(storage: StorageLike, roster: readonly RosterEntry[], applied: ReadonlySet<string>, opts: { all?: boolean; groups?: readonly PeopleGroup[]; columns?: readonly PeopleColumn[] } = {}): ConvertReport {
  const sql = storage.sql;
  const cols = opts.columns ?? PEOPLE_COLUMNS;
  const report: ConvertReport = { changed: {}, merged: {}, moved: {}, placeholders: [] };
  const resolve = makeResolver(roster);
  const seen = new Set<string>();
  const map = (v: string) => {
    const to = resolve(v);
    const p = placeholderOf(v, to);
    if (p && !seen.has(p)) {
      seen.add(p);
      report.placeholders.push(p);
    }
    return to;
  };
  storage.transactionSync(() => {
    ensureTable(sql);
    const groups = opts.all ? (opts.groups ?? PEOPLE_GROUPS).filter((g) => applied.has(g.migration)) : pendingGroups(sql, applied, opts.groups);
    for (const g of groups) {
      for (const c of groupColumns(g.name, cols)) convertColumn(sql, c, map, report);
      g.after?.(sql, roster, report);
      markDone(sql, g.name, { ...report });
    }
  });
  return report;
}

/**
 * Fold a placeholder (or any id) into another person: every column of the registry that held `from` holds `to`. An owner does this
 * when "ghost:Dana" turns out to be a member who has an account now. One transaction; a row that would duplicate one `to` already has is dropped.
 */
export function reassignPerson(storage: StorageLike, from: string, to: string, columns: readonly PeopleColumn[] = PEOPLE_COLUMNS): ConvertReport {
  const sql = storage.sql;
  const report: ConvertReport = { changed: {}, merged: {}, moved: {}, placeholders: [] };
  storage.transactionSync(() => {
    for (const c of columns) convertColumn(sql, { ...c, keep: [...(c.keep ?? [])] }, (v) => (v === from ? to : v), report);
  });
  return report;
}

/** The distinct person ids a trip database holds, by registry column: for the export's roster header and for "who is in this data". */
export function peopleIn(sql: Sql, columns: readonly PeopleColumn[] = PEOPLE_COLUMNS, converted?: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  for (const c of columns) {
    if (converted && !converted.has(c.group)) continue;
    if (!tableExists(sql, c.table) || !columnExists(sql, c.table, c.column)) continue;
    if (c.shape === "id") for (const r of sql.exec(`SELECT DISTINCT ${q(c.column)} AS v FROM ${q(c.table)} WHERE ${q(c.column)} IS NOT NULL`).toArray() as { v: string }[]) out.add(String(r.v));
    else
      for (const r of sql.exec(`SELECT ${q(c.column)} AS v FROM ${q(c.table)} WHERE ${q(c.column)} IS NOT NULL AND ${q(c.column)}<>''`).toArray() as { v: string }[]) {
        try {
          const p = JSON.parse(String(r.v));
          if (Array.isArray(p)) for (const x of p) {
            const id = typeof x === "string" ? x : String((x as Record<string, unknown>)[c.to ?? c.field ?? ""] ?? "");
            if (!(c.keep ?? []).includes(id)) out.add(id); // a sentinel such as `all` is not a person
          }
          else if (p && typeof p === "object") for (const k of Object.keys(p)) out.add(k);
        } catch {
          /* free text */
        }
      }
  }
  for (const k of NOT_A_PERSON) out.delete(k);
  out.delete("");
  return out;
}
