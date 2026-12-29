-- 2026-12-04 (roadmap 5.6): a trip's resources. The links (video playlists, blogs, articles) and files (spreadsheets, PDFs) the setup form,
-- an owner or a traveler gives the trip, for the routine's kickoff run (5.7) and later runs to read through the triage API.
--
--   kind 'link': `url` is an http or https address; `title` and `note` are optional.
--   kind 'file': `file_key` is the LOGICAL key in the trip's slice of the bucket (worker/files.ts adds the trip's prefix), with its
--                `content_type` and `size`; `title` is the file's name as given.
--   `added_by_id` is an account id, never a name or an address. Removing a resource sets `removed_at`: the row and its file stay, and
--   nothing lists it any more.
CREATE TABLE resources (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('link', 'file')),
  url TEXT,
  title TEXT,
  note TEXT,
  file_key TEXT,
  content_type TEXT,
  size INTEGER,
  added_by_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  removed_at TEXT,
  CHECK ((kind = 'link' AND url IS NOT NULL AND file_key IS NULL) OR (kind = 'file' AND file_key IS NOT NULL AND url IS NULL))
);
CREATE INDEX resources_listed ON resources (removed_at, created_at);
