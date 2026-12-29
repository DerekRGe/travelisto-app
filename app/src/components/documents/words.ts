/**
 * How the Documents page and its form say a document's facts (docs/evidence/F.2/documents-page.md → A document's row): its size, when
 * it was added or updated, which languages it has, who it is for. Read while rendering: the words follow the interface language.
 */
import { locale, t } from "@/i18n";
import { fmtDate, timeAgo } from "@/lib/dates";
import { documentFileLangs, documentReplacedAt, documentTitle } from "@/lib/documents";
import type { Lang } from "@/shared/languages";
import { DOCUMENT_TYPE, looksLikePdf, DOCUMENT_MAX_BYTES, type TripDocument } from "@/shared/trip-documents";

const MB = 1024 * 1024;
const WEEK_MS = 7 * 86_400_000;

/** "380 KB", "2.4 MB". */
export function formatSize(bytes: number): string {
  if (bytes < MB) return t.documents.size.kb(Math.max(1, Math.round(bytes / 1024)));
  return t.documents.size.mb(new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 }).format(bytes / MB));
}

/** A language's name inside a sentence ("Only in {lang}"). */
export const langName = (l: Lang): string => t.documents.lang[l];

/** A list of names joined as the interface language joins them ("Blair and Casey"). */
export const joinNames = (names: readonly string[]): string => new Intl.ListFormat(locale(), { style: "long", type: "conjunction" }).format(names);

/** "Added 2d ago" within a week, else "Added 3 Feb"; "Updated …" once a file of it was replaced. */
export function whenWords(doc: TripDocument, now = Date.now()): string {
  const replaced = documentReplacedAt(doc);
  const at = replaced ?? doc.createdAt;
  const w = t.documents.row;
  if (now - new Date(at).getTime() < WEEK_MS) return replaced ? w.updated(timeAgo(at)) : w.added(timeAgo(at));
  return replaced ? w.updatedOn(fmtDate(at.slice(0, 10))) : w.addedOn(fmtDate(at.slice(0, 10)));
}

/**
 * The row's language part: "In English and Spanish", "Only in Spanish", or nothing on a one-language trip whose language the reader
 * reads. `titleIn` is the mark for a title shown in the other language while the reader's language does have a file.
 */
export function languageWords(doc: TripDocument, reader: Lang, tripLangs: readonly Lang[]): { files: string | null; only: boolean; titleIn: string | null } {
  const langs = documentFileLangs(doc);
  const title = documentTitle(doc, reader);
  const titleIn = !title.inReaderLang && langs.includes(reader) ? t.documents.row.titleIn(langName(title.lang)) : null;
  if (langs.length >= 2) return { files: t.documents.row.inLanguages(langName(langs[0]), langName(langs[1])), only: false, titleIn };
  if (langs.length === 1 && !(tripLangs.length === 1 && langs[0] === reader)) return { files: t.documents.row.onlyIn(langName(langs[0])), only: true, titleIn };
  return { files: null, only: false, titleIn };
}

/** The first bytes of a file (a PDF starts `%PDF-`). */
async function head(file: Blob): Promise<Uint8Array> {
  const part = file.slice(0, 8);
  if (typeof part.arrayBuffer === "function") return new Uint8Array(await part.arrayBuffer());
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer));
    r.onerror = () => reject(r.error);
    r.readAsArrayBuffer(part);
  });
}

/** Why a picked file cannot be sent, in F.2's words (checked in the browser first; the Worker checks again), or null. */
export async function pickedFileProblem(file: File): Promise<string | null> {
  const p = t.documents.problem;
  const declared = file.type === "" || file.type === DOCUMENT_TYPE;
  let pdf = false;
  try {
    pdf = declared && looksLikePdf(await head(file));
  } catch {
    pdf = false;
  }
  if (!pdf) return p.notPdf(file.name);
  if (file.size > DOCUMENT_MAX_BYTES) return p.tooBig(file.name, formatSize(file.size));
  return null;
}

/** Who a document is for, in a row: "For Blair and Casey", "For you and Casey", "Just for you"; null for every traveler. */
export function audienceWords(doc: Pick<TripDocument, "audience">, myId: string | null | undefined, personName: (id: string) => string): string | null {
  if (doc.audience.kind !== "named") return null;
  const w = t.documents.row;
  const ids = doc.audience.ids;
  if (myId && ids.includes(myId)) {
    const others = ids.filter((id) => id !== myId).map((id) => personName(id));
    return others.length ? w.forYouAnd(joinNames(others)) : w.forYou;
  }
  return w.forNames(joinNames(ids.map((id) => personName(id))));
}
