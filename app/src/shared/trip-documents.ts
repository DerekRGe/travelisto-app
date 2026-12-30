/**
 * Trip documents (roadmap phase F, decided 2026-12-08): files an owner prepared for the travelers to read (owners only add and change them since 2026-12-09), such as a packing
 * guide or a walk-through of an airport. One document has a title in each of the trip's languages and at most one file per language; a
 * file is replaced by a newer version over time. A document is for every traveler or for named ones, and never for a follower.
 *
 * Kept in the trip's own database (tables `documents` and `document_files`, migration 0092) and its files in the trip's slice of the
 * bucket (worker/files.ts) under `documents/<document id>/...`. Not a resource (src/shared/trip-resources.ts, reference material for the
 * kickoff) and not a ticket (worker/attachments.ts). Who added one is an account id; so are the named readers.
 *
 * The routes (worker/documents.ts), each behind the membership gate (a follower is refused every one):
 *
 *   GET    /api/trip/documents                                -> { documents: TripDocument[], seen: DocumentsSeen }  in the order set
 *   PUT    /api/trip/documents/seen                            JSON DocumentSeenChange -> { seen }   the reader's own marks
 *   POST   /api/trip/documents?<documentAddQuery>              raw PDF body -> TripDocument (201)   owners
 *   PUT    /api/trip/documents/:id/files/:lang[?title=]        raw PDF body -> TripDocument          owners
 *          Each stored file clears the document's "what changed" line (R.11); the line is sent afterwards as `changeNote` in a
 *          PATCH, never in an address, because request logs keep addresses.
 *   PATCH  /api/trip/documents/:id                             JSON DocumentChange -> TripDocument   owners
 *   PUT    /api/trip/documents/order                           JSON DocumentOrder -> { ids }         owners
 *   DELETE /api/trip/documents/:id                             -> { ok: true }                       owners (soft)
 *   GET    /api/trip/documents/:id/files/:lang/v/:version      -> the PDF's bytes (inline, ETag per version; If-None-Match -> 304)
 *
 * A document for named people is neither listed nor served to another traveler: an owner sees every document, and whoever added one
 * keeps seeing it even when they are not among the people it is for. The writes are operations (worker/idempotency.ts): the app's write
 * queue may send them again with the same idempotency key.
 */
import { z } from "zod";
import { ATTACHMENT_MAX_BYTES } from "./api";
import { LANGS, type Lang } from "./languages";
import { PrepTopic } from "./schema";

/** Only PDFs: checked by the declared type and by the file's first bytes (`%PDF-`). */
export const DOCUMENT_TYPE = "application/pdf";
/** What a file picker offers (`accept`). */
export const DOCUMENT_ACCEPT = "application/pdf,.pdf";
/** The same size limit as a ticket or a resource: 15 MB. */
export const DOCUMENT_MAX_BYTES = ATTACHMENT_MAX_BYTES;
/** A title, in one language: 1 to 80 characters. */
export const DOCUMENT_TITLE_MAX = 80;
/** "What changed?", the one line said with a replaced file (R.11): at most this many characters, after trimming. */
export const DOCUMENT_NOTE_MAX = 140;
/** The most people a document may be for by name. */
export const DOCUMENT_AUDIENCE_MAX = 50;
/** The most documents one order may list. */
export const DOCUMENT_ORDER_MAX = 500;

/** The first bytes of every PDF. */
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
/** Does this file start as a PDF does? (A file declared `application/pdf` that does not is refused.) */
export const looksLikePdf = (bytes: Uint8Array): boolean => bytes.byteLength >= PDF_MAGIC.length && PDF_MAGIC.every((b, i) => bytes[i] === b);

/** A title as typed: trimmed, 1 to 80 characters, no control characters or angle brackets. */
export const DocumentTitleSchema = z.string().trim().min(1, "required").max(DOCUMENT_TITLE_MAX, "too_long").regex(/^[^\p{Cc}<>]*$/u, "characters");
/** The line about a replacement, as typed: trimmed, one line of at most 140 characters. Empty means no line. Shown as text, never as markup. */
export const DocumentNoteSchema = z.string().trim().max(DOCUMENT_NOTE_MAX, "too_long").regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u, "characters");
/** Titles by language. Which languages are required is the trip's (`missingTitles`), not this schema's. */
export const DocumentTitlesSchema = z.partialRecord(z.enum(LANGS), DocumentTitleSchema);
export type DocumentTitles = Partial<Record<Lang, string>>;

/** An account id, as trip data stores a person. */
const AccountIdSchema = z.string().trim().min(1).max(100).regex(/^[\w.:-]+$/, "id");

/** Who a document is for: every traveler (and owner), or the named accounts (owners see it too). */
export const DocumentAudienceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("travelers") }).strict(),
  z
    .object({ kind: z.literal("named"), ids: z.array(AccountIdSchema).min(1, "required").max(DOCUMENT_AUDIENCE_MAX, "too_many") })
    .strict()
    .refine((a) => new Set(a.ids).size === a.ids.length, "duplicate"),
]);
export type DocumentAudience = { kind: "travelers" } | { kind: "named"; ids: string[] };
export const EVERY_TRAVELER: DocumentAudience = { kind: "travelers" };

/** The Prepare topic a document also shows under (src/components/prepare/topics.ts), or none. */
export const DocumentTopicSchema = PrepTopic.nullable();
export type DocumentTopic = z.infer<typeof DocumentTopicSchema>;

/** The titles a trip's languages still lack (a document is added with a title in every one of them). */
export const missingTitles = (titles: DocumentTitles, tripLanguages: readonly Lang[]): Lang[] => tripLanguages.filter((l) => !titles[l]?.trim());

/** What is sent with a new document's first file, besides the file itself. */
export const DocumentAddSchema = z
  .object({
    /** The language of the uploaded file: one of the trip's languages. */
    lang: z.enum(LANGS),
    /** A title for each of the trip's languages (more is refused). */
    titles: DocumentTitlesSchema,
    audience: DocumentAudienceSchema.default(EVERY_TRAVELER),
    topic: DocumentTopicSchema.default(null),
  })
  .strict();
export type DocumentAdd = { lang: Lang; titles: DocumentTitles; audience?: DocumentAudience; topic?: DocumentTopic };

/**
 * The query of `POST /api/trip/documents` (the body is the PDF itself): `lang`, one `title.<lang>` per trip language, `for` once per
 * named account (none: every traveler), `topic`. Built here so the app and the command line send exactly what the Worker reads.
 */
export function documentAddQuery(add: DocumentAdd): URLSearchParams {
  const q = new URLSearchParams();
  q.set("lang", add.lang);
  for (const l of LANGS) {
    const t = add.titles[l];
    if (t !== undefined) q.append(`title.${l}`, t);
  }
  if (add.audience?.kind === "named") for (const id of add.audience.ids) q.append("for", id);
  if (add.topic) q.set("topic", add.topic);
  return q;
}

/** Read `documentAddQuery`'s parameters back (unknown parameters are refused, so a typo is not silently dropped). */
export function readDocumentAddQuery(q: URLSearchParams): { ok: true; add: z.infer<typeof DocumentAddSchema> } | { ok: false; error: string } {
  const titles: Record<string, string> = {};
  const ids: string[] = [];
  const known = new Set(["lang", "for", "topic", ...LANGS.map((l) => `title.${l}`)]);
  for (const [k, v] of q) {
    if (!known.has(k)) return { ok: false, error: `${k}: unknown parameter` };
    if (k.startsWith("title.")) {
      if (k.slice(6) in titles) return { ok: false, error: `${k}: given twice` };
      titles[k.slice(6)] = v;
    } else if (k === "for") ids.push(v);
  }
  if (q.getAll("lang").length > 1 || q.getAll("topic").length > 1) return { ok: false, error: "lang and topic are given once" };
  const r = DocumentAddSchema.safeParse({
    lang: q.get("lang") ?? undefined,
    titles,
    audience: ids.length ? { kind: "named", ids } : EVERY_TRAVELER,
    topic: q.get("topic") || null,
  });
  if (!r.success) return { ok: false, error: r.error.issues.map((i) => `${i.path.join(".") || "query"}: ${i.message}`).join("; ") };
  return { ok: true, add: r.data };
}

/**
 * `PATCH /api/trip/documents/:id`: titles (merged, by language), who it is for, its topic, and what a replaced file changed (R.11;
 * empty clears it). At least one of them. A change of only the line leaves `updatedAt` as it was: nothing about the document moved.
 */
export const DocumentChangeSchema = z
  .object({ titles: DocumentTitlesSchema.optional(), audience: DocumentAudienceSchema.optional(), topic: DocumentTopicSchema.optional(), changeNote: DocumentNoteSchema.optional() })
  .strict()
  .refine((c) => c.titles !== undefined || c.audience !== undefined || c.topic !== undefined || c.changeNote !== undefined, "empty");
export type DocumentChange = { titles?: DocumentTitles; audience?: DocumentAudience; topic?: DocumentTopic; changeNote?: string };

/** `PUT /api/trip/documents/order` (owners): every listed document's id, in the order to show them. */
export const DocumentOrderSchema = z
  .object({ ids: z.array(z.string().min(1).max(100)).max(DOCUMENT_ORDER_MAX) })
  .strict()
  .refine((o) => new Set(o.ids).size === o.ids.length, "duplicate");
export type DocumentOrder = { ids: string[] };

/** The address of one version of one language's file. It carries the version, so a new version is a new address. */
export const documentFileUrl = (id: string, lang: Lang, version: number): string => `/api/trip/documents/${encodeURIComponent(id)}/files/${lang}/v/${version}`;
/** The ETag of one version of one language's file (the same for every reader). */
export const documentEtag = (id: string, lang: Lang, version: number): string => `"${id}.${lang}.v${version}"`;

/** One language's file: what it is and the address of its bytes. */
export interface DocumentFile {
  contentType: typeof DOCUMENT_TYPE;
  /** In bytes. */
  size: number;
  /** 1 for the first file in this language, one more for each replacement. */
  version: number;
  /** When this version was stored. */
  updatedAt: string;
  /** `documentFileUrl(id, lang, version)`. */
  url: string;
}

/** A document in one language: its title, and its file in that language if it has one (a title may come before its file). */
export interface DocumentLanguage {
  lang: Lang;
  title: string;
  file: DocumentFile | null;
}

/** A document as listed to a reader who may see it (`GET /api/trip/documents`), and as every write answers. */
export interface TripDocument {
  id: string;
  /** In the trip's language order; only languages with a title. */
  languages: DocumentLanguage[];
  audience: DocumentAudience;
  topic: DocumentTopic;
  /** Where it is in the trip's order, from 0. Ties (two added at once) fall back to `createdAt`, then `id`. */
  position: number;
  /** The account id of who added it. */
  addedBy: string;
  createdAt: string;
  /** The latest change to it or to any of its files. */
  updatedAt: string;
  /** What the last file stored after the first upload changed, in its owner's words (R.11). Left out when nothing was said. */
  changeNote?: string;
}

/**
 * What one person has seen of the trip's documents, kept for the person (the trip's `user_seen` table), so a version read on a phone
 * is not marked on a laptop (issue 85).
 * `visit`: the marker of their last visit to Documents: the newest time in the list they were shown, or the start of time when the
 * list was empty. Null before their first visit, which marks nothing new.
 * `opened`: per document and language, the `updatedAt` of the file they last opened, which names its version. A file replaced since
 * is a new version for them until they open it.
 */
export interface DocumentsSeen {
  visit: string | null;
  opened: Record<string, Partial<Record<Lang, string>>>;
}

/** `GET /api/trip/documents`. `seen` is the reader's own marks (absent in a list kept on a device). */
export interface DocumentList {
  documents: TripDocument[];
  seen?: DocumentsSeen;
}

/** How many opened files one request may record. */
export const DOCUMENT_SEEN_MAX = 100;
const SeenTimeSchema = z.iso.datetime();
/** `PUT /api/trip/documents/seen`: a visit, files opened, or both. Each only ever moves a mark forward. */
export const DocumentSeenSchema = z
  .object({
    visit: SeenTimeSchema.optional(),
    opened: z.array(z.object({ id: z.string().min(1).max(100), lang: z.enum(LANGS), at: SeenTimeSchema }).strict()).min(1).max(DOCUMENT_SEEN_MAX).optional(),
  })
  .strict()
  .refine((b) => b.visit !== undefined || b.opened !== undefined, "nothing to record");
export type DocumentSeenChange = z.infer<typeof DocumentSeenSchema>;

/** Why an upload was refused, as the Worker answers it (`code`), for the form to say in words. */
export const DOCUMENT_REFUSALS = ["type", "not_pdf", "empty", "too_large", "length", "lang", "titles", "query", "audience"] as const;
export type DocumentRefusal = (typeof DOCUMENT_REFUSALS)[number];

/** Can this reader see this document? Owners see all; the person who added it sees it; otherwise every traveler or the named ones. */
export function canSeeDocument(doc: Pick<TripDocument, "audience" | "addedBy">, reader: { id: string; owner: boolean }): boolean {
  if (reader.owner || doc.addedBy === reader.id) return true;
  return doc.audience.kind === "travelers" || doc.audience.ids.includes(reader.id);
}
