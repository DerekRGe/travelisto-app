/**
 * Patterns for names written in a CJK script ("Harbour West 港西"), for trips whose places have a
 * local-script name. They're built from character codes at run time, so the shipped code carries no
 * CJK characters (a minifier turns `一` escapes in a regex literal back into the characters, and
 * scripts/hidden-words.ts fails the build on those).
 *
 *   s.search(cjk([CJK_SYMBOLS, CJK_IDEOGRAPHS]))     // index of the first CJK character, or -1
 *   s.replace(cjk([CJK_IDEOGRAPHS], "+", "g"), " ")   // every run of ideographs
 */
type Range = readonly [number, number];
/** Ideographic space, punctuation and brackets (、。「」). */
export const CJK_SYMBOLS: Range = [0x3000, 0x303f];
/** Radicals through the unified ideographs (CJK Radicals Supplement to U+9FFF). */
export const CJK_RADICALS_TO_IDEOGRAPHS: Range = [0x2e80, 0x9fff];
/** Extension A and the unified ideographs. */
export const CJK_IDEOGRAPHS: Range = [0x3400, 0x9fff];
/** Everything from the symbols block to the end of the unified ideographs (incl. kana). */
export const CJK_ALL_FROM_SYMBOLS: Range = [0x3000, 0x9fff];
/** Compatibility ideographs. */
export const CJK_COMPAT: Range = [0xf900, 0xfaff];
/** Full-width forms (（，）). */
export const FULLWIDTH: Range = [0xff00, 0xffef];

const ch = (n: number) => String.fromCharCode(n);
/** A character class of the given ranges, optionally repeated ("+") and with regex flags. */
export const cjk = (ranges: readonly Range[], repeat: "" | "+" = "", flags = "") =>
  new RegExp(`[${ranges.map(([a, b]) => `${ch(a)}-${ch(b)}`).join("")}]${repeat}`, flags);
