/**
 * Roadmap H.15 (audit C10): a POPULATED trip database at an older schema upgrades to the current one with every row and value where the
 * migrations say it goes. The upgrade is the real one: the trip database's own runner (TripDbCore.open, which TripDatabase runs when the
 * object opens) over a Durable Object's storage, then the people conversion with a roster (what the Worker's handle does on the first
 * statement after migrations 0055-0061).
 *
 * Two starting points:
 *  - 0044: one file before the first table rebuild (0045 and 0047 rebuild `stop_edits`; 0061 rebuilds `family_members` and
 *    `family_events`), before the people renames (0055-0061), and older than the databases of the earlier per-trip apps, which this engine can import (those stop
 *    at 0045 and 0048). Every table that exists then gets two rows, every column a value of its own.
 *  - 0073: the schema every engine trip database had before batch phase-h-2, populated (plan tables, resources, run writes, video
 *    credits included), then this batch's 0074 (plan revisions) and 0076 (receipt fingerprints).
 * Each value is checked: unchanged, under its new name after a rename, converted to the account id by the people conversion, blanked
 * where the conversion blanks a legacy name column, or, for a column a migration added, its declared default.
 */
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { TripDbCore } from "./core";
import { MIGRATIONS } from "./migrations";
import { PEOPLE_COLUMNS, PEOPLE_GROUPS, type RosterEntry } from "./people";
import { type Column, defaultValue, insertFor, type Overrides, parentsFirst, type Row, rowsFor, upTo } from "./test-upgrade-rows";

const ROSTER: RosterEntry[] = [
  { id: "u-ana", name: "Ana", email: "ana@example.test" },
  { id: "u-ben", name: "Ben", email: "ben@example.test" },
];
const ID = (r: number) => ROSTER[r - 1].id;

/**
 * Every column a migration after 0044 renamed, by table, old name -> new name. Written from the files themselves: the RENAME COLUMN
 * statements of 0055-0060 and the INSERT ... SELECT of 0061's rebuilds (0045 and 0047 copy every column under its own name).
 */
const RENAMED: Record<string, Record<string, string>> = {
  // 0055
  backlog: { created_by: "created_by_id" },
  votes: { user: "user_id" },
  comments: { user: "user_id" },
  approvals: { user: "user_id" },
  // 0056
  expenses: { paid_by: "paid_by_id", created_by: "created_by_id", split: "split_ids", shares: "shares_by_id" },
  expense_tombstones: { deleted_by: "deleted_by_id" },
  expense_receipts: { account_email: "user_id", added_by: "added_by_id" },
  price_quotes: { user: "user_id" },
  spend_prompt_dismissals: { user: "user_id" },
  // 0057
  checklist: { user: "user_id" },
  prep_overrides: { user: "user_id", set_by: "set_by_id" },
  prep_custom: { created_by: "created_by_id" },
  checkins: { user: "user_id", travelers: "traveler_ids" },
  stop_edits: { set_by: "set_by_id", reverted_by: "reverted_by_id" },
  stop_orders: { set_by: "set_by_id" },
  stop_outcomes: { set_by: "set_by_id" },
  wrap_up_days: { email: "user_id" },
  user_seen: { email: "user_id" },
  // 0058
  push_subscriptions: { email: "user_id" },
  notify_prefs: { email: "user_id" },
  notify_log: { email: "user_id" },
  notify_pending: { email: "user_id" },
  notify_zone: { email: "user_id" },
  user_prefs: { email: "user_id" },
  write_receipts: { email: "user_id" },
  usage_events: { user: "user_id" },
  change_events: { user: "user_id" },
  // 0059
  journal_posts: { author_email: "author_id" },
  journal_photos: { added_by_email: "added_by_id" },
  journal_reactions: { email: "user_id" },
  journal_replies: { author_email: "author_id" },
  journal_seen: { email: "user_id" },
  notify_journal_pending: { author: "author_id" },
  // 0060
  booking_reports: { user: "user_id", updated_by: "updated_by_id", paid_by: "paid_by_id", travelers: "traveler_ids" },
  booking_events: { by_user: "by_user_id" },
  booking_refunds: { user: "user_id", updated_by: "updated_by_id" },
  item_owners: { owner: "owner_id", set_by: "set_by_id" },
  inbound_emails: { user: "user_id" },
  inbound_email_ingests: { user: "user_id" },
  attachments: { user: "user_id" },
  // 0061 (rebuilt: copied into the new table under these names)
  family_members: { email: "invitee_email", name: "invitee_name", added_by_email: "added_by_id", added_by: "added_by_name", approved_by: "approved_by_id" },
  family_events: { email: "invitee_email", name: "invitee_name", by_user: "by_user_id" },
};
const oldName = (table: string, col: string) => Object.entries(RENAMED[table] ?? {}).find(([, to]) => to === col)?.[0] ?? col;

/** Values the CHECK constraints and foreign keys need, for both starting points. */
const CONSTRAINED: Overrides = {
  "booking_refunds.status": (r) => (r === 1 ? "pending" : "received"),
  "booking_reports.status": (r) => (r === 1 ? "active" : "cancelled"),
  "family_members.status": (r) => (r === 1 ? "pending" : "active"),
  "notify_prefs.channel": (r) => (r === 1 ? "push" : "email"),
  "prep_custom.who": (r) => (r === 1 ? "group" : "me"),
  "prep_custom.status": (r) => (r === 1 ? "active" : "removed"),
  "prep_overrides.scope": (r) => (r === 1 ? "group" : "me"),
  "prep_overrides.state": (r) => (r === 1 ? "skip" : "undated"),
  "proposal_outcomes.outcome": (r) => (r === 1 ? "passed-by-all" : "expired"),
  "spend_prompt_dismissals.reason": (r) => (r === 1 ? "covered" : "skip"),
  "stop_edits.action": (r) => (r === 1 ? "add" : "note"),
  "stop_edits.member": (r) => (r === 1 ? "in" : "out"),
  "stop_edits.optional": (r) => (r === 1 ? 1 : 0),
  "stop_outcomes.outcome": (r) => (r === 1 ? "done" : "skipped"),
  "user_prefs.lang": (r) => (r === 1 ? "en" : "es-MX"),
  "wrap_up_days.state": (r) => (r === 1 ? "done" : "dismissed"),
  "plan_items.kind": (r) => (r === 1 ? "hotel" : "place"),
  "plan_changes.action": (r) => (r === 1 ? "add" : "remove"),
  "resources.kind": () => "link",
  "resources.file_key": () => null,
  "video_credits.service": (r) => (r === 1 ? "scrapecreators" : "supadata"),
  "journal_photos.post_id": (r) => `journal_posts.id.${r}`,
  "journal_post_items.post_id": (r) => `journal_posts.id.${r}`,
};
const PARENTS = ["journal_posts"];

/**
 * The person columns as the app wrote them before 0055: a display name, or the sign-in address in a column that held one. The JSON
 * shapes get lists and maps of people; `expect` is what the conversion makes of them.
 */
const JSON_PEOPLE: Record<string, { value: (r: number) => string; expect: (r: number) => unknown }> = {
  "expenses.split": { value: (r) => (r === 1 ? '["Ana","Ben"]' : '["ben@example.test"]'), expect: (r) => (r === 1 ? ["u-ana", "u-ben"] : ["u-ben"]) },
  "expenses.shares": { value: (r) => (r === 1 ? '{"Ana":10,"Ben":5}' : '{"Ben":7}'), expect: (r) => (r === 1 ? { "u-ana": 10, "u-ben": 5 } : { "u-ben": 7 }) },
  "checkins.travelers": { value: (r) => (r === 1 ? '["Ana","Ben"]' : '["Ben"]'), expect: (r) => (r === 1 ? ["u-ana", "u-ben"] : ["u-ben"]) },
  "booking_reports.travelers": { value: (r) => (r === 1 ? "Ana, Ben" : "all"), expect: (r) => (r === 1 ? ["u-ana", "u-ben"] : ["all"]) },
  "proposal_outcomes.answers": {
    value: (r) => JSON.stringify([{ user: r === 1 ? "Ana" : "ben@example.test", decision: "approve" }]),
    expect: (r) => [{ user_id: ID(r), decision: "approve" }],
  },
};
/** The legacy name columns beside a person column (people.ts `nameColumn`): blanked once the person is an id. */
const NAME_COLUMNS = new Set(PEOPLE_COLUMNS.flatMap((c) => (c.nameColumn ? [`${c.table}.${c.nameColumn}`] : [])));
const ID_COLUMNS = new Set(PEOPLE_COLUMNS.filter((c) => c.shape === "id").map((c) => `${c.table}.${c.column}`));

/** The 0044 rows' person values, by old column: an address where the column held addresses, else a name. Both resolve to ROSTER[r-1]. */
function peopleOverrides(): Overrides {
  const o: Overrides = {};
  for (const c of PEOPLE_COLUMNS) {
    const old = oldName(c.table, c.column);
    if (c.shape === "id") o[`${c.table}.${old}`] = (r) => (/email/.test(old) ? ROSTER[r - 1].email : ROSTER[r - 1].name);
    if (c.nameColumn) o[`${c.table}.${oldName(c.table, c.nameColumn)}`] = (r) => ROSTER[r - 1].name;
  }
  for (const [k, v] of Object.entries(JSON_PEOPLE)) o[k] = v.value;
  // A follower record and its audit rows: row 1 is for someone who has joined (their address is on the roster), row 2 for someone who has not.
  o["family_members.email"] = (r) => (r === 1 ? "ana@example.test" : "dee@example.test");
  o["family_events.email"] = (r) => (r === 1 ? "ana@example.test" : "dee@example.test");
  return o;
}

/** What the follower settlement (people.ts settleFollowerRecords) does to a joined person's record: their account replaces the invitation data. */
function followerExpectation(table: string, col: string, r: number, before: unknown): { value: unknown } | null {
  if (table === "family_members") {
    if (col === "user_id") return { value: r === 1 ? "u-ana" : null };
    if (col === "invitee_email" || col === "invitee_name") return { value: r === 1 ? null : before };
    if (col === "added_by_name") return { value: null };
  }
  if (table === "family_events") {
    if (col === "subject_id") return { value: r === 1 ? "u-ana" : null };
    if (col === "invitee_email" || col === "invitee_name") return { value: r === 1 ? null : before };
  }
  return null;
}

type Sql = SqlStorage;
const SKIP = /^(sqlite_|_trip_|_cf_)/;
const tablesOf = (sql: Sql) => (sql.exec("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").toArray() as { name: string }[]).map((t) => t.name).filter((n) => !SKIP.test(n));
const columnsOf = (sql: Sql, t: string) => sql.exec(`PRAGMA table_info("${t}")`).toArray() as unknown as Column[];
const rowsOf = (sql: Sql, t: string) => sql.exec(`SELECT * FROM "${t}" ORDER BY rowid`).toArray() as Row[];

function seed(sql: Sql, overrides: Overrides): Record<string, Row[]> {
  const before: Record<string, Row[]> = {};
  for (const t of parentsFirst(tablesOf(sql), PARENTS)) {
    for (const row of rowsFor(t, columnsOf(sql, t), overrides)) {
      const { sql: text, binds } = insertFor(t, row);
      sql.exec(text, ...binds);
    }
  }
  for (const t of tablesOf(sql)) before[t] = rowsOf(sql, t);
  return before;
}

interface Mismatch {
  where: string;
  expected: unknown;
  actual: unknown;
}

/** Compare every row and value of `before` with the upgraded database. Returns the mismatches (none = the upgrade kept everything). */
function compare(sql: Sql, before: Record<string, Row[]>, converted: boolean): Mismatch[] {
  const out: Mismatch[] = [];
  const now = new Set(tablesOf(sql));
  for (const [t, rows] of Object.entries(before)) {
    if (!now.has(t)) {
      out.push({ where: t, expected: "table", actual: "gone" });
      continue;
    }
    const cols = columnsOf(sql, t);
    const after = rowsOf(sql, t);
    if (after.length !== rows.length) out.push({ where: `${t} rows`, expected: rows.length, actual: after.length });
    const mapped = new Set<string>();
    rows.forEach((old, i) => {
      const r = i + 1;
      const got = after[i] ?? {};
      for (const [col, value] of Object.entries(old)) {
        const to = converted ? (RENAMED[t]?.[col] ?? col) : col;
        mapped.add(to);
        if (!cols.some((c) => c.name === to)) {
          out.push({ where: `${t}.${col} -> ${to}`, expected: "column", actual: "gone" });
          continue;
        }
        let want: unknown = value;
        const follower = converted ? followerExpectation(t, to, r, value) : null;
        if (follower) want = follower.value;
        else if (converted && JSON_PEOPLE[`${t}.${col}`]) {
          const actual = typeof got[to] === "string" ? JSON.parse(got[to] as string) : got[to];
          const expected = JSON_PEOPLE[`${t}.${col}`].expect(r);
          if (!sameJson(actual, expected)) out.push({ where: `${t}[${r}].${to}`, expected, actual });
          continue;
        } else if (converted && ID_COLUMNS.has(`${t}.${to}`) && value !== null) want = ID(r);
        else if (converted && NAME_COLUMNS.has(`${t}.${to}`)) want = cols.find((c) => c.name === to)?.notnull ? "" : null;
        if (got[to] !== want) out.push({ where: `${t}[${r}].${to}`, expected: want, actual: got[to] });
      }
      // A column a migration added to a table that had rows: its declared default (or what the follower settlement wrote).
      for (const c of cols) {
        if (mapped.has(c.name)) continue;
        const follower = converted ? followerExpectation(t, c.name, r, undefined) : null;
        const want = follower ? follower.value : defaultValue(c.dflt_value);
        if (got[c.name] !== want) out.push({ where: `${t}[${r}].${c.name} (added)`, expected: want, actual: got[c.name] });
      }
    });
  }
  return out;
}
const sameJson = (a: unknown, b: unknown): boolean => {
  try {
    expect(a).toEqual(b);
    return true;
  } catch {
    return false;
  }
};

const core = (storage: DurableObjectStorage, list: typeof MIGRATIONS) => new TripDbCore(storage, () => "upgrade-trip", () => list);
const scratch = (name: string) => env.SCRATCH.get(env.SCRATCH.idFromName(name));

describe("a populated trip database upgrades to the current schema (H.15)", () => {
  it("from 0044, through both stop_edits rebuilds, the people renames and the follower rebuild: every row and value survives", async () => {
    const result = await runInDurableObject(scratch("upgrade-0044"), async (_inst, ctx) => {
      const sql = ctx.storage.sql;
      core(ctx.storage, upTo(MIGRATIONS, "0044")).open();
      const before = seed(sql, { ...CONSTRAINED, ...peopleOverrides() });

      const db = core(ctx.storage, MIGRATIONS);
      db.open(); // what TripDatabase does when the object opens on the new code
      const waiting = await db.peopleStatus();
      const report = await db.peopleBackfill(ROSTER); // what the Worker's handle does on the first statement
      const after = await db.peopleStatus();
      const version = await db.schemaVersion(); // answers once the conversion is done (until then every call waits for the roster)
      return {
        tables: Object.keys(before).length,
        rows: Object.values(before).reduce((n, r) => n + r.length, 0),
        version: version.ok ? version.value.pending : version.error,
        waiting: waiting.ok ? waiting.value.pending : waiting.error,
        merged: report.ok ? report.value.merged : report.error,
        placeholders: report.ok ? report.value.placeholders : report.error,
        after: after.ok ? after.value.pending : after.error,
        mismatches: compare(sql, before, true),
        newTables: tablesOf(sql).filter((t) => !(t in before) && Number(sql.exec(`SELECT COUNT(*) AS n FROM "${t}"`).one().n) > 0),
        // D.3 (migration 0085): each stored day's three rates, now by code, beside the old row.
        fxDays: sql.exec("SELECT date, rate_date, rates, source FROM fx_days ORDER BY date").toArray(),
        fxRates: sql.exec("SELECT date, rate_date, aud, usd, cad, source FROM fx_rates ORDER BY date").toArray(),
      };
    });
    expect(result.tables).toBeGreaterThanOrEqual(55);
    expect(result.rows).toBe(result.tables * 2);
    expect(result.version).toEqual([]);
    expect(result.waiting).toEqual(PEOPLE_GROUPS.map((g) => g.name)); // every group had rows, so each waited for the roster
    expect(result.merged).toEqual({}); // no row folded into another
    expect(result.placeholders).toEqual([]); // every person was found on the roster
    expect(result.after).toEqual([]);
    expect(result.mismatches).toEqual([]);
    // The tables a later migration made start empty, but fx_days: 0085 fills it from fx_rates (roadmap D.3).
    expect(result.newTables).toEqual(["fx_days"]);
    expect(result.fxDays.length).toBe(result.fxRates.length);
    for (const [i, r] of result.fxRates.entries())
      expect({ ...result.fxDays[i], rates: JSON.parse(String(result.fxDays[i].rates)) }).toEqual({ date: r.date, rate_date: r.rate_date, source: r.source, rates: { AUD: r.aud, USD: r.usd, CAD: r.cad } });
  });

  it("from 0073 (every engine trip database before this batch), through 0074 and 0076: every row and value survives, new columns take their defaults", async () => {
    const result = await runInDurableObject(scratch("upgrade-0073"), async (_inst, ctx) => {
      const sql = ctx.storage.sql;
      core(ctx.storage, upTo(MIGRATIONS, "0073")).open(); // opened empty on the old code: the people groups settled then
      const before = seed(sql, CONSTRAINED);
      const db = core(ctx.storage, MIGRATIONS);
      db.open();
      const version = await db.schemaVersion();
      const waiting = await db.peopleStatus();
      return {
        tables: Object.keys(before),
        applied: version.ok ? version.value.applied.map((a) => a.name).filter((n) => n > "0073") : version.error,
        waiting: waiting.ok ? waiting.value.pending : waiting.error,
        mismatches: compare(sql, before, false),
        revisions: sql.exec("SELECT revision FROM plan_items").toArray().map((r) => r.revision),
        fingerprints: sql.exec("SELECT fingerprint FROM write_receipts").toArray().map((r) => r.fingerprint),
      };
    });
    expect(result.tables).toEqual(expect.arrayContaining(["plan_items", "plan_days", "plan_versions", "resources", "run_writes", "video_credits", "write_receipts", "family_members"]));
    expect(result.applied).toEqual(MIGRATIONS.filter((m) => m.name > "0073").map((m) => m.name));
    expect(result.waiting).toEqual([]);
    expect(result.mismatches).toEqual([]);
    expect(result.revisions).toEqual([0, 0]); // 0074: rows written before it have revision 0 until their next write
    expect(result.fingerprints).toEqual([null, null]); // 0076: receipts written before it are compared by req_hash
  });

  it("0107 marks the emails closed by hand, and only those", async () => {
    const rows = await runInDurableObject(scratch("upgrade-0107"), async (_inst, ctx) => {
      const sql = ctx.storage.sql;
      core(ctx.storage, upTo(MIGRATIONS, "0106")).open();
      const add = (id: string, synced: string | null, result: string | null) => sql.exec("INSERT INTO inbound_emails (id,user_id,subject,attachments,received_at,synced_at,result) VALUES (?,'u-ana','Your stay','[]','t0',?,?)", id, synced, result);
      add("by-hand", "t1", null);
      add("by-a-run", "t1", "Logged");
      add("waiting", null, null);
      core(ctx.storage, MIGRATIONS).open();
      return sql.exec("SELECT id, synced_at, result, finished_by_hand FROM inbound_emails ORDER BY id").toArray();
    });
    expect(rows).toEqual([
      { id: "by-a-run", synced_at: "t1", result: "Logged", finished_by_hand: null },
      { id: "by-hand", synced_at: "t1", result: null, finished_by_hand: 1 },
      { id: "waiting", synced_at: null, result: null, finished_by_hand: null },
    ]);
  });
});
