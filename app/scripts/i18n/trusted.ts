/**
 * The trust boundary for translated plan text (docs/spanish-plan.md). A model's answer, a cached
 * row and a hand-written override are all treated the same: untrusted. HTML is rebuilt from the
 * parsed English source, taking only text from the translation; a translation that doesn't line
 * up with the source is refused, and the caller keeps the English.
 */
import { type DefaultTreeAdapterMap, parseFragment, serialize } from "parse5";
import { hasPlaceholder, protectFacts, restoreFacts, sameFacts } from "../../src/shared/facts";

type Node = DefaultTreeAdapterMap["node"];
type ChildNode = DefaultTreeAdapterMap["childNode"];
type Parent = DefaultTreeAdapterMap["parentNode"];
type Element = DefaultTreeAdapterMap["element"];

const isElement = (n: Node): n is Element => "tagName" in n;
const isComment = (n: Node) => n.nodeName === "#comment";
const isText = (n: Node): n is DefaultTreeAdapterMap["textNode"] => n.nodeName === "#text";

/** Text directly inside these is either layout whitespace or raw (script, style): never taken from a translation. */
const FIXED_TEXT = new Set(["ul", "ol", "dl", "table", "thead", "tbody", "tfoot", "tr", "colgroup", "select", "script", "style", "textarea", "xmp", "iframe", "noembed", "noframes", "plaintext", "noscript"]);
/** Tags that don't break a word, so a fact can run across them. */
const INLINE = new Set("a abbr b bdi bdo cite code data del dfn em i ins kbd mark q s samp small span strong sub sup time u var".split(" "));

const CJK = /[㐀-鿿豈-﫿　-〿＀-￯]+/g;
const COMMENT = /<!--[\s\S]*?-->/g;
const sorted = (xs: string[]) => [...xs].sort().join("\u0000");
export const escapeText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function textOf(n: Node): string {
  if (isText(n)) return n.value;
  if (!("childNodes" in n)) return "";
  const inner = n.childNodes.map(textOf).join("");
  return isElement(n) && !INLINE.has(n.tagName) ? ` ${inner} ` : inner;
}

/** The text a block owns: through inline tags, but not into blocks nested inside it. */
function blockText(p: Parent): string {
  return p.childNodes.map((c) => (isText(c) ? c.value : isElement(c) ? (INLINE.has(c.tagName) ? blockText(c) : " ") : "")).join("");
}

const attrsOf = (el: Element) => sorted(el.attrs.map((a) => `${a.prefix ?? ""}:${a.name}\u0001${a.value}`));

/** Text runs between a parent's non-text children, and those children. slots.length is nodes.length + 1. */
function split(p: Parent) {
  const slots = [""];
  const nodes: ChildNode[] = [];
  for (const c of p.childNodes) {
    if (isText(c)) slots[slots.length - 1] += c.value;
    else {
      nodes.push(c);
      slots.push("");
    }
  }
  return { slots, nodes };
}

/**
 * Lays the translation's text over the source tree, in place. The two must have the same elements,
 * attributes and comments in the same order. Text may move around inside a parent (Spanish puts the
 * adjective after <strong>), so slots line up by position and may fill or empty. Why not, or null.
 */
function graft(src: Parent, out: Parent): string | null {
  const a = split(src);
  const b = split(out);
  // Facts are compared per block, so a time can't trade places with another row's.
  if (!(isElement(src as Node) && INLINE.has((src as Element).tagName)) && !sameFacts(blockText(src), blockText(out))) return "protected facts changed";
  if (a.nodes.length !== b.nodes.length) return a.nodes.filter(isComment).length !== b.nodes.filter(isComment).length ? "comments changed" : "tags changed";
  for (let i = 0; i < a.nodes.length; i++) {
    const s = a.nodes[i];
    const o = b.nodes[i];
    if (s.nodeName !== o.nodeName) return isComment(s) || isComment(o) ? "comments changed" : "tags changed";
    if (isComment(s)) {
      if ((s as DefaultTreeAdapterMap["commentNode"]).data !== (o as DefaultTreeAdapterMap["commentNode"]).data) return "comments changed";
    } else if (isElement(s) && isElement(o)) {
      if (attrsOf(s) !== attrsOf(o)) return "attributes changed";
      if (textOf(s).trim() && !textOf(o).trim()) return "text removed";
      const why = graft(s, o);
      if (why) return why;
    }
  }
  const fixed = (isElement(src as Node) && FIXED_TEXT.has((src as Element).tagName)) || (src.nodeName === "#document-fragment" && a.nodes.length > 0);
  if (fixed) return b.slots.some((t) => t.trim()) ? "text outside its element" : null;
  src.childNodes = [];
  b.slots.forEach((value, i) => {
    if (value) src.childNodes.push({ nodeName: "#text", value, parentNode: src });
    if (i < a.nodes.length) src.childNodes.push(a.nodes[i]);
  });
  return null;
}

function contentProblem(srcText: string, outText: string): string | null {
  for (const run of srcText.match(CJK) ?? []) if (!outText.includes(run)) return `lost Chinese "${run}"`;
  if (hasPlaceholder(outText) && !hasPlaceholder(srcText)) return "placeholder left over";
  return null;
}

/**
 * The only way translated text reaches a bundle. Returns the text to publish, or why not.
 * For HTML the result is always serialized from the English source's own tree.
 */
export function checkTranslation(source: string, out: string, html: boolean): { text: string } | { why: string } {
  if (!out.trim()) return { why: "empty" };
  if (!html) {
    if (/<[a-z]/i.test(out) && !/<[a-z]/i.test(source)) return { why: "added markup" };
    if (sorted(source.match(COMMENT) ?? []) !== sorted(out.match(COMMENT) ?? [])) return { why: "comments changed" };
    const why = contentProblem(source, out) ?? (sameFacts(source, out) ? null : "protected facts changed");
    return why ? { why } : { text: out };
  }
  const src = parseFragment(source);
  const translated = parseFragment(out);
  const srcText = textOf(src);
  const why = contentProblem(srcText, textOf(translated)) ?? graft(src, translated);
  return why ? { why } : { text: serialize(src) };
}

export type Protected = { wire: string; facts: string[] };

/** What the model is sent: the segment with its facts swapped for placeholders. */
export function protectSegment(text: string, html: boolean): Protected {
  const facts: string[] = [];
  if (!html) return { wire: protectFacts(text, facts), facts };
  const frag = parseFragment(text);
  const walk = (p: Parent) => {
    for (const c of p.childNodes) {
      if (isText(c)) c.value = protectFacts(c.value, facts);
      else if (isElement(c) && c.tagName !== "script" && c.tagName !== "style") walk(c);
    }
  };
  walk(frag);
  return { wire: serialize(frag), facts };
}

/** The model's answer with the source's facts back in place, ready for checkTranslation. */
export function restoreSegment(out: string, p: Protected, html: boolean) {
  return restoreFacts(out, p.facts, { escape: html ? escapeText : undefined, lang: "es-MX" });
}
