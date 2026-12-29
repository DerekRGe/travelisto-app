/**
 * Finds every log call in source text, for the logging contract tests (worker/log.contract.test.ts,
 * src/lib/log.contract.test.ts). Pure string work, no file access: each test reads the files its own way.
 *
 *   scanLogCalls("worker/fx.ts", text) → [{ file, line, logger: "log", level: "warn", event: "fx.rates_unavailable", keys: [] }]
 */
export interface LogCall {
  file: string;
  line: number;
  /** log (worker), clientLog (app), swLog (service worker), scriptLog (scripts), emit / cronStep / outbound (worker helpers). */
  logger: "log" | "clientLog" | "swLog" | "scriptLog" | "emit" | "cronStep" | "outbound" | "time";
  /** The level of a direct call (log.warn → "warn"); helpers choose theirs by outcome. */
  level?: string;
  event: string;
  /** Field keys of the literal object passed as fields (spreads skipped); null when the fields aren't a literal. */
  keys: string[] | null;
}

/** Split a call's argument text at top-level commas (strings, template literals and brackets respected). */
export function splitArgs(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      cur += ch;
      if (ch === "\\") {
        cur += text[++i] ?? "";
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === "(" || ch === "{" || ch === "[") depth++;
    if (ch === ")" || ch === "}" || ch === "]") {
      if (depth === 0) {
        if (cur.trim()) out.push(cur.trim());
        return out;
      }
      depth--;
    }
    if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Top-level keys of an object literal's text (`{ a: 1, b, ...c }` → ["a", "b"]); null if it isn't a literal. */
export function literalKeys(arg: string | undefined): string[] | null {
  if (arg === undefined || arg === "undefined") return [];
  const s = arg.trim();
  if (!s.startsWith("{") || !s.endsWith("}")) return null;
  return splitArgs(s.slice(1))
    .filter((e) => e && !e.startsWith("..."))
    .map((e) => e.match(/^["']?([A-Za-z_$][\w$]*)["']?\s*(?::|$)/)?.[1])
    .filter((k): k is string => !!k);
}

const PATTERNS: { re: RegExp; logger: LogCall["logger"] }[] = [
  { re: /\b(log|clientLog|scriptLog)\.(debug|info|warn|error)\(\s*["']([^"']+)["']/g, logger: "log" },
  { re: /\bswLog\(\s*["']([^"']+)["']/g, logger: "swLog" },
  { re: /\bemit\(\s*(?:["'](debug|info|warn|error)["']|[A-Za-z_$][\w$.]*)\s*,\s*["']([^"']+)["']/g, logger: "emit" },
  { re: /\blog\.time\(\s*["']([^"']+)["']/g, logger: "time" },
  { re: /\bcronStep\(\s*["']([^"']+)["']/g, logger: "cronStep" },
  { re: /\blog\.outbound\(/g, logger: "outbound" },
];

/**
 * Comments out, line numbers kept: an example in a doc comment is not a call. Line-based on purpose (a string such
 * as "/api/*" must not open a comment): block comments that start a line, and ` // ` comments.
 */
export function stripComments(text: string): string {
  let inBlock = false;
  return text
    .split("\n")
    .map((line) => {
      if (inBlock) {
        const end = line.indexOf("*/");
        if (end === -1) return "";
        inBlock = false;
        line = line.slice(end + 2);
      } else if (/^\s*\/\*/.test(line)) {
        const end = line.indexOf("*/", line.indexOf("/*") + 2);
        if (end === -1) {
          inBlock = true;
          return "";
        }
        line = line.slice(end + 2);
      }
      return line.replace(/^\s*\/\/.*$/, "").replace(/\s\/\/\s.*$/, "");
    })
    .join("\n");
}

export function scanLogCalls(file: string, source: string): LogCall[] {
  const text = stripComments(source);
  const calls: LogCall[] = [];
  const lineOf = (i: number) => text.slice(0, i).split("\n").length;
  for (const { re, logger } of PATTERNS) {
    for (const m of text.matchAll(re)) {
      const at = m.index ?? 0;
      const after = text.slice(at + m[0].length);
      const args = splitArgs(after.replace(/^\s*,?/, ""));
      if (logger === "log") {
        const who = m[1] as "log" | "clientLog" | "scriptLog";
        const level = m[2];
        // log.error(event, err, fields) has the error first; the others take fields first.
        calls.push({ file, line: lineOf(at), logger: who, level, event: m[3], keys: literalKeys(level === "error" ? args[1] : args[0]) });
      } else if (logger === "swLog") calls.push({ file, line: lineOf(at), logger, level: /"warn"/.test(args[1] ?? "") ? "warn" : "error", event: m[1], keys: [] });
      else if (logger === "emit") calls.push({ file, line: lineOf(at), logger, level: m[1], event: m[2], keys: literalKeys(args[0]) });
      else if (logger === "time") calls.push({ file, line: lineOf(at), logger, event: m[1], keys: literalKeys(args[1]) });
      else if (logger === "cronStep") calls.push({ file, line: lineOf(at), logger, event: "cron.step.finish", keys: ["step"] });
      else {
        // log.outbound(host, fn, fields): the fields of `http.outbound`, plus the host.
        const all = splitArgs(after);
        if (file.endsWith("worker/log.ts")) continue; // its own definition
        calls.push({ file, line: lineOf(at), logger, event: "http.outbound", keys: [...(literalKeys(all[2]) ?? []), "host"] });
      }
    }
  }
  return calls;
}
