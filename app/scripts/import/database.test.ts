import { describe, expect, it } from "vitest";
import { parseHeader, parseInsert, SECTION_TABLES } from "../../worker/trip-db/sql-dump";
import { convertDump, DB_COLUMN_RENAMES, rowCountTable, tripMigrations } from "./database";
import { OLD_LEVEL, oldDump } from "./test-dump";

const ROSTER = [
  { id: "u-alex", name: "Alex", email: "alex@example.test" },
  { id: "u-blair", name: "Blair", email: "" },
];

/** The rows of one table in a converted file, as column -> text. */
function rowsOf(file: string, table: string): Record<string, string | null>[] {
  return file
    .split("\n")
    .filter((l) => l.startsWith(`INSERT INTO "${table}" `))
    .map((l) => {
      const p = parseInsert(l);
      return Object.fromEntries(p.columns.map((c, i) => [c, typeof p.cells[i] === "string" || p.cells[i] === null ? (p.cells[i] as string | null) : JSON.stringify(p.cells[i])]));
    });
}

describe("convertDump: an older app's database becomes a file the import route takes", () => {
  const conv = convertDump({ dump: oldDump(), tripId: "t1", roster: ROSTER });

  it("finds the dump's level and replays the engine's later migrations over it", () => {
    expect(conv.level).toBe(OLD_LEVEL);
    expect(conv.replayed).toBe(tripMigrations().filter((m) => m.name > OLD_LEVEL).length);
    expect(conv.problems).toEqual([]);
  });

  it("writes a file with this engine's header: every migration the trip database has, and the counts it will check", () => {
    const head = parseHeader(conv.file.slice(0, conv.file.indexOf(SECTION_TABLES)).split("\n"));
    expect(head.migrations).toEqual(tripMigrations().map((m) => m.name));
    expect(head.tripId).toBe("t1");
    expect(head.tables.votes).toBe(3);
    expect(conv.file).toMatch(/-- end: rows=\d+\n$/);
  });

  it("turns names and addresses into account ids by the roster, and an unmatched name into a placeholder", () => {
    expect(rowsOf(conv.file, "votes").map((r) => r.user_id).sort()).toEqual(["ghost:Dana", "u-alex", "u-blair"]);
    const ex = rowsOf(conv.file, "expenses")[0];
    expect(ex.paid_by_id).toBe("u-alex");
    expect(JSON.parse(ex.split_ids as string)).toEqual(["u-alex", "u-blair"]);
    expect(JSON.parse(ex.shares_by_id as string)).toEqual({ "u-alex": 30, "u-blair": 20 });
    expect(JSON.parse(rowsOf(conv.file, "booking_reports")[0].traveler_ids as string)).toEqual(["u-alex", "u-blair"]);
    expect(rowsOf(conv.file, "journal_posts")[0].author_id).toBe("u-alex"); // matched by its address
    expect(conv.people.placeholders).toEqual(["Dana"]); // only who the file still holds: not the address whose language moved to a follower's record
  });

  it("keeps every row: source and imported counts agree, and each skipped table says why", () => {
    const by = Object.fromEntries(conv.rows.map((r) => [r.table, r]));
    expect(conv.rows.filter((x) => x.imported !== null)).not.toHaveLength(0);
    const explained = ["user_prefs", "fx_days"]; // the two below: a count that differs for a stated reason
    for (const r of conv.rows.filter((x) => x.imported !== null && !explained.includes(x.table))) expect(r.imported, r.table).toBe(r.source);
    expect(by.votes).toMatchObject({ source: 3, imported: 3 });
    expect(by.link_previews).toMatchObject({ source: 1, imported: null });
    expect(by.link_previews.note).toMatch(/shared database/);
    expect(by.d1_migrations.imported).toBeNull();
    expect(by._cf_KV.imported).toBeNull();
    expect(rowCountTable(conv.rows)[0]).toMatch(/^table\s+source\s+imported\s+note/);
  });

  it("leaves every notification choice, device and waiting message behind, and says so", () => {
    for (const table of ["push_subscriptions", "notify_prefs", "notify_pending", "notify_journal_pending"]) {
      expect(conv.rows.find((r) => r.table === table), table).toMatchObject({ source: 1, imported: null, note: expect.stringMatching(/left behind on purpose/) });
      expect(rowsOf(conv.file, table), table).toEqual([]);
      expect(conv.written[table], table).toBeUndefined();
    }
  });

  it("explains a follower's language that moved onto their record, and keeps it there", () => {
    expect(conv.rows.find((r) => r.table === "user_prefs")).toMatchObject({ source: 1, imported: 0, note: expect.stringMatching(/1 row\(s\) moved onto the follower records/) });
    expect(rowsOf(conv.file, "family_members")[0]).toMatchObject({ invitee_email: "dana@example.test", invitee_lang: "es-MX" });
  });

  it("keeps the language a follower chose themselves over the one they were invited with", () => {
    const preset = [...tripMigrations(), { name: "9999_invited_in.sql", sql: "UPDATE family_members SET invitee_lang='en';" }];
    expect(rowsOf(convertDump({ dump: oldDump(), tripId: "t1", roster: ROSTER, migrations: preset }).file, "family_members")[0].invitee_lang).toBe("es-MX");
  });

  it("explains the day rates a later migration makes from the old table", () => {
    expect(conv.rows.find((r) => r.table === "fx_days")).toMatchObject({ source: 0, imported: 1, note: expect.stringMatching(/made from fx_rates/) });
    const [day] = rowsOf(conv.file, "fx_days");
    expect(day.date).toBe("2027-02-10");
    expect(JSON.parse(day.rates as string)).toEqual({ AUD: 4.5, USD: 7, CAD: 5.25 });
  });

  it("carries the keys the rows name, for the files check", () => {
    expect(conv.fileKeys).toEqual(
      expect.arrayContaining([
        { table: "attachments", id: "at-1", key: "uploads/item-1/at-1-ticket.pdf", contentType: "application/pdf" },
        { table: "journal_photos", id: "ph-1", key: "journal/j-1/ph-1", contentType: "image/webp" },
      ]),
    );
  });
});

describe("the older app's original column names", () => {
  it("are renamed to the engine's, and the rows survive", () => {
    const conv = convertDump({ dump: oldDump({ original: true }), tripId: "t1", roster: ROSTER });
    expect(conv.problems).toEqual([]);
    expect(conv.columnSet).toBe("original");
    expect(conv.renamed).toEqual(expect.arrayContaining(["expenses.amount_cny -> amount_local", "booking_reports.cost_cny -> cost_local", "journal_posts.item_name_zh -> item_name_local", "stop_edits.title_zh -> title_local"]));
    expect(rowsOf(conv.file, "expenses")[0].amount_local).toBe(JSON.stringify({ r: "50.0" }));
  });

  it("has a declared mapping with a reason for each entry", () => {
    expect(DB_COLUMN_RENAMES.length).toBeGreaterThanOrEqual(6);
    for (const r of DB_COLUMN_RENAMES) expect(r.why).not.toBe("");
  });
});

describe("a dump at an older level than the 48th", () => {
  it("is brought up through the migrations it lacks", () => {
    const conv = convertDump({ dump: oldDump({ upTo: "0045_stop_blocks.sql" }), tripId: "t1", roster: ROSTER });
    expect(conv.level).toBe("0045_stop_blocks.sql");
    expect(conv.problems).toEqual([]);
    expect(conv.replayed).toBe(tripMigrations().filter((m) => m.name > "0045_stop_blocks.sql").length);
  });
});

describe("what makes the import refuse", () => {
  it("a table the engine has no home for, with rows", () => {
    const conv = convertDump({ dump: oldDump({ strangeTable: true }), tripId: "t1" });
    expect(conv.problems.join("\n")).toMatch(/legacy_notes/);
  });

  it("a column no mapping names: reported, never dropped", () => {
    const conv = convertDump({ dump: `${oldDump()}ALTER TABLE votes ADD COLUMN mystery TEXT;\n`, tripId: "t1" });
    expect(conv.problems.join("\n")).toMatch(/votes\.mystery/);
  });

  it("a count that changes for no stated reason", () => {
    const migrations = [...tripMigrations(), { name: "9999_loses_rows.sql", sql: "DELETE FROM votes WHERE value = 1;" }];
    const conv = convertDump({ dump: oldDump(), tripId: "t1", migrations });
    expect(conv.problems.join("\n")).toMatch(/votes: 3 rows in the dump, 1 after conversion/);
  });

  it("a language that no follower record could take", () => {
    const conv = convertDump({ dump: `${oldDump()}INSERT INTO user_prefs (email,lang,updated_at) VALUES ('casey@example.test','es-MX','2026-11-03T00:00:00Z');\n`, tripId: "t1", roster: ROSTER });
    expect(conv.problems).toEqual([expect.stringMatching(/user_prefs: 2 rows in the dump, 0 after conversion \(1 explained/)]);
  });

  it("rows in a table a migration fills, when they are not one for each old row", () => {
    const migrations = [...tripMigrations(), { name: "9999_extra_rate.sql", sql: "INSERT INTO fx_days VALUES ('2027-02-11','2027-02-11','{}','test','2026-11-03T00:00:00Z');" }];
    expect(convertDump({ dump: oldDump(), tripId: "t1", roster: ROSTER, migrations }).problems).toEqual([expect.stringMatching(/fx_days holds 2 rows, and fx_rates.*, 1$/)]);
    const lost = [...tripMigrations(), { name: "9999_no_rates.sql", sql: "DELETE FROM fx_days;" }];
    expect(convertDump({ dump: oldDump(), tripId: "t1", roster: ROSTER, migrations: lost }).problems).toEqual([expect.stringMatching(/fx_days holds 0 rows/)]);
  });

  it("a file that is not a D1 export", () => {
    expect(() => convertDump({ dump: "CREATE TABLE a (x TEXT);", tripId: "t1" })).toThrow(/d1_migrations/);
    expect(() => convertDump({ dump: "this is not sql", tripId: "t1" })).toThrow(/could not be loaded/);
  });
});
