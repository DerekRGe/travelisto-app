/**
 * The word "vote" is not interface text (roadmap O.16e; AGENTS.md conventions, DESIGN.md Do's and Don'ts).
 *
 * People react to options, approve proposals and choose in a group decision. In English this fails on vote, votes, voted, voting,
 * voter; in Spanish (es-MX) on votar, voto, votos, votación, votaciones and their forms. What it reads is the string values
 * of the interface's text, as written in the code:
 *   - every string in `app/src/i18n/` (the catalogues) and in the portal's text (`app/src/portal/text.ts`);
 *   - in the rest of `app/src` and `app/worker` (components, emails, notifications, sign-in pages) a string that reads as words
 *     (it has a space in it and is not SQL).
 * Not interface text, so not read: comments, object keys, identifiers and function names (`VoteButtons`, `people.vote`), a
 * single word with no space outside the catalogues (`"vote"` as a query parameter), SQL, and usage-event names (`vote.set`).
 * A string that truly must keep the word is listed in ALLOW as `file :: string` with its reason; an entry that no longer matches fails.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { parse } from "@babel/parser";
import { describe, expect, it } from "vitest";

const APP = join(import.meta.dirname, "..");

/** `file :: string` and why it stays. */
const ALLOW: Record<string, string> = {};

const VOTE = /\b(?:vote|votes|voted|voting|voter|voters|votar|votas?|votan|votamos|voto|votos|votó|votación|votacion|votaciones)\b/i;
/** A SQL statement, in capitals and with its shape ("Update your vote" is not one): SELECT … FROM, INSERT INTO, UPDATE t SET, DELETE FROM, DDL. */
const SQL = /^(?:SELECT\b[\s\S]*\bFROM\b|INSERT\s+(?:OR\s+\w+\s+)?INTO\b|UPDATE\s+\w+\s+SET\b|DELETE\s+FROM\b|(?:CREATE|ALTER|DROP)\s+(?:TABLE|INDEX|VIEW|TRIGGER)\b|PRAGMA\s|WITH\s+\w+\s+AS\b)/;

type BNode = { type: string; start?: number | null; [k: string]: unknown };

/**
 * Each piece of text the code holds, read with the Babel parser (as test-audit.ts does) so nothing is guessed: string literals,
 * template parts (a template's `${…}` is read on its own) and JSX text between tags. Comments are never text. A string that is an
 * object key, an import or export path or a type is not interface text.
 */
function texts(code: string): { pos: number; value: string; jsx: boolean }[] {
  const ast = parse(code, { sourceType: "module", plugins: ["typescript", "jsx"], errorRecovery: true }) as unknown as BNode;
  const out: { pos: number; value: string; jsx: boolean }[] = [];
  const skip = new Set<unknown>();
  const inJsx = new Set<unknown>();
  const visit = (n: unknown): void => {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) return n.forEach(visit);
    const node = n as BNode;
    if (typeof node.type !== "string") return;
    if ((node.type === "ObjectProperty" || node.type === "ClassProperty" || node.type === "TSPropertySignature") && !node.computed) skip.add(node.key);
    if (node.type === "ImportDeclaration" || node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") skip.add(node.source);
    if (node.type === "TSLiteralType") return;
    // Attributes a person reads or hears; `data-*`, `className` and the like are identifiers.
    if (node.type === "JSXAttribute" && /^(?:aria-label|aria-description|title|alt|placeholder|label)$/.test(String((node.name as { name?: unknown })?.name))) inJsx.add(node.value);
    if (!skip.has(node)) {
      if (node.type === "StringLiteral") out.push({ pos: node.start ?? 0, value: String(node.value), jsx: inJsx.has(node) });
      else if (node.type === "TemplateElement") out.push({ pos: node.start ?? 0, value: String((node.value as { cooked?: string; raw: string }).cooked ?? (node.value as { raw: string }).raw), jsx: false });
      else if (node.type === "JSXText" && String(node.value).trim()) out.push({ pos: node.start ?? 0, value: String(node.value), jsx: true });
    }
    for (const [k, v] of Object.entries(node)) if (k !== "loc" && k !== "start" && k !== "end" && k !== "extra" && k !== "comments" && !k.endsWith("Comments")) visit(v);
  };
  visit(ast);
  return out;
}

/**
 * Words in interface text. `strict` (the translation catalogues): every string counts. Elsewhere a one-word string is taken for an
 * identifier ("vote" as a query value or a kind), so only a string with a space in it, and all JSX text, is read.
 */
export function voteStringsIn(text: string, strict: boolean): { line: number; value: string }[] {
  const out: { line: number; value: string }[] = [];
  for (const t of texts(text)) {
    const value = t.value.trim();
    if (!VOTE.test(value) || SQL.test(value)) continue;
    if (!strict && !t.jsx && !/\s/.test(value)) continue;
    out.push({ line: text.slice(0, t.pos).split("\n").length, value });
  }
  return out.sort((a, b) => a.line - b.line);
}

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "test" || name === "node_modules" ? [] : sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith(".d.ts") ? [path] : [];
  });
}

const found = [...sources(join(APP, "src")), ...sources(join(APP, "worker"))].flatMap((path) => {
  const file = relative(APP, path);
  const strict = file.startsWith("src/i18n/") || file === "src/portal/text.ts";
  return voteStringsIn(readFileSync(path, "utf8"), strict).map((f) => ({ file, key: `${file} :: ${f.value}`, line: f.line, value: f.value }));
});

describe('no "vote" in interface text (AGENTS.md: react, approve, choose)', () => {
  it("finds the word in English and Spanish strings, and only in strings", () => {
    expect(voteStringsIn(`const a = { open: "Open votes", b: \`\${n} voting\`, c: "Votación", d: 'Vota ya' };`, true).map((f) => f.value)).toEqual(["Open votes", "voting", "Votación", "Vota ya"]);
    expect(voteStringsIn(`const x = "Cast your vote"; const y = "vote";`, false).map((f) => f.value)).toEqual(["Cast your vote"]);
  });

  it("finds JSX text, and a sentence that starts like SQL", () => {
    expect(voteStringsIn("const B = () => <button>Vote</button>;", false).map((f) => f.value)).toEqual(["Vote"]);
    expect(voteStringsIn('const B = () => <button aria-label="Vote" data-kind="vote" />;', false).map((f) => f.value)).toEqual(["Vote"]);
    expect(voteStringsIn('export const t = { again: "Update your vote" };', true).map((f) => f.value)).toEqual(["Update your vote"]);
  });

  it("leaves alone comments, keys, identifiers, usage events and SQL", () => {
    expect(voteStringsIn(`// "Open votes"\n/** the "vote" button */\nconst o = { "vote": 1, vote: 2, people: people.vote(id), ev: "vote.set" };\nconst q = "SELECT value FROM votes WHERE id=?"; const k = \`\${voteOnly} x\`;`, false)).toEqual([]);
  });

  it("the interface's strings have none outside the allow-list", () => {
    const bad = found.filter((f) => !ALLOW[f.key]).map((f) => `${f.file}:${f.line} "${f.value}"`);
    expect(
      bad,
      'The word "vote" in interface text. People react to options (Top pick / Yes / No), approve proposals (Approve / Ask for changes) and choose in a group decision; in es-MX the same (reaccionar, aprobar, elegir), never votar, voto or votación. Reword the string. Only if it truly must stay, add `file :: string` with the reason to ALLOW in scripts/no-vote-in-text.test.ts.',
    ).toEqual([]);
  });

  it("every allow-list entry still matches something, and says why", () => {
    for (const [key, reason] of Object.entries(ALLOW)) {
      expect(reason, `${key}: needs a reason`).toMatch(/\w{3,}.*\w{3,}/);
      expect(found.some((f) => f.key === key), `${key} no longer exists: take it off ALLOW`).toBe(true);
    }
  });
});
