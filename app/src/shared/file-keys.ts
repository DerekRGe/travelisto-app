/**
 * The keys a trip's files may be stored under through the operator route (`PUT /api/admin/trips/:id/files/<key>`,
 * worker/admin-files.ts), and the importer's own dry-run check of the same rules (scripts/import/files.ts). A key is
 * LOGICAL: the trip's prefix is added by worker/files.ts. Only the shapes the trip's own data references are allowed,
 * each with the types and size its normal upload route takes:
 *
 *   emails/<id>/<name>      a forwarded email's file          (attachments.r2_key)    ATTACHMENT_TYPES, 15 MB
 *   uploads/<id>/<name>     a file added to a booking         (attachments.r2_key)    ATTACHMENT_TYPES, 15 MB
 *   journal/<post>/<name>   a journal photo                   (journal_photos.r2_key) JOURNAL_PHOTO_TYPES, 6 MB
 *   img/<12 hex>-t|m|f.webp a plan item's photo               (the plan's images)     image/webp, 2 MB
 *
 * Not allowed, whatever the spelling: `plan/...` (published versions are written only by publish), anything under
 * `backups/` or `shared/` (outside the trip's prefix), a `.`/`..`/empty segment, a character outside SEGMENT, a key
 * over MAX_KEY_LENGTH.
 */
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_TYPES, JOURNAL_PHOTO_MAX_BYTES, JOURNAL_PHOTO_TYPES } from "./api";

export const FILE_CATEGORIES = ["attachment", "journal_photo", "item_photo"] as const;
export type FileCategory = (typeof FILE_CATEGORIES)[number];

export const MAX_KEY_LENGTH = 400;
export const ITEM_PHOTO_MAX_BYTES = 2 * 1024 * 1024;
const ITEM_PHOTO_NAME = /^[a-f0-9]{12}-[tmf]\.webp$/;
/** What the app's own keys are made of (worker/attachments.ts `safeName`, ids and version tags): no slash, no control character. */
const SEGMENT = /^[\w.\- ()]{1,200}$/;

export interface KeyRule {
  category: FileCategory;
  types: readonly string[];
  maxBytes: number;
}

/** The rule for a key, or why the key is refused. */
export function ruleForKey(key: string): { ok: true; rule: KeyRule } | { ok: false; reason: string } {
  if (!key || key.length > MAX_KEY_LENGTH) return { ok: false, reason: `a key is 1 to ${MAX_KEY_LENGTH} characters` };
  const parts = key.split("/");
  if (parts.some((p) => p === "." || p === ".." || !SEGMENT.test(p))) return { ok: false, reason: "a key is segments of letters, digits and . _ - ( ) space, with no empty, . or .. segment" };
  const [top, ...rest] = parts;
  if ((top === "emails" || top === "uploads") && rest.length === 2) return { ok: true, rule: { category: "attachment", types: ATTACHMENT_TYPES, maxBytes: ATTACHMENT_MAX_BYTES } };
  if (top === "journal" && rest.length === 2) return { ok: true, rule: { category: "journal_photo", types: JOURNAL_PHOTO_TYPES, maxBytes: JOURNAL_PHOTO_MAX_BYTES } };
  if (top === "img" && rest.length === 1 && ITEM_PHOTO_NAME.test(rest[0])) return { ok: true, rule: { category: "item_photo", types: ["image/webp"], maxBytes: ITEM_PHOTO_MAX_BYTES } };
  return { ok: false, reason: "a key is emails/<id>/<name>, uploads/<id>/<name>, journal/<post>/<name> or img/<12 hex>-<t|m|f>.webp" };
}
