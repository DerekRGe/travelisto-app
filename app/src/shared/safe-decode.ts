/**
 * decodeURIComponent throws on a malformed escape ("%", "%E0%A4%A"), and a URL is the one input anybody can
 * type or get wrong, so these never throw. Used by the app (hashes, pathnames) and the worker (dev cookie).
 */

/** The decoded text, or null when the escape sequences are malformed. */
export function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/** An id from a `#fragment` ("#pl-lakeside" -> "pl-lakeside"). A malformed fragment counts as no fragment (""). */
export function hashId(hash: string): string {
  return safeDecode(hash.replace(/^#/, "")) ?? "";
}
