/**
 * Test support for the populated upgrade tests (roadmap H.15, audit C10): rows for every column of every table a database has at an
 * older schema point, and the comparison of each value with what it became after the upgrade.
 *
 * Each row's values are distinct per table, column and row (`<table>.<column>.<row>` for text, a number made from the row and the
 * column's position otherwise), so a value that moved to the wrong column, a column that was dropped or not copied by a rebuild, or a
 * row that was lost all show as a mismatch. A test gives the values a CHECK, a foreign key or the people conversion needs.
 * Invented data only: no trip, place or person.
 */

export interface Column {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}
export type Row = Record<string, unknown>;
/** A value for row `r` (1-based) of one column, keyed `table.column`. */
export type Overrides = Record<string, (r: number) => unknown>;

const isInt = (type: string) => /INT/i.test(type);
const isReal = (type: string) => /REAL|FLOA|DOUB/i.test(type);

/** `n` rows for `table`, one value per column: an override when there is one, else a value only this table, column and row has. */
export function rowsFor(table: string, columns: readonly Column[], overrides: Overrides, n = 2): Row[] {
  return Array.from({ length: n }, (_, i) => {
    const r = i + 1;
    return Object.fromEntries(
      columns.map((c, j) => {
        const o = overrides[`${table}.${c.name}`];
        if (o) return [c.name, o(r)];
        if (isInt(c.type)) return [c.name, r * 1000 + j + 1];
        if (isReal(c.type)) return [c.name, r * 1000 + j + 0.5];
        return [c.name, `${table}.${c.name}.${r}`];
      }),
    );
  });
}

/** The INSERT for one row (quoted names: Better Auth's tables use camelCase and `user` is a keyword). */
export function insertFor(table: string, row: Row): { sql: string; binds: unknown[] } {
  const names = Object.keys(row);
  return { sql: `INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`, binds: Object.values(row) };
}

/** The value a column's DEFAULT clause gives (PRAGMA table_info's `dflt_value`): NULL, a number or a quoted string. */
export function defaultValue(dflt: string | null): unknown {
  if (dflt === null || /^null$/i.test(dflt)) return null;
  if (/^-?\d+(\.\d+)?$/.test(dflt)) return Number(dflt);
  const m = /^'(.*)'$/s.exec(dflt);
  return m ? m[1].replaceAll("''", "'") : dflt;
}

/** Tables whose rows a parent must exist for (a foreign key), inserted first. */
export function parentsFirst(tables: readonly string[], parents: readonly string[]): string[] {
  return [...parents.filter((p) => tables.includes(p)), ...tables.filter((t) => !parents.includes(t))];
}

/** Older schema points are named by the last migration file applied: "0044" applies every file up to and including 0044_*.sql. */
export const upTo = <M extends { name: string }>(migrations: readonly M[], last: string): M[] => migrations.filter((m) => m.name.slice(0, 4) <= last);
