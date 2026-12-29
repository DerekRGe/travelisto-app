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
    expect(rowsOf(conv.file, "push_subscriptions")[0].user_id).toBe("u-alex");
    expect(conv.people.placeholders).toContain("Dana");
  });

  it("keeps every row: source and imported counts agree, and each skipped table says why", () => {
    const by = Object.fromEntries(conv.rows.map((r) => [r.table, r]));
    expect(conv.rows.filter((x) => x.imported !== null)).not.toHaveLength(0);
    for (const r of conv.rows.filter((x) => x.imported !== null)) expect(r.imported, r.table).toBe(r.source);
    expect(by.votes).toMatchObject({ source: 3, imported: 3 });
    expect(by.link_previews).toMatchObject({ source: 1, imported: null });
    expect(by.link_previews.note).toMatch(/shared database/);
    expect(by.d1_migrations.imported).toBeNull();
    expect(by._cf_KV.imported).toBeNull();
    expect(rowCountTable(conv.rows)[0]).toMatch(/^table\s+source\s+imported\s+note/);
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

  it("a file that is not a D1 export", () => {
    expect(() => convertDump({ dump: "CREATE TABLE a (x TEXT);", tripId: "t1" })).toThrow(/d1_migrations/);
    expect(() => convertDump({ dump: "this is not sql", tripId: "t1" })).toThrow(/could not be loaded/);
  });
});
