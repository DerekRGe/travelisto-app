/**
 * Splits a migration file into statements for `ctx.storage.sql.exec`, one statement per call.
 *
 * Why it exists: workerd's `sql.exec(text)` takes several statements but throws "SQL code did not contain a
 * statement" when the text ends in a comment after the last `;` (e.g. `... ADD COLUMN x TEXT; -- note`). The earlier
 * migrations do that in several files (found by the survey test), and D1 accepts them. So the runner splits
 * itself. Comments inside a statement are kept (so sqlite_master.sql matches D1's byte for byte); a piece that is
 * only comments is dropped. The file on disk is never changed.
 *
 * Respects: '..' "..." `..` [..] literals, -- and block comments, and CREATE TRIGGER bodies (BEGIN ... END;).
 * The migration corpus has no triggers, no `;` inside a literal, no PRAGMA, no BEGIN/COMMIT.
 */
export function splitSql(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  let i = 0;
  let inTrigger = false;
  let sawBegin = false;
  let hasCode = false;
  const flush = () => {
    const s = cur.trim();
    if (s && hasCode) out.push(s);
    hasCode = false;
    cur = "";
    inTrigger = false;
    sawBegin = false;
  };
  const wordAt = (idx: number) => /^[A-Za-z_]+/.exec(text.slice(idx, idx + 16))?.[0].toUpperCase() ?? "";
  while (i < text.length) {
    const c = text[i];
    const n = text[i + 1];
    if (c === "-" && n === "-") {
      const start = i;
      while (i < text.length && text[i] !== "\n") i++;
      cur += text.slice(start, i);
      continue;
    }
    if (c === "/" && n === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end < 0 ? text.length : end + 2;
      cur += text.slice(i, stop);
      i = stop;
      continue;
    }
    if (c === "'" || c === '"' || c === "`" || c === "[") {
      const close = c === "[" ? "]" : c;
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === close) {
          if (close !== "]" && text[j + 1] === close) { j += 2; continue; } // doubled quote escape
          break;
        }
        j++;
      }
      cur += text.slice(i, j + 1);
      hasCode = true;
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_]/.test(c) && !/[A-Za-z0-9_]/.test(text[i - 1] ?? " ")) {
      const w = wordAt(i);
      if (w === "TRIGGER" && /^\s*CREATE\s+(TEMP\s+|TEMPORARY\s+)?$/i.test(cur.slice(0, cur.length).replace(/\s+/g, " ").trim() + " ")) inTrigger = true;
      if (inTrigger && w === "BEGIN") sawBegin = true;
      cur += text.slice(i, i + w.length || 1);
      hasCode = true;
      i += w.length || 1;
      continue;
    }
    if (c === ";") {
      const endsTrigger = !inTrigger || (sawBegin && /\bEND\s*$/i.test(cur));
      if (endsTrigger) { flush(); i++; continue; }
    }
    cur += c;
    if (!/\s/.test(c)) hasCode = true;
    i++;
  }
  flush();
  return out;
}
