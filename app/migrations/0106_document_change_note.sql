-- 2026-12-30 (roadmap R.11): what changed in a document's replaced file, in its owner's words, shown to its readers
-- (src/shared/trip-documents.ts, worker/documents.ts). NULL: nothing was said. Each file stored after the first upload sets it.
ALTER TABLE documents ADD COLUMN change_note TEXT;
