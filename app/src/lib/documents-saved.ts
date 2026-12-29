/**
 * Which trip documents are kept on this device for reading with no signal (roadmap F.6).
 *
 * The Documents page's rows ("Not on this device yet") and the Home row's second line read this; the documents' offline cache
 * (src/lib/offline-documents.ts) answers it. A file is kept the first time it is opened and by Save for offline, and a replaced
 * version counts as not kept until the new one is (the next sync fetches it). Nothing is ever kept for a follower, so for a follower
 * (or with no Cache Storage, or before the cache has been looked at) `known` is false and a caller says nothing about the device.
 */
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { TripDocument } from "@/shared/trip-documents";
import { refreshSavedDocuments, savedDocumentUrls, subscribeSavedDocuments } from "./offline-documents";
import { useOptionalPeople } from "./people";

export interface SavedDocuments {
  /** False while the device's copy has not been looked at (or cannot be): say nothing about the device then. */
  known: boolean;
  /** Every file of this document, at its current version, is kept on this device. */
  has(doc: TripDocument): boolean;
}

const UNKNOWN: SavedDocuments = { known: false, has: () => false };

/** Every file the document has, at its current version, is among `urls`. A document with no file yet has nothing to keep. */
function documentSaved(doc: Pick<TripDocument, "languages">, urls: ReadonlySet<string>): boolean {
  const files = doc.languages.flatMap((l) => (l.file ? [l.file.url] : []));
  return files.length > 0 && files.every((u) => urls.has(u));
}

export function useSavedDocuments(): SavedDocuments {
  const traveler = !!useOptionalPeople()?.isTraveler;
  const urls = useSyncExternalStore(subscribeSavedDocuments, savedDocumentUrls, () => null);
  useEffect(() => {
    if (traveler && savedDocumentUrls() === null) void refreshSavedDocuments();
  }, [traveler]);
  return useMemo(() => (traveler && urls ? { known: true, has: (doc) => documentSaved(doc, urls) } : UNKNOWN), [traveler, urls]);
}
