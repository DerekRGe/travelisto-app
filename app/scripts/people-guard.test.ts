/**
 * Names do not creep back (roadmap 2.2, finished). Inside a trip's database a person is an account id, in a column named
 * `<something>_id` (or `_ids`, `_by_id`). This fails when
 *  - a trip table has a column that is named like a person (`user`, `author`, `created_by`, `email`, ...) and is neither converted
 *    (in PEOPLE_COLUMNS), nor invitation data of someone with no account yet (INVITATION_DATA), nor a legacy name column the conversion
 *    blanks (BLANKED_NAME_COLUMNS), nor on a table nothing uses any more (OBSOLETE_TABLES). STILL_NAMES, the list of columns that still
 *    held names, is empty and stays empty.
 *  - a column in PEOPLE_COLUMNS does not exist, or is not named for what it holds.
 *  - Worker code stores the caller's display name or address in trip data (`.bind(... c.get("user") ...)`), or passes it on (every
 *    use of the display name is listed); the parameters of helpers that store a person are typed `PersonId` (worker/people.ts), so
 *    a name handed to one fails the typecheck.
 *  - an API shape (src/shared/*.ts) has a field that names a person without its `_id` sibling beside it.
 */
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PEOPLE_COLUMNS } from "../worker/trip-db/people";
import { TABLE_HOMES } from "../worker/table-homes";

const root = join(import.meta.dirname, "..");
const tripMigrations = readdirSync(join(root, "migrations")).filter((n) => n.endsWith(".sql") && !n.endsWith(".shared.sql")).sort();

function schema(): Record<string, string[]> {
  const db = new DatabaseSync(":memory:");
  for (const f of tripMigrations)
    for (const st of readFileSync(join(root, "migrations", f), "utf8").split("\n").map((l) => l.replace(/--.*$/, "")).join("\n").split(";").map((s) => s.trim()).filter(Boolean)) db.exec(st);
  const out: Record<string, string[]> = {};
  for (const t of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[])
    if ((TABLE_HOMES as Record<string, string>)[t.name] === "trip") out[t.name] = (db.prepare(`SELECT name FROM pragma_table_info('${t.name}')`).all() as { name: string }[]).map((c) => c.name);
  return out;
}

/** A column named like a person. (`name` alone is a thing's own name in most tables, so it is judged only where it is a person's: see PERSON_NAME_TABLES.) */
const PERSONISH = /^(user|email|author|author_email|owner|who|member|payer|account_email|added_by_email|invitee_email|invitee_name)$|(^|_)by$|^by_user$|^name$/;
/** Tables whose `name` column is a person's. */
const PERSON_NAME_TABLES = new Set(["family_members", "family_events", "journal_reactions"]);
/** Columns that look like a person's but are not one (a label, a kind, a room): say why. */
const NOT_A_PERSON: Record<string, string> = {
  "stop_edits.member": "'in' | 'out': whether a block puts an item in or out",
  "usage_events.name": "an event slug ('view', 'vote.set')",
  "prep_custom.who": "'group' | 'me': whose list a task is on",
  "booking_reports.cancel_by": "a date: the last day to cancel for free",
};
/** Person columns of trip tables that STILL hold a display name or address. There are none (roadmap 2.2 is finished) and none may be added. */
export const STILL_NAMES: ReadonlySet<string> = new Set<string>();
/**
 * Invitation data: a follower is on the list BEFORE they have an account (a traveler adds them, another approves, then an invitation is
 * emailed), so until they accept the record holds the address and the name they will get. Once they have joined these are NULL and
 * the roster owns them (worker/follower-records.ts; asserted in worker/family.test.ts).
 */
const INVITATION_DATA: Record<string, string> = {
  "family_members.invitee_email": "the address an invitation goes to, only until the person accepts",
  "family_members.invitee_name": "the name they will get, only until the person accepts",
  "family_events.invitee_email": "the audit row's subject while they have no account",
  "family_events.invitee_name": "the audit row's subject while they have no account",
};
/**
 * Legacy name columns the conversion read (to keep a placeholder's name) and blanked. They are not written with a name any more; the column beside each holds the
 * person. They stay until every trip database has converted (dropping them earlier would lose the name a placeholder keeps): then a migration drops them.
 */
const BLANKED_NAME_COLUMNS = new Set(["journal_posts.author", "journal_photos.added_by", "journal_reactions.name", "journal_replies.author"]);
/** Tables nothing reads or writes any more. The table stays (an old migration made it), the code does not touch it. */
const OBSOLETE_TABLES: Record<string, string> = {
  access_revocations: "the old sign-in's queue of Cloudflare Access sessions to revoke; sign-in is Better Auth now (roadmap 2.1)",
};

describe("person columns of trip tables", () => {
  const tables = schema();
  const registry = new Set(PEOPLE_COLUMNS.map((c) => `${c.table}.${c.column}`));
  const personish = Object.entries(tables).flatMap(([t, cols]) => cols.filter((c) => PERSONISH.test(c) && (c !== "name" || PERSON_NAME_TABLES.has(t))).map((c) => `${t}.${c}`)).filter((k) => !(k in NOT_A_PERSON) && !(k in INVITATION_DATA) && !BLANKED_NAME_COLUMNS.has(k) && !(k.split(".")[0] in OBSOLETE_TABLES));

  it("every column named like a person is converted to an id (or is classified above)", () => {
    const unexpected = personish.filter((k) => !registry.has(k) && !STILL_NAMES.has(k));
    expect(unexpected, `A trip table has a column named like a person that holds no account id: ${unexpected.join(", ")}.\nTrip data refers to a person by account id (user.id), in a column named <role>_id, <role>_ids or <role>_by_id, and the display name is looked up from the roster when it is shown (worker/people.ts). Name the column that way, add it to PEOPLE_COLUMNS (worker/trip-db/people.ts) in a group with a migration, and store c.get("userId"). If it is not a person at all, add it to NOT_A_PERSON in this test with the reason.`).toEqual([]);
  });

  it("no column holds a display name any more, and none can be added to that list", () => {
    expect([...STILL_NAMES], "STILL_NAMES is empty for good: convert the column to an id instead of listing it").toEqual([]);
  });

  it("the classified exceptions are real columns, and the obsolete tables are used by no code", () => {
    const all = Object.entries(tables).flatMap(([t, cols]) => cols.map((c) => `${t}.${c}`));
    for (const k of [...Object.keys(INVITATION_DATA), ...BLANKED_NAME_COLUMNS]) expect(all, `${k} is classified in this test but is not a column (dropped? take it off the list)`).toContain(k);
    for (const t of Object.keys(OBSOLETE_TABLES)) {
      expect(Object.keys(tables), `${t} is listed as obsolete but is not a trip table`).toContain(t);
      const users: string[] = [];
      for (const dir of ["worker", "src", "scripts", "e2e"]) {
        const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === "node_modules" ? [] : walk(join(d, e.name))) : [join(d, e.name)]));
        for (const f of walk(join(root, dir))) if (/\.(ts|tsx)$/.test(f) && !/\.test\.|table-homes\.ts$|people-guard/.test(f) && readFileSync(f, "utf8").includes(t)) users.push(f.slice(root.length + 1));
      }
      expect(users, `${t} is obsolete (${OBSOLETE_TABLES[t]}): no code may read or write it`).toEqual([]);
    }
  });

  it("every converted column exists, and is named for an id", () => {
    for (const c of PEOPLE_COLUMNS) {
      expect(tables[c.table], `PEOPLE_COLUMNS names a table that does not exist: ${c.table}`).toBeDefined();
      expect(tables[c.table], `${c.table}.${c.column} is in PEOPLE_COLUMNS but is not a column`).toContain(c.column);
    }
    const named = PEOPLE_COLUMNS.filter((c) => c.shape !== "objects");
    expect(named).not.toHaveLength(0);
    for (const c of named) expect(c.column, `${c.table}.${c.column} holds people: name it <role>_id, <role>_ids, or <role>_by_id`).toMatch(/_ids?$|_by_id$/);
  });

  it("no migration from 2.2 on adds a column named like a person without it being an id column", () => {
    const added = tripMigrations
      .filter((n) => n >= "0055")
      .flatMap((n) => [...readFileSync(join(root, "migrations", n), "utf8").replace(/--.*$/gm, "").matchAll(/(?:ADD COLUMN|RENAME COLUMN \w+ TO)\s+"?(\w+)"?/gi)].map((m) => m[1]));
    expect(added.filter((c) => PERSONISH.test(c)), "a new column named like a person: name it <role>_id / _ids / _by_id").toEqual([]);
  });
});

describe("Worker code stores ids, not names", () => {
  /**
   * `c.get("user")` is the caller's DISPLAY NAME. Passed on to a helper (insertBooking(c, d, c.get("user")), putAttachment({ user: ... }))
   * the `.bind()` scan below cannot see it, so two things hold: the parameters that end up in a person column are typed `PersonId`
   * (worker/people.ts: a branded string, so a name fails the typecheck), and every remaining use of the name is on this list, by
   * file, each with its reason. The list can only shrink; a new use must say why it is not `c.get("userId")`.
   */
  const NAME_USES: Record<string, { count: number; why: string }> = {
    "account-routes.ts": { count: 1, why: "the inviter's name for the invitation email's text" },
    "backlog.ts": { count: 3, why: "the name in the response (the stored column is created_by_id)" },
    "checklist.ts": { count: 1, why: "the name in the response" },
    "journal-social.ts": { count: 1, why: "the name in the response (author_id is stored)" },
    "journal.ts": { count: 1, why: "the name in the notification text" },
    "prep.ts": { count: 3, why: "the name in the response" },
    "quotes.ts": { count: 1, why: "the name in the response" },
    "spend-prompts.ts": { count: 1, why: "the name in the response" },
    "state.ts": { count: 2, why: "/api/me and the state payload's `me.name`" },
    "stop-edits.ts": { count: 1, why: "the name in the response" },
    "stops.ts": { count: 2, why: "the name in the response" },
  };
  it("every use of the caller's display name is accounted for", () => {
    const names = readdirSync(join(root, "worker")).filter((n) => n.endsWith(".ts") && !n.includes(".test.") && !n.startsWith("test-"));
    const found: Record<string, number> = {};
    for (const f of names) {
      const n = [...readFileSync(join(root, "worker", f), "utf8").replace(/\/\/.*$/gm, "").matchAll(/c\.get\("user"\)/g)].length;
      if (n) found[f] = n;
    }
    const wrong = Object.entries(found).filter(([f, n]) => (NAME_USES[f]?.count ?? 0) !== n).map(([f, n]) => `${f}: ${n} use(s), allowed ${NAME_USES[f]?.count ?? 0}`);
    const gone = Object.entries(NAME_USES).filter(([f, u]) => u.count > 0 && !(f in found)).map(([f]) => f);
    expect(wrong, `c.get("user") is the display name. Store and compare c.get("userId") (a PersonId) and resolve the name with nameOf() when it is shown (worker/people.ts). If the name is only shown, add the file and the reason to NAME_USES in this test: ${wrong.join("; ")}`).toEqual([]);
    expect(gone, `Take these off NAME_USES (the uses are gone): ${gone.join(", ")}`).toEqual([]);
  });

  /** Files that still bind the caller's name or address into trip data: the work that remains. Only this list may shrink. */
  const STILL_BINDS_NAMES = new Set<string>(); // none: every file stores ids
  const files = readdirSync(join(root, "worker")).filter((n) => n.endsWith(".ts") && !n.includes(".test.") && !n.startsWith("test-"));

  it("no .bind() carries c.get(\"user\") or c.get(\"email\") into a trip table outside the files that have not been converted", () => {
    const offenders: string[] = [];
    for (const f of files) {
      const src = readFileSync(join(root, "worker", f), "utf8");
      const hits = [...src.matchAll(/\.bind\([^)]*c\.get\("(?:user|email)"\)[^)]*\)/g)].length;
      if (hits && !STILL_BINDS_NAMES.has(f)) offenders.push(`${f} (${hits})`);
    }
    const stale = [...STILL_BINDS_NAMES].filter((f) => !files.includes(f) || ![...readFileSync(join(root, "worker", f), "utf8").matchAll(/\.bind\([^)]*c\.get\("(?:user|email)"\)[^)]*\)/g)].length);
    expect(stale, `Take these off STILL_BINDS_NAMES (they store ids now): ${stale.join(", ")}`).toEqual([]);
    expect(offenders, `Store the account id (c.get("userId")), not the name or address, in trip data; the name is resolved when it is shown (worker/people.ts nameOf). Files: ${offenders.join(", ")}`).toEqual([]);
  });
});

describe("API shapes carry the id beside every name", () => {
  /**
   * A field that names a person (`user`, `owner`, `set_by`, `paid_by`, `author`, ...) holds the display name the app shows; the app compares
   * ids to know whose something is, so every such field has its `<field>_id` sibling in the same interface (src/shared/*.ts). The few that
   * cannot say why.
   */
  const NAMES = /(?<![\w.])(user|owner|set_by|created_by|paid_by|updated_by|approved_by|added_by|by_user|author|reverted_by|deleted_by|payer)\??:/g;
  const EXEMPT: Record<string, string> = {
    "Me.added_by": "shown in the follower's welcome only; never compared",
    "BookingPaid.paid_by": "a request: takes an id or, for one release, a name",
    "NewBookingReport.paid_by": "a request: takes an id or, for one release, a name",
    "NewExpense.paid_by": "a request: takes an id or, for one release, a name",
    "CanonicalPayment.payer": "computed in the app from a booking report (payerOf), not a payload",
    "ToPay.payer": "computed in the app from a booking report (payerOf), not a payload",
  };
  it("every field of src/shared that names a person has its _id sibling", () => {
    const missing: string[] = [];
    const dir = join(root, "src", "shared");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".ts") && !n.includes(".test."))) {
      const src = readFileSync(join(dir, f), "utf8");
      for (const m of src.matchAll(/(?:export )?interface (\w+)[^{]*\{/g)) {
        let i = (m.index ?? 0) + m[0].length;
        let depth = 1;
        const start = i;
        while (depth && i < src.length) {
          depth += (src[i] === "{" ? 1 : 0) - (src[i] === "}" ? 1 : 0);
          i++;
        }
        const block = src.slice(start, i).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
        for (const n of block.matchAll(NAMES)) if (!new RegExp(`(?<![\\w])${n[1]}_ids?\\??:`).test(block) && !(`${m[1]}.${n[1]}` in EXEMPT)) missing.push(`${f}: ${m[1]}.${n[1]}`);
      }
    }
    expect(missing, `These fields name a person but have no _id sibling. Add \`<field>_id?: string\` beside each (the server sends it: worker/people.ts named() keeps the id next to the name), or say in EXEMPT why it cannot: ${missing.join(", ")}`).toEqual([]);
  });
});
