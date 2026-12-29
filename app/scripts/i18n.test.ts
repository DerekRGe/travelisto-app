/**
 * Keeps the app bilingual (docs/spanish-plan.md, phase 2):
 *  - every Spanish catalog entry is filled in (TypeScript already checks the keys exist);
 *  - no component renders hard-coded English: JSX text and the visible attributes
 *    (aria-label, placeholder, title, alt, label) must come from `t`.
 */
import fs from "node:fs";
import path from "node:path";
import { parse } from "@babel/parser";
import { describe, expect, it } from "vitest";
import { en } from "../src/i18n/en";
import { esMX } from "../src/i18n/es-MX";

const SRC = path.resolve(import.meta.dirname, "..", "src");
/** Visible words that are the same in both languages (names, brands, symbols). */
const ALLOWED = /^(?:Trip\.com|Booking\.com|Klook|Dianping|12306|Alipay|WeChat|Amap|Didi|English|Español|Esc|⌘K|Ctrl K|AUD|USD|CAD|CNY|OK|TikTok|km|https:\/\/…|©.*)$/;
const VISIBLE_ATTRS = new Set(["aria-label", "placeholder", "title", "alt", "label", "aria-description"]);

function leaves(o: unknown, at: string[] = []): [string, unknown][] {
  if (o && typeof o === "object" && !Array.isArray(o)) return Object.entries(o).flatMap(([k, v]) => leaves(v, [...at, k]));
  return [[at.join("."), o]];
}

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return d.name === "i18n" || d.name === "test" ? [] : files(p);
    return /\.tsx$/.test(d.name) && !/\.test\./.test(d.name) ? [p] : [];
  });
}

const english = (s: string) => {
  const v = s.replace(/\s+/g, " ").trim();
  return /[A-Za-z]{2,}/.test(v) && !ALLOWED.test(v) ? v : null;
};

type Node = { type: string; loc?: { start: { line: number } }; [k: string]: unknown };

function hardCoded(file: string): string[] {
  const ast = parse(fs.readFileSync(file, "utf8"), { sourceType: "module", plugins: ["typescript", "jsx"] });
  const out: string[] = [];
  const at = (n: Node) => `${path.relative(SRC, file)}:${n.loc?.start.line}`;
  const visit = (n: unknown) => {
    if (Array.isArray(n)) return n.forEach(visit);
    if (!n || typeof n !== "object" || typeof (n as Node).type !== "string") return;
    const node = n as Node;
    if (node.type === "JSXText") {
      const v = english(node.value as string);
      if (v) out.push(`${at(node)} text "${v}"`);
    } else if (node.type === "JSXAttribute") {
      const name = (node.name as { name: string }).name;
      let value = node.value as Node | null;
      if (value?.type === "JSXExpressionContainer") value = value.expression as Node;
      const v = VISIBLE_ATTRS.has(name) && value?.type === "StringLiteral" ? english(value.value as string) : null;
      if (v) out.push(`${at(node)} ${name}="${v}"`);
    }
    for (const [k, child] of Object.entries(node)) if (k !== "loc" && k !== "leadingComments" && k !== "trailingComments") visit(child);
  };
  visit(ast.program);
  return out;
}

describe("interface text", () => {
  it("has every Spanish string filled in", () => {
    const es = new Map(leaves(esMX));
    const missing = leaves(en).filter(([k, v]) => {
      const s = es.get(k);
      return typeof v === "string" ? typeof s !== "string" || !s.trim() : typeof v === "function" ? typeof s !== "function" : false;
    });
    expect(missing.map(([k]) => k)).toEqual([]);
  });

  it("is never hard-coded English in a component", () => {
    expect(files(SRC).flatMap(hardCoded)).toEqual([]);
  });
});
