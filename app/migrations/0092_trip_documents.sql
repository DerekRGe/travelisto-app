-- 2026-12-08 (roadmap F.1): a trip's documents. Files an owner or a traveler prepared for the travelers to read (a packing guide, an
-- airport walk-through): one document with a title in each of the trip's languages and at most one file per language, replaced by a
-- newer version over time (src/shared/trip-documents.ts, worker/documents.ts).
--
--   documents        one row per document. `audience` is 'travelers' (every traveler) or 'named', with `audience_ids` a JSON array of
--                    account ids (NULL for 'travelers'). `topic` is a Prepare topic or NULL. `position` is the order an owner set.
--                    `added_by_id` is an account id, never a name or an address. Removing one sets `removed_at` (owners only): the
--                    row and its files stay, and nothing lists or serves it any more.
--   document_files   one row per document and language: its `title` (1 to 80 characters), and its file when it has one. `file_key`
--                    is the LOGICAL key in the trip's slice of the bucket (worker/files.ts adds the trip's prefix), with its
--                    `content_type` and `size`; all three are NULL while the language has a title and no file yet. `version` is 0
--                    then, 1 for the first file and one more for each replacement; the replaced object's deletion is queued
--                    (`pending_r2_deletions`) in the batch that stores the new one.
CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  audience TEXT NOT NULL DEFAULT 'travelers' CHECK (audience IN ('travelers', 'named')),
  audience_ids TEXT,
  topic TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  added_by_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  removed_at TEXT,
  CHECK ((audience = 'travelers' AND audience_ids IS NULL) OR (audience = 'named' AND audience_ids IS NOT NULL))
);
CREATE INDEX documents_listed ON documents (removed_at, position);

CREATE TABLE document_files (
  document_id TEXT NOT NULL,
  lang TEXT NOT NULL,
  title TEXT NOT NULL,
  file_key TEXT,
  content_type TEXT,
  size INTEGER,
  version INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  updated_by_id TEXT NOT NULL,
  PRIMARY KEY (document_id, lang),
  CHECK ((file_key IS NULL AND content_type IS NULL AND size IS NULL AND version = 0) OR (file_key IS NOT NULL AND content_type IS NOT NULL AND size IS NOT NULL AND version >= 1))
);
