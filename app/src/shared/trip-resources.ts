/**
 * A trip's resources (roadmap 5.6): links (video playlists, blogs, articles) and files (spreadsheets, PDFs) the owner or a traveler gives
 * the trip, for the kickoff run (5.7) and later runs to read. Kept in the trip's own database (table `resources`, migration 0071) and its
 * files in the trip's slice of the bucket (worker/files.ts). Who added one is an account id. Removing one is soft: `removed_at` is set,
 * and it is no longer listed.
 */
import { z } from "zod";
import { ATTACHMENT_MAX_BYTES } from "./api";

export const RESOURCE_KINDS = ["link", "file"] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

/** The most links the setup form takes; the trip takes more later, one at a time. */
export const SETUP_LINKS_MAX = 20;
/** The same size limit as a ticket or booking file. */
export const RESOURCE_MAX_BYTES = ATTACHMENT_MAX_BYTES;
/** Spreadsheets, documents, PDFs, plain text and pictures. */
export const RESOURCE_FILE_TYPES = [
  "application/pdf",
  "text/csv",
  "text/plain",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.oasis.opendocument.spreadsheet",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.oasis.opendocument.text",
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;
/** What a file picker offers (`accept`): the same types, and their usual endings for browsers that do not know a type. */
export const RESOURCE_ACCEPT = [...RESOURCE_FILE_TYPES, ".csv", ".xls", ".xlsx", ".ods", ".docx", ".odt", ".pdf", ".txt"].join(",");

/** An http or https address with a host and no credentials in it. */
export const isWebUrl = (raw: string): boolean => {
  try {
    const u = new URL(raw);
    return (u.protocol === "http:" || u.protocol === "https:") && Boolean(u.hostname) && !u.username && !u.password;
  } catch {
    return false;
  }
};

const optText = (max: number) =>
  z.preprocess((v) => (typeof v === "string" && !v.trim() ? null : v), z.string().trim().max(max, "too_long").regex(/^[^\p{Cc}<>]*$/u, "characters").nullable()).default(null);

/** A link as the form and the API take it. */
export const ResourceLinkSchema = z
  .object({
    url: z.string().trim().max(2000, "too_long").refine(isWebUrl, "url"),
    title: optText(200),
    note: optText(500),
  })
  .strict();
export type ResourceLink = z.infer<typeof ResourceLinkSchema>;

/** A file's name as given: no control characters, 200 characters at most. */
export const fileNameProblem = (name: string): string | null => (!name.trim() ? "required" : name.length > 200 ? "too_long" : /[\u0000-\u001f\u007f]/.test(name) ? "characters" : null);

/**
 * GET /api/trip/resources and GET /api/triage/resources: `{ resources: TripResource[] }`, newest first, removed ones left out.
 * A file's bytes: GET /api/trip/resources/:id/file (members) and GET /api/triage/resources/:id/file (the routine).
 */
export interface TripResource {
  id: string;
  kind: ResourceKind;
  /** The link's address; null for a file. */
  url: string | null;
  /** The link's title, or the file's name. */
  title: string | null;
  note: string | null;
  /** A file's type and size in bytes; null for a link. */
  contentType: string | null;
  size: number | null;
  /** The account id of who added it. */
  addedBy: string;
  createdAt: string;
}
