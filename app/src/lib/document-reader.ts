/**
 * The document reader's choices that are not drawing (roadmap F.5; docs/evidence/F.2/reader.md): where Back goes, what the file is
 * called when it is handed on, and how it is handed on (Share on a phone, Download, Print).
 */
import { backFor, SETTINGS, safeOrigin } from "@/app/nav";
import type { PhaseMode } from "@/lib/phase";
import { t } from "@/i18n";
import type { ReaderBack } from "@/components/documents/ReaderFrame";

const READER = /^\/documents\/[^/]+$/;
const DOCUMENTS = "/documents";

/**
 * Back from a document: the page the person came from, at the place they were reading (as leaving Settings does: `origin` is the
 * last page outside Settings before this one), named by its nav word. On a direct visit (a link from a notification, a prep task, a
 * day's stop, a reload) it is Documents.
 */
export function readerBack(origin: string | null | undefined, mode: PhaseMode): ReaderBack {
  const from = safeOrigin(origin);
  const path = from?.split(/[?#]/)[0];
  if (!from || !path || READER.test(path)) return { to: DOCUMENTS, label: t.documents.title };
  if (path === DOCUMENTS) return { to: from, label: t.documents.title, restore: true };
  // Settings' own rule names the page and keeps its place; it never leaves the app.
  const b = backFor(SETTINGS, { isFamily: false, mode, origin: from });
  return b ? { to: b.to, label: b.label, restore: b.restore } : { to: DOCUMENTS, label: t.documents.title };
}

/** The file's name when it is shared or downloaded: the title, without the characters a file name can't hold. */
export function documentFileName(title: string): string {
  const clean = title.replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  return `${clean || t.documents.title}.pdf`;
}

/** Can this browser hand a file to another app (the phone's share sheet)? */
export function canShareFile(file: File): boolean {
  try {
    return typeof navigator !== "undefined" && typeof navigator.share === "function" && typeof navigator.canShare === "function" && navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}

/** Save the file with the browser's download. */
export function downloadFile(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.rel = "noopener";
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * "Share or open in another app": the phone's share sheet with the file (Files, Books, a printer, a message). Resolves "shared",
 * "cancelled" (the person closed the sheet), or "failed" (the caller says so and downloads instead).
 */
export async function shareFile(file: File, title: string): Promise<"shared" | "cancelled" | "failed"> {
  try {
    await navigator.share({ files: [file], title });
    return "shared";
  } catch (e) {
    return e instanceof DOMException && e.name === "AbortError" ? "cancelled" : "failed";
  }
}
