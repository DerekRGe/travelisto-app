/** Every table has a home (worker/table-homes.ts), and the helpers that read a statement's tables agree with it. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { homeOf, misplacedTable, TABLE_HOMES, tablesIn } from "./table-homes";

const dir = join(import.meta.dirname, "..", "migrations");
function tablesInMigrations(): { all: string[]; sharedFileTables: string[] } {
  const tables = new Set<string>();
  const sharedFileTables = new Set<string>();
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) {
    const sql = readFileSync(join(dir, f), "utf8").replace(/--.*$/gm, "");
    for (const stmt of sql.split(";")) {
      const create = stmt.match(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?(\w+)/i);
      const drop = stmt.match(/DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?["`]?(\w+)/i);
      const rename = stmt.match(/ALTER\s+TABLE\s+["`]?(\w+)["`]?\s+RENAME\s+TO\s+["`]?(\w+)/i);
      if (create) {
        tables.add(create[1]);
        if (f.endsWith(".shared.sql")) sharedFileTables.add(create[1]);
      }
      if (drop) tables.delete(drop[1]);
      if (rename) {
        tables.delete(rename[1]);
        tables.add(rename[2]);
      }
    }
  }
  return { all: [...tables].sort(), sharedFileTables: [...sharedFileTables] };
}

describe("table homes", () => {
  it("lists every table the migrations create, and nothing else", () => {
    // A new migration's table lands here: add it to TABLE_HOMES in worker/table-homes.ts. Shared only if it is
    // platform plumbing or a cache of public facts; the default is "trip".
    expect(Object.keys(TABLE_HOMES).sort()).toEqual(tablesInMigrations().all);
  });

  it("puts every table of a *.shared.sql migration in the shared database", () => {
    const shared = tablesInMigrations().sharedFileTables;
    expect(shared).not.toHaveLength(0);
    for (const t of shared) expect(homeOf(t), `${t} is created by a *.shared.sql file`).toBe("shared");
  });

  it("finds the tables a statement touches, and the one in the wrong home", () => {
    expect(tablesIn("INSERT INTO pending_r2_deletions (r2_key) SELECT r2_key FROM journal_photos WHERE id=? AND note='from x'")).toEqual(["pending_r2_deletions", "journal_photos"]);
    expect(tablesIn("DELETE FROM votes WHERE target_id IN (SELECT id FROM backlog)")).toEqual(["votes", "backlog"]);
    expect(tablesIn("UPDATE expenses SET a=1")).toEqual(["expenses"]);
    expect(tablesIn("INSERT OR REPLACE INTO meta (key) VALUES ('from votes')")).toEqual(["meta"]);
    expect(misplacedTable("SELECT * FROM trips WHERE hostname=?", "trip")).toBe("trips");
    expect(misplacedTable("SELECT * FROM expenses", "shared")).toBe("expenses");
    expect(misplacedTable("SELECT * FROM expenses e JOIN votes v ON 1", "trip")).toBeUndefined();
  });
});
